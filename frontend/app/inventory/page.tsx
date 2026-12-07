"use client";

// Ürünler ve Stok Hareketleri (/inventory)
// Tüm veriler API'den gelir: ürünler, depolar, hareketler. Formlar Formik + Yup ile doğrulanır.

import { createContext, useContext, useMemo, useState, type ReactNode, useEffect } from "react";
import { Formik, Form, Field as FField, ErrorMessage } from "formik";
import * as Yup from "yup";
import toast from "react-hot-toast";
import { api, ApiError } from "@/lib/api";
import type { DbWarehouse } from "@/lib/lookups";

// ---------- Tipler ----------

type Warehouse = string; // warehouses.name
type Category = string; // products.category
type MovementType = "in" | "out" | "transfer" | "adjust";

type Product = {
  id?: number; // veritabanındaki id (henüz kaydedilmemiş ürünlerde yok)
  sku: string;
  name: string;
  category: Category;
  unit: string;
  price: number;
  minStock: number;
  stocks: Record<Warehouse, number>;
};

type Movement = {
  id: string;
  sku: string;
  type: MovementType;
  qty: number;
  from?: Warehouse;
  to?: Warehouse;
  reason: string;
  ref?: string;
  user: string;
  date: string; // ISO
};

type FormMode = "product" | "in" | "out" | "transfer";



// GET /api/products/:id/movements ve GET /api/stock-movements cevabındaki bir satır
type DbMovement = {
  id: number;
  product_id: number;
  warehouse_id: number | null;
  to_warehouse_id: number | null;
  movement_type: "in" | "out" | "transfer" | "adjustment";
  quantity: number;
  note: string | null;
  created_at: string;
  warehouse_name: string | null;
  to_warehouse_name: string | null;
  sku?: string; // sadece /stock-movements'ta
};

// ---------- Sabitler ----------

// Depolar sayfa açılınca GET /api/warehouses'tan gelir; alt bileşenler buradan okur
const WarehousesCtx = createContext<DbWarehouse[]>([]);
const useWarehouseNames = () => useContext(WarehousesCtx).map((w) => w.name);

const REASONS: Record<Exclude<FormMode, "product">, string[]> = {
  in: ["Satın alma", "Müşteri iadesi", "Üretimden giriş", "Sayım fazlası"],
  out: ["Satış", "Fire / hasar", "Tedarikçiye iade", "Sayım eksiği"],
  transfer: ["Depolar arası transfer", "Şube ihtiyacı"],
};

// GET /api/products cevabındaki bir satır (veritabanındaki sütun adlarıyla)
type DbProduct = {
  id: number;
  sku: string;
  name: string;
  category: string;
  unit_price: string; // PostgreSQL NUMERIC, JSON'a string olarak gelir (ör. "289.00")
  stock_qty: number; // tüm depoların toplamı
  min_stock: number;
  stock_by_warehouse: { warehouse_id: number; qty: number }[]; // warehouse_stock tablosundan
};

// Veritabanı satırını sayfanın kullandığı şekle çevirir (her depo için adet, stoğu olmayan depo 0)
const toProduct = (p: DbProduct, whs: DbWarehouse[]): Product => ({
  id: p.id,
  sku: p.sku,
  name: p.name,
  category: p.category as Category,
  unit: "adet",
  price: Number(p.unit_price),
  minStock: p.min_stock,
  stocks: Object.fromEntries(
    whs.map((w) => [w.name, p.stock_by_warehouse.find((s) => s.warehouse_id === w.id)?.qty ?? 0]),
  ) as Record<Warehouse, number>,
});

// Hareket satırı → ekrandaki Movement. Not alanı sipariş kodu ise referans olarak gösterilir.
const toMovement = (r: DbMovement, sku: string): Movement => {
  const ref = r.note?.match(/(SIP|PO)-[\w-]+/)?.[0];
  return {
    id: String(r.id),
    sku,
    type: r.movement_type === "adjustment" ? "adjust" : r.movement_type,
    qty: r.quantity,
    from: r.movement_type === "in" ? undefined : r.warehouse_name ?? undefined,
    to: r.movement_type === "in" ? r.warehouse_name ?? undefined : r.movement_type === "transfer" ? r.to_warehouse_name ?? undefined : undefined,
    reason: r.note ?? "—",
    ref,
    user: "—", // veritabanında kullanıcı bilgisi yok
    date: r.created_at,
  };
};

// ---------- Yardımcılar ----------

