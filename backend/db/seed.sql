-- Başlangıç verisi: depolar, ürün kataloğu ve açılış stokları
-- Çalıştırma: npm run db:seed

-- Depolar
INSERT INTO warehouses (name, city)
SELECT v.name, v.city
FROM (VALUES ('Merkez Depo', 'İstanbul'), ('Ankara Depo', 'Ankara'), ('İzmir Depo', 'İzmir')) AS v(name, city)
WHERE NOT EXISTS (SELECT 1 FROM warehouses);

-- Ürünler (stock_qty = üç deponun toplamı)
INSERT INTO products (sku, name, category, unit_price, stock_qty, min_stock) VALUES
  ('ELK-1042', 'USB-C Şarj Kablosu 1m',   'Elektronik', 149,  18,  50),
  ('ELK-0773', 'Kablosuz Mouse',          'Elektronik', 459,  26,  20),
  ('ELK-0510', 'Bluetooth Kulaklık',      'Elektronik', 1299, 71,  15),
  ('GDA-0318', 'Filtre Kahve 500g',       'Gıda',       289,  35,  40),
  ('GDA-1120', 'Zeytinyağı 1L',           'Gıda',       399,  112, 35),
  ('KRT-2201', 'A4 Fotokopi Kağıdı',      'Kırtasiye',  649,  74,  60),
  ('KRT-0045', 'Tükenmez Kalem (50''li)', 'Kırtasiye',  219,  143, 25),
  ('TMZ-0087', 'Sıvı El Sabunu 1L',       'Temizlik',   89,   97,  45),
  ('TMZ-0310', 'Yüzey Temizleyici 2.5L',  'Temizlik',   139,  173, 30)
ON CONFLICT (sku) DO NOTHING;

-- Depo bazında stok: toplam stoğu dağıt (Merkez %50, Ankara %30, İzmir %20)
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
ON CONFLICT (product_id, warehouse_id) DO NOTHING;
