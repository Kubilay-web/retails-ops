-- Veritabanı şeması. Çalıştırma: npm run db:init
-- Tekrar çalıştırılabilir (idempotent): mevcut tabloları silmez, eksik olanı ekler.

-- ============ 1) Perakende / stok ============

CREATE TABLE IF NOT EXISTS warehouses (
  id                 SERIAL PRIMARY KEY,
  name               VARCHAR(120) NOT NULL,
  city               VARCHAR(80),
  critical_threshold INTEGER NOT NULL DEFAULT 10,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
  id         SERIAL PRIMARY KEY,
  sku        VARCHAR(50)  NOT NULL UNIQUE,
  name       VARCHAR(160) NOT NULL,
  category   VARCHAR(80)  NOT NULL,
  unit_price NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  stock_qty  INTEGER NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),  -- tüm depoların toplamı
  min_stock  INTEGER NOT NULL DEFAULT 10 CHECK (min_stock >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Depo bazında stok. products.stock_qty her zaman bu tablonun toplamına eşit tutulur
-- (ikisi de aynı transaction içinde güncellenir).
CREATE TABLE IF NOT EXISTS warehouse_stock (
  product_id   INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  qty          INTEGER NOT NULL DEFAULT 0 CHECK (qty >= 0),
  PRIMARY KEY (product_id, warehouse_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id             SERIAL PRIMARY KEY,
  order_code     VARCHAR(40)  NOT NULL UNIQUE,
  customer_email VARCHAR(160) NOT NULL,
  status         VARCHAR(30)  NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','confirmed','shipped','delivered','cancelled','returned')),
  total_amount   NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS order_items (
  id           SERIAL PRIMARY KEY,
  order_id     INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id   INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  quantity     INTEGER NOT NULL CHECK (quantity > 0),
  unit_price   NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0)
);
-- Kalemin hangi depodan düşüldüğü: iptal/iadede stok aynı depoya geri döner
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS warehouse_id INTEGER REFERENCES warehouses(id);

CREATE TABLE IF NOT EXISTS stock_movements (
  id            SERIAL PRIMARY KEY,
  product_id    INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  warehouse_id  INTEGER REFERENCES warehouses(id) ON DELETE SET NULL,   -- transferde: çıkış deposu
  movement_type VARCHAR(20) NOT NULL CHECK (movement_type IN ('in','out','transfer','adjustment')),
  quantity      INTEGER NOT NULL CHECK (quantity > 0),
  note          VARCHAR(255),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS to_warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE SET NULL;

-- Tedarik (satın alma) siparişleri: "teslim alındı" olunca stok seçilen depoya girer
CREATE TABLE IF NOT EXISTS purchase_orders (
  id           SERIAL PRIMARY KEY,
  po_code      VARCHAR(40)  NOT NULL UNIQUE,
  supplier     VARCHAR(160) NOT NULL,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
  status       VARCHAR(20)  NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','ordered','received','cancelled')),
  total_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  expected_at  DATE,
  note         VARCHAR(255),
  received_at  TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS purchase_order_items (
  id          SERIAL PRIMARY KEY,
  po_id       INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  product_id  INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  quantity    INTEGER NOT NULL CHECK (quantity > 0),
  unit_cost   NUMERIC(12,2) NOT NULL CHECK (unit_cost >= 0),
  UNIQUE (po_id, product_id)
);

-- ============ 2) Destek / LLM triyaj ============

CREATE TABLE IF NOT EXISTS tickets (
  id             SERIAL PRIMARY KEY,
  order_id       INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  customer_email VARCHAR(160) NOT NULL,
  subject        VARCHAR(200) NOT NULL,
  body           TEXT NOT NULL,
  status         VARCHAR(30) NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_review','resolved','closed')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS channel VARCHAR(20) NOT NULL DEFAULT 'web';  -- web | email | whatsapp | phone | webhook

CREATE TABLE IF NOT EXISTS ticket_classifications (
  id                  SERIAL PRIMARY KEY,
  ticket_id           INTEGER NOT NULL UNIQUE REFERENCES tickets(id) ON DELETE CASCADE,
  category            VARCHAR(60) NOT NULL,
  urgency             VARCHAR(20) NOT NULL CHECK (urgency IN ('low','medium','high','critical')),
  sentiment           VARCHAR(20) NOT NULL CHECK (sentiment IN ('positive','neutral','negative')),
  suggested_action    VARCHAR(60) NOT NULL,
  clarifying_question TEXT,
  needs_review        BOOLEAN NOT NULL DEFAULT false,
  operator_note       TEXT,
  approved_by         VARCHAR(100),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE ticket_classifications ADD COLUMN IF NOT EXISTS final_json JSONB;  -- operatörün düzenlediği hali

CREATE TABLE IF NOT EXISTS prompt_runs (
  id                SERIAL PRIMARY KEY,
  ticket_id         INTEGER REFERENCES tickets(id) ON DELETE CASCADE,
  prompt_version    VARCHAR(30) NOT NULL,
  model_name        VARCHAR(80) NOT NULL,
  raw_response      TEXT NOT NULL,
  parsed_json       JSONB,
  validation_status VARCHAR(20) NOT NULL CHECK (validation_status IN ('valid','retried_valid','failed')),
  retry_count       INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  latency_ms        INTEGER CHECK (latency_ms >= 0),
  prompt_tokens     INTEGER CHECK (prompt_tokens >= 0),
  completion_tokens INTEGER CHECK (completion_tokens >= 0),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============ 3) Otomasyon (n8n / Power Automate) ============

-- Gelen ve giden her webhook kaydedilir: hata ayıklama ve denetim için
CREATE TABLE IF NOT EXISTS webhook_events (
  id          SERIAL PRIMARY KEY,
  direction   VARCHAR(10) NOT NULL CHECK (direction IN ('in','out')),
  event_type  VARCHAR(60) NOT NULL,             -- ör. ticket.created, stock.critical
  target_url  TEXT,                             -- giden çağrının adresi
  payload     JSONB NOT NULL,
  status      VARCHAR(20) NOT NULL CHECK (status IN ('delivered','failed','skipped','accepted','rejected')),
  status_code INTEGER,
  error       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============ 4) Index'ler ============
-- Her biri bir sorgu için: yorumda hangi endpoint'i hızlandırdığı yazıyor.

-- Ürün hareket geçmişi: WHERE product_id = $1 ORDER BY created_at DESC
CREATE INDEX IF NOT EXISTS idx_movements_product_created ON stock_movements (product_id, created_at DESC);
-- Son hareketler ve dönem raporları: ORDER BY / WHERE created_at
CREATE INDEX IF NOT EXISTS idx_movements_created ON stock_movements (created_at DESC);
-- Ciro trendi ve dönem filtreleri: WHERE created_at >= ...
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders (created_at DESC);
-- Destek eşleştirmesi: WHERE customer_email = $2
CREATE INDEX IF NOT EXISTS idx_orders_customer_email ON orders (customer_email);
-- Sipariş detayı ve kategori raporları: JOIN order_items ON order_id / product_id
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items (order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_product ON order_items (product_id);
-- Kritik stok: sadece eşiğin altındaki satırları tutan kısmi (partial) index
CREATE INDEX IF NOT EXISTS idx_products_critical ON products (id) WHERE stock_qty < min_stock;
-- Talep kuyruğu ve sipariş bağlantısı
CREATE INDEX IF NOT EXISTS idx_tickets_created ON tickets (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tickets_order ON tickets (order_id);
-- Talebin son LLM çalıştırması (LATERAL ... ORDER BY created_at DESC LIMIT 1)
CREATE INDEX IF NOT EXISTS idx_prompt_runs_ticket_created ON prompt_runs (ticket_id, created_at DESC);
-- Onay bekleyen talepler (dashboard KPI)
CREATE INDEX IF NOT EXISTS idx_classifications_needs_review ON ticket_classifications (ticket_id) WHERE needs_review;
CREATE INDEX IF NOT EXISTS idx_purchase_orders_created ON purchase_orders (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_purchase_order_items_po ON purchase_order_items (po_id);
CREATE INDEX IF NOT EXISTS idx_webhook_events_created ON webhook_events (created_at DESC);

-- ============ 5) Mevcut veriye uyarlama (bir kez çalışır) ============

-- Eski siparişlerin kalemleri Merkez Depo'dan düşülmüştü
UPDATE order_items SET warehouse_id = 1 WHERE warehouse_id IS NULL AND EXISTS (SELECT 1 FROM warehouses WHERE id = 1);

-- warehouse_stock boşsa: mevcut toplam stoğu depolara dağıt (Merkez %50, Ankara %30, İzmir kalan)
INSERT INTO warehouse_stock (product_id, warehouse_id, qty)
SELECT p.id, w.id,
       CASE w.id
         WHEN 1 THEN p.stock_qty - floor(p.stock_qty * 0.3)::int - floor(p.stock_qty * 0.2)::int
         WHEN 2 THEN floor(p.stock_qty * 0.3)::int
         ELSE floor(p.stock_qty * 0.2)::int
       END
FROM products p
CROSS JOIN warehouses w
WHERE w.id IN (1, 2, 3)
  AND NOT EXISTS (SELECT 1 FROM warehouse_stock);