const tl = (n: number) =>
  new Intl.NumberFormat("tr-TR", { style: "currency", currency: "TRY", maximumFractionDigits: 0 }).format(n);

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleString("tr-TR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

const totalStock = (p: Product) => Object.values(p.stocks).reduce((s, n) => s + n, 0);

function stockBadge(stock: number, min: number) {
  if (stock === 0) return { label: "Tükendi", cls: "bg-red-100 text-red-700 ring-red-200" };
  if (stock < min) return { label: "Kritik", cls: "bg-amber-100 text-amber-700 ring-amber-200" };
  return { label: "Yeterli", cls: "bg-emerald-100 text-emerald-700 ring-emerald-200" };
}

const movementMeta: Record<MovementType, { label: string; dot: string; text: string; sign: string }> = {
  in: { label: "Giriş", dot: "bg-emerald-500", text: "text-emerald-700", sign: "+" },
  out: { label: "Çıkış", dot: "bg-red-500", text: "text-red-700", sign: "−" },
  transfer: { label: "Transfer", dot: "bg-blue-500", text: "text-blue-700", sign: "⇄" },
  adjust: { label: "Düzeltme", dot: "bg-slate-400", text: "text-slate-700", sign: "±" },
};

const inputCls =
  "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 shadow-sm placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 focus:outline-none";

// ---------- İkonlar ----------

type IconName = "search" | "plus" | "swap" | "x" | "history" | "box" | "down" | "up";

function Icon({ name, className = "size-4" }: { name: IconName; className?: string }) {
  const paths: Record<IconName, ReactNode> = {
    search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>,
    plus: <path d="M12 5v14M5 12h14" />,
    swap: <path d="M7 4 3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7" />,
    x: <path d="M6 6l12 12M18 6 6 18" />,
    history: <><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5M12 7v5l3 2" /></>,
    box: <><path d="M21 8 12 3 3 8v8l9 5 9-5V8Z" /><path d="m3 8 9 5 9-5M12 13v8" /></>,
    down: <path d="M12 5v14m-6-6 6 6 6-6" />,
    up: <path d="M12 19V5m-6 6 6-6 6 6" />,
  };
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {paths[name]}
    </svg>
  );
}

// ---------- Ortak UI ----------

function Overlay({ onClose, children, side = "center" }: { onClose: () => void; children: ReactNode; side?: "center" | "right" }) {
  return (
    <div className="fixed inset-0 z-50 flex" role="dialog" aria-modal="true">
      <button type="button" aria-label="Kapat" onClick={onClose} className="absolute inset-0 bg-slate-900/40 backdrop-blur-[2px]" />
      <div
        className={
          side === "right"
            ? "relative ml-auto flex h-full w-full flex-col bg-white shadow-xl sm:max-w-md"
            : "relative mt-auto flex max-h-[92dvh] w-full flex-col rounded-t-2xl bg-white shadow-xl sm:m-auto sm:max-w-lg sm:rounded-2xl"
        }
      >
        {children}
      </div>
    </div>
  );
}

function Field({ label, name, children, className = "" }: { label: string; name?: string; children: ReactNode; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1 block text-xs font-medium text-slate-600">{label}</span>
      {children}
      {name && <ErrorMessage name={name} component="p" className="mt-1 text-xs text-red-600" />}
    </label>
  );
}

// ---------- Form (Formik + Yup) ----------

type ProductValues = { name: string; sku: string; category: string; unit: string; price: number | ""; minStock: number | ""; qty: number | ""; warehouse: string };
type MovementValues = { sku: string; from: string; to: string; qty: number | ""; reason: string; ref: string };

const SKU_RE = /^[A-Z]{2,5}-\d{3,6}$/; // backend ile aynı kural

function StockForm({
  products,
  initialMode,
  initialSku,
  onClose,
  onCreateProduct,
  onMovement,
}: {
  products: Product[];
  initialMode: FormMode;
  initialSku?: string;
  onClose: () => void;
  onCreateProduct: (p: Product) => Promise<string | null>;
  onMovement: (m: Omit<Movement, "id" | "user" | "date">) => Promise<string | null>;
}) {
  const [mode, setMode] = useState<FormMode>(initialMode);
  const WAREHOUSES = useWarehouseNames();
  const categories = [...new Set(products.map((p) => p.category))].sort((a, b) => a.localeCompare(b, "tr"));

  const tabs: { key: FormMode; label: string }[] = [
    { key: "product", label: "Yeni Ürün" },
    { key: "in", label: "Giriş" },
    { key: "out", label: "Çıkış" },
    { key: "transfer", label: "Transfer" },
  ];

  const productSchema = Yup.object({
    name: Yup.string().trim().min(2, "En az 2 karakter").max(160).required("Ürün adı zorunlu"),
    sku: Yup.string()
      .trim()
      .transform((v) => v?.toUpperCase())
      .matches(SKU_RE, "Biçim: ABC-1234 (2-5 harf, tire, 3-6 rakam)")
      .notOneOf(products.map((p) => p.sku), "Bu SKU zaten kayıtlı")
      .required("SKU zorunlu"),
    category: Yup.string().trim().required("Kategori zorunlu"),
    unit: Yup.string().trim().required("Birim zorunlu"),
    price: Yup.number().typeError("Sayı girin").min(0, "Negatif olamaz").required("Fiyat zorunlu"),
    minStock: Yup.number().typeError("Sayı girin").integer("Tam sayı olmalı").min(0, "Negatif olamaz").required("Minimum stok zorunlu"),
    qty: Yup.number().typeError("Sayı girin").integer("Tam sayı olmalı").min(0, "Negatif olamaz"),
    warehouse: Yup.string().required("Depo seçin"),
  });

  const movementSchema = Yup.object({
    sku: Yup.string().required("Ürün seçin"),
    from: mode === "in" ? Yup.string() : Yup.string().required("Depo seçin"),
    to:
      mode === "out"
        ? Yup.string()
        : mode === "transfer"
          ? Yup.string().required("Depo seçin").notOneOf([Yup.ref("from")], "Kaynak ve hedef depo aynı olamaz")
          : Yup.string().required("Depo seçin"),
    qty: Yup.number()
      .typeError("Sayı girin")
      .integer("Tam sayı olmalı")
      .min(1, "En az 1")
      .required("Miktar zorunlu")
      .test("stock", "", function (qty) {
        // Çıkış ve transferde seçilen depodaki stoktan fazlası istenemez (son kontrol yine backend'de)
        if (mode === "in" || !qty) return true;
        const p = products.find((x) => x.sku === this.parent.sku);
        const available = p?.stocks[this.parent.from] ?? 0;
        return qty <= available || this.createError({ message: `Bu depoda yalnızca ${available} adet var` });
      }),
    reason: Yup.string().required("Neden seçin"),
    ref: Yup.string().trim().max(40, "En fazla 40 karakter"),
  });

  async function submitProduct(v: ProductValues) {
    const qty = Number(v.qty) || 0;
    const err = await onCreateProduct({
      sku: v.sku.trim().toUpperCase(),
      name: v.name.trim(),
      category: v.category.trim(),
      unit: v.unit.trim(),
      price: Number(v.price),
      minStock: Number(v.minStock),
      stocks: Object.fromEntries(WAREHOUSES.map((w) => [w, w === v.warehouse ? qty : 0])),
    });
    if (err) return void toast.error(err);
    onClose();
  }

  async function submitMovement(v: MovementValues) {
    if (mode === "product") return;
    const err = await onMovement({
      sku: v.sku,
      type: mode,
      qty: Number(v.qty),
      from: mode === "in" ? undefined : v.from,
      to: mode === "out" ? undefined : v.to,
      reason: v.reason,
      ref: v.ref.trim() || undefined,
    });
    if (err) return void toast.error(err);
    onClose();
  }

  const footer = (submitting: boolean) => (
    <div className="flex flex-col-reverse gap-2 border-t border-slate-100 px-4 py-3 sm:flex-row sm:justify-end sm:px-6 sm:py-4">
      <button type="button" onClick={onClose} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
        Vazgeç
      </button>
      <button type="submit" disabled={submitting} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
        {submitting ? "Kaydediliyor…" : mode === "product" ? "Ürünü kaydet" : "Hareketi kaydet"}
      </button>
    </div>
  );

  return (
    <Overlay onClose={onClose}>
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 sm:px-6 sm:py-4">
        <h2 className="text-base font-semibold text-slate-900">{mode === "product" ? "Yeni Ürün Ekle" : "Stok Hareketi"}</h2>
        <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Kapat">
          <Icon name="x" className="size-5" />
        </button>
      </div>

      <div className="px-4 pt-4 sm:px-6">
        <div className="grid grid-cols-4 rounded-lg bg-slate-100 p-1 text-xs font-medium sm:text-sm">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setMode(t.key)}
              className={`rounded-md px-2 py-1.5 transition ${mode === t.key ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {mode === "product" ? (
        <Formik<ProductValues>
          key="product"
          initialValues={{ name: "", sku: "", category: "", unit: "adet", price: "", minStock: "", qty: 0, warehouse: WAREHOUSES[0] ?? "" }}
          validationSchema={productSchema}
          onSubmit={submitProduct}
        >
          {({ isSubmitting }) => (
            <Form noValidate className="flex min-h-0 flex-1 flex-col">
              <div className="grid flex-1 grid-cols-1 gap-4 overflow-y-auto px-4 py-4 sm:grid-cols-2 sm:px-6">
                <Field label="Ürün adı" name="name" className="sm:col-span-2">
                  <FField name="name" placeholder="Örn. Kablosuz Klavye" className={inputCls} />
                </Field>
                <Field label="SKU" name="sku">
                  <FField name="sku" placeholder="ELK-0000" className={`${inputCls} font-mono uppercase`} />
                </Field>
                <Field label="Kategori" name="category">
                  <FField name="category" list="category-list" placeholder="Seçin veya yeni yazın" className={inputCls} />
                  <datalist id="category-list">
                    {categories.map((c) => <option key={c} value={c} />)}
                  </datalist>
                </Field>
                <Field label="Birim" name="unit">
                  <FField name="unit" className={inputCls} />
                </Field>
                <Field label="Satış fiyatı (₺)" name="price">
                  <FField name="price" type="number" min={0} step="0.01" className={inputCls} />
                </Field>
                <Field label="Minimum stok" name="minStock">
                  <FField name="minStock" type="number" min={0} className={inputCls} />
                </Field>
                <Field label="Açılış stoğu" name="qty">
                  <FField name="qty" type="number" min={0} className={inputCls} />
                </Field>
                <Field label="Açılış deposu" name="warehouse" className="sm:col-span-2">
                  <FField as="select" name="warehouse" className={inputCls}>
                    {WAREHOUSES.map((w) => <option key={w}>{w}</option>)}
                  </FField>
                </Field>
              </div>
              {footer(isSubmitting)}
            </Form>
          )}
        </Formik>
      ) : (
        <Formik<MovementValues>
          key={mode}
          initialValues={{
            sku: initialSku ?? products[0]?.sku ?? "",
            from: WAREHOUSES[0] ?? "",
            to: (mode === "transfer" ? WAREHOUSES[1] : WAREHOUSES[0]) ?? "",
            qty: "",
            reason: REASONS[mode][0],
            ref: "",
          }}
          validationSchema={movementSchema}
          onSubmit={submitMovement}
        >
          {({ isSubmitting, values }) => {
            const selected = products.find((p) => p.sku === values.sku);
            return (
              <Form noValidate className="flex min-h-0 flex-1 flex-col">
                <div className="grid flex-1 grid-cols-1 gap-4 overflow-y-auto px-4 py-4 sm:grid-cols-2 sm:px-6">
                  <Field label="Ürün" name="sku" className="sm:col-span-2">
                    <FField as="select" name="sku" className={inputCls}>
                      {products.map((p) => (
                        <option key={p.sku} value={p.sku}>
                          {p.sku} · {p.name}
                        </option>
                      ))}
                    </FField>
                  </Field>
                  {mode !== "in" && (
                    <Field label={mode === "transfer" ? "Kaynak depo" : "Depo"} name="from" className={mode === "out" ? "sm:col-span-2" : ""}>
                      <FField as="select" name="from" className={inputCls}>
                        {WAREHOUSES.map((w) => (
                          <option key={w} value={w}>
                            {w} ({selected?.stocks[w] ?? 0} adet)
                          </option>
                        ))}
                      </FField>
                    </Field>
                  )}
                  {mode !== "out" && (
                    <Field label={mode === "transfer" ? "Hedef depo" : "Depo"} name="to" className={mode === "in" ? "sm:col-span-2" : ""}>
                      <FField as="select" name="to" className={inputCls}>
                        {WAREHOUSES.map((w) => <option key={w}>{w}</option>)}
                      </FField>
                    </Field>
                  )}
                  <Field label="Miktar" name="qty">
                    <FField name="qty" type="number" min={1} className={inputCls} />
                  </Field>
                  <Field label="Neden" name="reason">
                    <FField as="select" name="reason" className={inputCls}>
                      {REASONS[mode].map((r) => <option key={r}>{r}</option>)}
                    </FField>
                  </Field>
                  <Field label="Belge / referans no (opsiyonel)" name="ref" className="sm:col-span-2">
                    <FField name="ref" placeholder="Örn. IRS-7800, SIP-21000" className={inputCls} />
                  </Field>
                </div>
                {footer(isSubmitting)}
              </Form>
            );
          }}
        </Formik>
      )}
    </Overlay>
  );
}

// ---------- Hareket geçmişi ----------

function HistoryDrawer({
  product,
  movements,
  onClose,
  onNewMovement,
}: {
  product: Product;
  movements: Movement[];
  onClose: () => void;
  onNewMovement: () => void;
}) {
  const total = totalStock(product);
  const WAREHOUSES = useWarehouseNames();
  return (
    <Overlay onClose={onClose} side="right">
      <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:px-6">
        <div className="min-w-0">
          <p className="font-mono text-xs text-slate-500">{product.sku}</p>
          <h2 className="truncate text-base font-semibold text-slate-900">{product.name}</h2>
          <p className="text-xs text-slate-500">{product.category} · {tl(product.price)} / {product.unit}</p>
        </div>
        <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Kapat">
          <Icon name="x" className="size-5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto">
        <div className="grid grid-cols-3 gap-2 px-4 py-4 sm:px-6">
          {WAREHOUSES.map((w) => {
            const b = stockBadge(product.stocks[w], Math.ceil(product.minStock / WAREHOUSES.length));
            return (
              <div key={w} className="rounded-xl bg-slate-50 p-3">
                <p className="truncate text-[11px] text-slate-500">{w}</p>
                <p className="text-lg font-semibold text-slate-900 tabular-nums">{product.stocks[w]}</p>
                <span className={`mt-1 inline-block rounded-full px-1.5 py-0.5 text-[10px] font-medium ring-1 ${b.cls}`}>{b.label}</span>
              </div>
            );
          })}
        </div>
        <p className="px-4 text-xs text-slate-500 sm:px-6">
          Toplam <span className="font-semibold text-slate-800">{total} {product.unit}</span> · Minimum {product.minStock}
        </p>

        <h3 className="mt-6 flex items-center gap-2 px-4 text-sm font-semibold text-slate-900 sm:px-6">
          <Icon name="history" /> Stok hareket geçmişi
        </h3>

        {movements.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-slate-500 sm:px-6">Bu ürün için henüz hareket yok.</p>
        ) : (
          <ol className="relative mx-4 mt-4 mb-6 border-l border-slate-200 sm:mx-6">
            {movements.map((m) => {
              const meta = movementMeta[m.type];
              const qtyText = m.type === "adjust" ? (m.qty > 0 ? `+${m.qty}` : `−${Math.abs(m.qty)}`) : `${meta.sign}${m.qty}`;
              return (
                <li key={m.id} className="mb-5 ml-4 last:mb-0">
                  <span className={`absolute -left-1.25 mt-1.5 size-2.5 rounded-full ring-4 ring-white ${meta.dot}`} />
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900">
                        {meta.label} <span className="font-normal text-slate-500">· {m.reason}</span>
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {m.type === "transfer" ? `${m.from} → ${m.to}` : m.to ?? m.from}
                        {m.ref && <> · <span className="font-mono">{m.ref}</span></>}
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-400">{fmtDate(m.date)} · {m.user}</p>
                    </div>
                    <span className={`shrink-0 text-sm font-semibold tabular-nums ${meta.text}`}>{qtyText}</span>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>

      <div className="border-t border-slate-100 p-4 sm:px-6">
        <button type="button" onClick={onNewMovement} className="flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800">
          <Icon name="swap" /> Bu ürün için hareket ekle
        </button>
      </div>
    </Overlay>
  );
}

// ---------- Sayfa ----------

export default function InventoryPage() {
  const [products, setProducts] = useState<Product[]>([]);
  const [warehouses, setWarehouses] = useState<DbWarehouse[]>([]);
  const WAREHOUSES = warehouses.map((w) => w.name);
  const CATEGORIES = useMemo(() => [...new Set(products.map((p) => p.category))].sort((a, b) => a.localeCompare(b, "tr")), [products]);
  const warehouseId = (name?: Warehouse) => warehouses.find((w) => w.name === name)?.id ?? null;
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [movements, setMovements] = useState<Movement[]>([]); // son hareketler (tüm ürünler)
  const [version, setVersion] = useState(0); // artınca ürünler ve son hareketler yeniden çekilir

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<Category | "all">("all");
  const [warehouse, setWarehouse] = useState<Warehouse | "all">("all");
  const [onlyCritical, setOnlyCritical] = useState(false);

  const [form, setForm] = useState<{ mode: FormMode; sku?: string } | null>(null);
  const [historySku, setHistorySku] = useState<string | null>(null);
  const [dbHistory, setDbHistory] = useState<{ productId: number; rows: DbMovement[] } | null>(null);

  const stockOf = (p: Product) => (warehouse === "all" ? totalStock(p) : p.stocks[warehouse]);
  const minOf = (p: Product) => (warehouse === "all" ? p.minStock : Math.ceil(p.minStock / Math.max(1, warehouses.length)));

  const filtered = useMemo(() => {
    const q = query.trim().toLocaleLowerCase("tr-TR");
    return products.filter((p) => {
      if (category !== "all" && p.category !== category) return false;
      if (q && !`${p.name} ${p.sku}`.toLocaleLowerCase("tr-TR").includes(q)) return false;
      if (onlyCritical) {
        const s = warehouse === "all" ? totalStock(p) : p.stocks[warehouse];
        const min = warehouse === "all" ? p.minStock : Math.ceil(p.minStock / Math.max(1, warehouses.length));
        if (s >= min) return false;
      }
      return true;
    });
  }, [products, query, category, warehouse, onlyCritical, warehouses.length]);

  const recent = movements.slice(0, 6); // API zaten en yeniden eskiye sıralı döndürüyor

  const historyProduct = products.find((p) => p.sku === historySku) ?? null;

  // API'den gelen hareketleri HistoryDrawer'ın beklediği Movement şekline çevir.
  // Sadece açık olan ürüne ait sonuç kullanılır (önceki ürünün verisi bir an bile görünmesin).
  const historyMovements = useMemo<Movement[]>(() => {
    if (!historyProduct?.id || dbHistory?.productId !== historyProduct.id) return [];
    return dbHistory.rows.map((r) => toMovement(r, historyProduct.sku));
  }, [dbHistory, historyProduct]);

  const summary = {
    products: products.length,
    units: products.reduce((s, p) => s + totalStock(p), 0),
    value: products.reduce((s, p) => s + totalStock(p) * p.price, 0),
    critical: products.filter((p) => totalStock(p) < p.minStock).length,
  };

  // Ürünler + son hareketler. Sayfa açılınca ve her kayıttan sonra (version artınca) çekilir.
  useEffect(() => {
    let ignore = false; // sayfa kapanırsa geç gelen cevabı yok say
    async function load() {
      try {
        const [rows, moves, whs] = await Promise.all([
          api.get<DbProduct[]>("/products"),
          api.get<DbMovement[]>("/stock-movements?limit=20"),
          api.get<DbWarehouse[]>("/warehouses"),
        ]);
        if (ignore) return;
        setWarehouses(whs);
        setProducts(rows.map((r) => toProduct(r, whs)));
        setMovements(moves.map((m) => toMovement(m, m.sku ?? "")));
        setLoadError(null);
      } catch (e) {
        if (!ignore) setLoadError(e instanceof ApiError ? e.message : "Ürünler alınamadı. Backend çalışıyor mu?");
      } finally {
        if (!ignore) setLoading(false);
      }
    }
    load();
    return () => {
      ignore = true;
    };
  }, [version]);
  // Seçili ürünün hareket geçmişini API'den çek.
  // historySku değişince (başka ürün açılınca) ve products değişince (yeni hareket eklenince) tekrar çalışır.
  const historyProductId = historyProduct?.id;
  useEffect(() => {
    if (!historyProductId) return;
    let ignore = false; // hızlıca başka ürüne geçilirse eski ürünün geç gelen cevabını yok say
    async function load() {
      try {
        const rows = await api.get<DbMovement[]>(`/products/${historyProductId}/movements`);
        if (!ignore) setDbHistory({ productId: historyProductId!, rows });
      } catch {
        if (!ignore) setDbHistory({ productId: historyProductId!, rows: [] });
      }
    }
    load();
    return () => {
      ignore = true;
    };
  }, [historyProductId, products]);

  // Giriş / çıkış / transfer: stok kontrolü ve güncelleme backend'de, transaction içinde
  async function applyMovement(m: Omit<Movement, "id" | "user" | "date">): Promise<string | null> {
    const product = products.find((p) => p.sku === m.sku);
    if (!product?.id) return "Ürün bulunamadı.";
    if (m.type === "adjust") return "Düzeltme hareketi desteklenmiyor.";
    try {
      await api.post("/stock-movements", {
        product_id: product.id,
        movement_type: m.type,
        warehouse_id: warehouseId(m.type === "in" ? m.to : m.from),
        to_warehouse_id: m.type === "transfer" ? warehouseId(m.to) : null,
        quantity: m.qty,
        note: m.ref ? `${m.reason} · ${m.ref}` : m.reason,
      });
    } catch (e) {
      return e instanceof ApiError ? e.message : "Sunucuya ulaşılamadı.";
    }
    setVersion((v) => v + 1); // depo stokları ve son hareketler veritabanından yenilensin
    toast.success(`${product.sku}: ${m.qty} adet ${m.type === "in" ? "giriş" : m.type === "out" ? "çıkış" : "transfer"} kaydedildi`);
    return null;
  }

  // Yeni ürün + açılış stoğu: POST /api/products (tek transaction)
  async function createProduct(p: Product): Promise<string | null> {
    try {
      await api.post("/products", {
        sku: p.sku,
        name: p.name,
        category: p.category,
        unit_price: p.price,
        min_stock: p.minStock,
        initial_stock: WAREHOUSES.map((w) => ({ warehouse_id: warehouseId(w), qty: p.stocks[w] ?? 0 })).filter((s) => s.qty > 0),
      });
    } catch (e) {
      return e instanceof ApiError ? e.message : "Sunucuya ulaşılamadı.";
    }
    setVersion((v) => v + 1);
    toast.success(`${p.sku} · ${p.name} eklendi`);
    return null;
  }

  const hasFilter = query || category !== "all" || warehouse !== "all" || onlyCritical;

  return (
    <WarehousesCtx.Provider value={warehouses}>
    <main className="min-h-dvh bg-slate-50">
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
        {/* Başlık */}
        <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Envanter</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">Ürünler ve Stok Hareketleri</h1>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:flex">
            <button
              type="button"
              onClick={() => setForm({ mode: "in" })}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50 sm:px-4"
            >
              <Icon name="swap" /> Stok hareketi
            </button>
            <button
              type="button"
              onClick={() => setForm({ mode: "product" })}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white shadow-sm hover:bg-slate-800 sm:px-4"
            >
              <Icon name="plus" /> Yeni ürün
            </button>
          </div>
        </header>

        {/* Özet */}
        <section className="mt-6 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          {[
            { k: "Ürün çeşidi", v: summary.products.toLocaleString("tr-TR") },
            { k: "Toplam stok", v: summary.units.toLocaleString("tr-TR") },
            { k: "Stok değeri", v: tl(summary.value) },
            { k: "Kritik ürün", v: summary.critical.toString(), warn: summary.critical > 0 },
          ].map((s) => (
            <div key={s.k} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-xs text-slate-500">{s.k}</p>
              <p className={`mt-1 truncate text-lg font-semibold tabular-nums sm:text-2xl ${s.warn ? "text-red-600" : "text-slate-900"}`}>{s.v}</p>
            </div>
          ))}
        </section>

        <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-[1fr_20rem]">
          {/* Ürün listesi */}
          <section className="min-w-0 rounded-2xl border border-slate-200 bg-white shadow-sm">
            {/* Filtreler */}
            <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:p-5 lg:flex-row lg:items-center">
              <div className="relative flex-1">
                <Icon name="search" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Ürün adı veya SKU ara…"
                  className={`${inputCls} pl-9`}
                />
              </div>
              <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
                <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Kategori" className={`${inputCls} sm:w-40`}>
                  <option value="all">Tüm kategoriler</option>
                  {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
                </select>
                <select value={warehouse} onChange={(e) => setWarehouse(e.target.value)} aria-label="Depo" className={`${inputCls} sm:w-40`}>
                  <option value="all">Tüm depolar</option>
                  {WAREHOUSES.map((w) => <option key={w}>{w}</option>)}
                </select>
                <label className="col-span-2 inline-flex cursor-pointer items-center gap-2 text-sm whitespace-nowrap text-slate-600 sm:col-span-1 sm:px-1">
                  <input type="checkbox" checked={onlyCritical} onChange={(e) => setOnlyCritical(e.target.checked)} className="size-4 rounded border-slate-300 accent-slate-900" />
                  Yalnızca kritik
                </label>
              </div>
            </div>

            <div className="flex items-center justify-between px-4 py-2 text-xs text-slate-500 sm:px-5">
              <span>{filtered.length} ürün listeleniyor{warehouse !== "all" && ` · ${warehouse} stoğu`}</span>
              {hasFilter && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    setCategory("all");
                    setWarehouse("all");
                    setOnlyCritical(false);
                  }}
                  className="font-medium text-blue-600 hover:text-blue-700"
                >
                  Filtreleri temizle
                </button>
              )}
            </div>

            {loading || loadError || filtered.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-4 py-16 text-center text-slate-500">
                <Icon name="box" className={`size-8 ${loadError ? "text-red-300" : "text-slate-300"} ${loading ? "animate-pulse" : ""}`} />
                <p className={`text-sm ${loadError ? "text-red-600" : ""}`}>
                  {loading ? "Ürünler yükleniyor…" : loadError ?? "Filtrelere uyan ürün bulunamadı."}
                </p>
              </div>
            ) : (
              <>
                {/* Mobil: kartlar */}
                <ul className="divide-y divide-slate-100 md:hidden">
                  {filtered.map((p) => {
                    const s = stockOf(p);
                    const b = stockBadge(s, minOf(p));
                    return (
                      <li key={p.sku} className="px-4 py-3">
                        <button type="button" onClick={() => setHistorySku(p.sku)} className="flex w-full items-start justify-between gap-3 text-left">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-slate-900">{p.name}</p>
                            <p className="mt-0.5 text-xs text-slate-500">
                              <span className="font-mono">{p.sku}</span> · {p.category}
                            </p>
                          </div>
                          <div className="shrink-0 text-right">
                            <p className="text-sm font-semibold text-slate-900 tabular-nums">
                              {s} <span className="text-xs font-normal text-slate-500">{p.unit}</span>
                            </p>
                            <span className={`mt-1 inline-block rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ${b.cls}`}>{b.label}</span>
                          </div>
                        </button>
                        <div className="mt-2 flex gap-2">
                          <button type="button" onClick={() => setForm({ mode: "in", sku: p.sku })} className="flex-1 rounded-md border border-slate-200 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-50">Giriş</button>
                          <button type="button" onClick={() => setForm({ mode: "out", sku: p.sku })} className="flex-1 rounded-md border border-slate-200 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50">Çıkış</button>
                          <button type="button" onClick={() => setForm({ mode: "transfer", sku: p.sku })} className="flex-1 rounded-md border border-slate-200 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50">Transfer</button>
                        </div>
                      </li>
                    );
                  })}
                </ul>

                {/* Tablet/Masaüstü: tablo */}
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 text-left text-xs font-medium text-slate-500">
                      <tr>
                        <th className="px-5 py-3">Ürün</th>
                        <th className="px-3 py-3">Kategori</th>
                        {warehouse === "all" ? (
                          WAREHOUSES.map((w) => (
                            <th key={w} className="hidden px-3 py-3 text-right lg:table-cell">{w.replace(" Depo", "")}</th>
                          ))
                        ) : null}
                        <th className="px-3 py-3 text-right">{warehouse === "all" ? "Toplam" : "Stok"}</th>
                        <th className="px-3 py-3">Durum</th>
                        <th className="px-5 py-3 text-right">İşlem</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filtered.map((p) => {
                        const s = stockOf(p);
                        const b = stockBadge(s, minOf(p));
                        return (
                          <tr key={p.sku} className="hover:bg-slate-50">
                            <td className="px-5 py-3">
                              <button type="button" onClick={() => setHistorySku(p.sku)} className="text-left">
                                <p className="font-medium text-slate-900 hover:text-blue-600">{p.name}</p>
                                <p className="font-mono text-xs text-slate-500">{p.sku}</p>
                              </button>
                            </td>
                            <td className="px-3 py-3 text-slate-600">{p.category}</td>
                            {warehouse === "all" &&
                              WAREHOUSES.map((w) => (
                                <td key={w} className="hidden px-3 py-3 text-right text-slate-600 tabular-nums lg:table-cell">{p.stocks[w]}</td>
                              ))}
                            <td className="px-3 py-3 text-right font-semibold text-slate-900 tabular-nums">
                              {s} <span className="text-xs font-normal text-slate-400">{p.unit}</span>
                            </td>
                            <td className="px-3 py-3">
                              <span className={`rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ${b.cls}`}>{b.label}</span>
                            </td>
                            <td className="px-5 py-3">
                              <div className="flex justify-end gap-1">
                                <button type="button" title="Giriş" onClick={() => setForm({ mode: "in", sku: p.sku })} className="rounded-md p-1.5 text-emerald-600 hover:bg-emerald-50"><Icon name="down" /></button>
                                <button type="button" title="Çıkış" onClick={() => setForm({ mode: "out", sku: p.sku })} className="rounded-md p-1.5 text-red-600 hover:bg-red-50"><Icon name="up" /></button>
                                <button type="button" title="Transfer" onClick={() => setForm({ mode: "transfer", sku: p.sku })} className="rounded-md p-1.5 text-blue-600 hover:bg-blue-50"><Icon name="swap" /></button>
                                <button type="button" title="Hareket geçmişi" onClick={() => setHistorySku(p.sku)} className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100"><Icon name="history" /></button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>

          {/* Son hareketler */}
          <aside className="rounded-2xl border border-slate-200 bg-white shadow-sm xl:self-start">
            <div className="border-b border-slate-100 p-4 sm:p-5">
              <h2 className="text-base font-semibold text-slate-900">Son Hareketler</h2>
              <p className="text-sm text-slate-500">Tüm depolardaki son işlemler</p>
            </div>
            <ul className="divide-y divide-slate-100">
              {recent.map((m) => {
                const meta = movementMeta[m.type];
                const p = products.find((x) => x.sku === m.sku);
                return (
                  <li key={m.id}>
                    <button type="button" onClick={() => setHistorySku(m.sku)} className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-slate-50 sm:px-5">
                      <span className={`mt-1.5 size-2 shrink-0 rounded-full ${meta.dot}`} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-slate-900">{p?.name ?? m.sku}</p>
                        <p className="truncate text-xs text-slate-500">{meta.label} · {m.reason}</p>
                        <p className="text-[11px] text-slate-400">{fmtDate(m.date)}</p>
                      </div>
                      <span className={`shrink-0 text-sm font-semibold tabular-nums ${meta.text}`}>
                        {m.type === "adjust" ? (m.qty > 0 ? `+${m.qty}` : `−${Math.abs(m.qty)}`) : `${meta.sign}${m.qty}`}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </aside>
        </div>
      </div>

      {form && (
        <StockForm
          products={products}
          initialMode={form.mode}
          initialSku={form.sku}
          onClose={() => setForm(null)}
          onCreateProduct={createProduct}
          onMovement={applyMovement}
        />
      )}

      {historyProduct && !form && (
        <HistoryDrawer
          product={historyProduct}
          movements={historyMovements}
          onClose={() => setHistorySku(null)}
          onNewMovement={() => setForm({ mode: "in", sku: historyProduct.sku })}
        />
      )}
    </main>
    </WarehousesCtx.Provider>
  );
}
