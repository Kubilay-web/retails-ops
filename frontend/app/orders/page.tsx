"use client";

// Siparişler (/orders)
// Satış siparişleri: oluşturulunca stok, yeten depodan düşer (POST /orders). İptalde aynı depoya geri döner.
// Tedarik siparişleri: "teslim alındı" olunca stok seçilen depoya girer (PATCH /purchase-orders/:id/status).
// Tüm stok değişimleri backend'de, transaction içinde yapılır.

import { api, ApiError } from "@/lib/api";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useFormik } from "formik";
import * as Yup from "yup";
import toast from "react-hot-toast";
import { uniq, type DbWarehouse } from "@/lib/lookups";

// ---------- Tipler ----------

type Warehouse = string; // warehouses.name
type OrderType = "sales" | "purchase";
type SalesStatus = "draft" | "confirmed" | "shipped" | "delivered" | "cancelled";
type PurchaseStatus = "draft" | "ordered" | "received" | "cancelled";
type Status = SalesStatus | PurchaseStatus;


// name ve currentStock veritabanından gelen siparişlerde dolu (GET /orders/:id)
type OrderLine = { sku: string; qty: number; unitPrice: number; name?: string; currentStock?: number };
type LogEntry = { at: string; text: string; stock?: boolean };

type Order = {
  id: string;
  type: OrderType;
  party: string; // müşteri veya tedarikçi
  warehouse: Warehouse;
  status: Status;
  lines: OrderLine[];
  createdAt: string;
  expectedAt?: string;
  note?: string;
  log: LogEntry[];
  dbId?: number; // satış siparişinin veritabanı id'si (detay isteği için)
  poId?: number; // tedarik siparişinin veritabanı id'si
  total?: number; // veritabanındaki total_amount
};

// GET /api/orders cevabındaki bir satır
type DbOrder = {
  id: number;
  order_code: string;
  customer_email: string;
  status: "pending" | "confirmed" | "shipped" | "delivered" | "cancelled" | "returned";
  total_amount: string; // NUMERIC → string (ör. "1737.00")
  created_at: string;
};

// GET /api/products cevabından formun kullandığı alanlar
type DbProductLite = {
  id: number;
  sku: string;
  name: string;
  unit_price: string;
  stock_qty: number;
  stock_by_warehouse: { warehouse_id: number; qty: number }[];
};

// GET /api/purchase-orders cevabındaki bir satır (kalemleriyle)
type DbPurchaseOrder = {
  id: number;
  po_code: string;
  supplier: string;
  warehouse_id: number;
  warehouse_name: string;
  status: PurchaseStatus;
  total_amount: string;
  expected_at: string | null;
  note: string | null;
  received_at: string | null;
  created_at: string;
  items: { product_id: number; sku: string; name: string; quantity: number; unit_cost: string | number; current_stock: number }[];
};

// POST /api/purchase-orders gövdesi
type NewPurchaseInput = {
  supplier: string;
  warehouse_id: number;
  status: "draft" | "ordered";
  expected_at: string | null;
  note: string | null;
  items: { product_id: number; quantity: number; unit_cost: number }[];
};

const toPurchaseOrder = (po: DbPurchaseOrder): Order => ({
  id: po.po_code,
  poId: po.id,
  type: "purchase",
  party: po.supplier,
  warehouse: po.warehouse_name,
  status: po.status,
  lines: po.items.map((i) => ({ sku: i.sku, name: i.name, qty: i.quantity, unitPrice: Number(i.unit_cost), currentStock: i.current_stock })),
  total: Number(po.total_amount),
  createdAt: po.created_at,
  expectedAt: po.expected_at ?? undefined,
  note: po.note ?? undefined,
  log: [
    { at: po.created_at, text: po.status === "draft" ? "Taslak oluşturuldu" : "Tedarik siparişi oluşturuldu" },
    ...(po.received_at ? [{ at: po.received_at, text: `Teslim alındı · ${po.warehouse_name} stoğuna eklendi`, stock: true }] : []),
  ],
});

// GET /api/orders/:id cevabı
type DbOrderDetail = DbOrder & {
  items: { product_id: number; sku: string; name: string; quantity: number; unit_price: string; line_total: string; current_stock: number }[];
};

const toLines = (d: DbOrderDetail): OrderLine[] =>
  d.items.map((it) => ({ sku: it.sku, name: it.name, qty: it.quantity, unitPrice: Number(it.unit_price), currentStock: it.current_stock }));

// Veritabanı durumu → sayfadaki durum.
// Backend'de stok sipariş oluşturulurken düşüyor; "pending" sipariş = stoğu ayrılmış, sevk bekleyen sipariş.
const DB_STATUS: Record<DbOrder["status"], SalesStatus> = {
  pending: "confirmed",
  confirmed: "confirmed",
  shipped: "shipped",
  delivered: "delivered",
  cancelled: "cancelled",
  returned: "cancelled",
};

const toOrder = (o: DbOrder): Order => ({
  id: o.order_code,
  dbId: o.id,
  type: "sales",
  party: o.customer_email,
  warehouse: "Merkez Depo",
  status: DB_STATUS[o.status],
  lines: [], // kalemler detayda (GET /orders/:id) çekilecek
  total: Number(o.total_amount),
  createdAt: o.created_at,
  log: [{ at: o.created_at, text: "Sipariş oluşturuldu · stok düşüldü", stock: true }],
});

type Toast = { id: string; title: string; lines: string[]; tone: "ok" | "err" };

// ---------- Sabitler ----------



const SALES_FLOW: SalesStatus[] = ["draft", "confirmed", "shipped", "delivered"];
const PURCHASE_FLOW: PurchaseStatus[] = ["draft", "ordered", "received"];

const STATUS_META: Record<Status, { label: string; cls: string; dot: string }> = {
  draft: { label: "Taslak", cls: "bg-slate-100 text-slate-700 ring-slate-200", dot: "bg-slate-400" },
  confirmed: { label: "Onaylandı", cls: "bg-blue-100 text-blue-700 ring-blue-200", dot: "bg-blue-500" },
  ordered: { label: "Sipariş verildi", cls: "bg-blue-100 text-blue-700 ring-blue-200", dot: "bg-blue-500" },
  shipped: { label: "Sevk edildi", cls: "bg-violet-100 text-violet-700 ring-violet-200", dot: "bg-violet-500" },
  received: { label: "Teslim alındı", cls: "bg-emerald-100 text-emerald-700 ring-emerald-200", dot: "bg-emerald-500" },
  delivered: { label: "Teslim edildi", cls: "bg-emerald-100 text-emerald-700 ring-emerald-200", dot: "bg-emerald-500" },
  cancelled: { label: "İptal", cls: "bg-red-100 text-red-700 ring-red-200", dot: "bg-red-500" },
};

// Bir sonraki adım için buton metni ve stok etkisi
function nextStep(order: Order): { to: Status; label: string; stock?: "out" | "in" } | null {
  if (order.type === "sales") {
    if (order.status === "draft") return { to: "confirmed", label: "Siparişi onayla" };
    // Veritabanı siparişinde stok zaten oluşturulurken düşüldü → sevkte tekrar düşülmez
    if (order.status === "confirmed" && order.dbId) return { to: "shipped", label: "Sevk edildi olarak işaretle" };
    if (order.status === "confirmed") return { to: "shipped", label: "Sevk et ve stoktan düş", stock: "out" };
    if (order.status === "shipped") return { to: "delivered", label: "Teslim edildi olarak işaretle" };
  } else {
    if (order.status === "draft") return { to: "ordered", label: "Tedarikçiye ilet" };
    if (order.status === "ordered") return { to: "received", label: "Teslim al ve stoğa ekle", stock: "in" };
  }
  return null;
}

// Satış: oluşturulurken stok düşer. Tedarik: teslim alınınca stoğa girer.
const stockApplied = (o: Order) => (o.type === "sales" ? o.status !== "cancelled" : o.status === "received");

// ---------- Yardımcılar ----------

const tl = (n: number) =>
  new Intl.NumberFormat("tr-TR", { style: "currency", currency: "TRY", maximumFractionDigits: 0 }).format(n);

const fmtDateTime = (iso: string) =>
  new Date(iso).toLocaleString("tr-TR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("tr-TR", { day: "2-digit", month: "short", year: "numeric" });

// Veritabanından gelen siparişlerde toplam hazır (total), kalemler listede yok → onu kullan.
// Ekranda oluşturulan siparişlerde toplam kalemlerden hesaplanır.
const orderTotal = (o: { lines: OrderLine[]; total?: number }) =>
  o.total ?? o.lines.reduce((s, l) => s + l.qty * l.unitPrice, 0);
const nowIso = () => new Date().toISOString().slice(0, 19);

const inputCls =
  "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 shadow-sm placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 focus:outline-none";

// ---------- İkonlar ----------

type IconName = "search" | "plus" | "x" | "cart" | "truck" | "check" | "trash" | "chevron" | "box" | "alert";

function Icon({ name, className = "size-4" }: { name: IconName; className?: string }) {
  const paths: Record<IconName, ReactNode> = {
    search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>,
    plus: <path d="M12 5v14M5 12h14" />,
    x: <path d="M6 6l12 12M18 6 6 18" />,
    cart: <><circle cx="9" cy="20" r="1.5" /><circle cx="18" cy="20" r="1.5" /><path d="M2 3h3l2.7 12.4a2 2 0 0 0 2 1.6h7.6a2 2 0 0 0 2-1.5L21 8H6" /></>,
    truck: <><path d="M3 6h11v10H3zM14 9h4l3 3v4h-7" /><circle cx="7" cy="18" r="1.8" /><circle cx="17.5" cy="18" r="1.8" /></>,
    check: <path d="m5 12 5 5 9-10" />,
    trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />,
    chevron: <path d="m9 6 6 6-6 6" />,
    box: <><path d="M21 8 12 3 3 8v8l9 5 9-5V8Z" /><path d="m3 8 9 5 9-5M12 13v8" /></>,
    alert: <path d="M12 9v4m0 4h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />,
  };
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {paths[name]}
    </svg>
  );
}

// ---------- Ortak UI ----------

function Overlay({ onClose, children, side = "center" }: { onClose: () => void; children: ReactNode; side?: "center" | "right" }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-40 flex" role="dialog" aria-modal="true">
      <button type="button" aria-label="Kapat" onClick={onClose} className="absolute inset-0 bg-slate-900/40 backdrop-blur-[2px]" />
      <div
        className={
          side === "right"
            ? "relative ml-auto flex h-full w-full flex-col bg-white shadow-xl sm:max-w-xl"
            : "relative mt-auto flex max-h-[94dvh] w-full flex-col rounded-t-2xl bg-white shadow-xl sm:m-auto sm:max-w-3xl sm:rounded-2xl"
        }
      >
        {children}
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: Status }) {
  const m = STATUS_META[status];
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ${m.cls}`}>{m.label}</span>;
}

function TypeBadge({ type }: { type: OrderType }) {
  return type === "sales" ? (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-600"><Icon name="cart" className="size-3.5" /> Satış</span>
  ) : (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-600"><Icon name="truck" className="size-3.5" /> Tedarik</span>
  );
}

// ---------- Durum adımları ----------

function Stepper({ order }: { order: Order }) {
  const flow: Status[] = order.type === "sales" ? SALES_FLOW : PURCHASE_FLOW;
  const cancelled = order.status === "cancelled";
  const current = cancelled ? -1 : flow.indexOf(order.status);

  return (
    <ol className="flex items-start">
      {flow.map((s, i) => {
        const done = i <= current;
        const isStockStep = s === "shipped" || s === "received";
        return (
          <li key={s} className="relative flex flex-1 flex-col items-center text-center">
            {i > 0 && (
              <span className={`absolute top-3 right-1/2 h-0.5 w-full ${i <= current ? "bg-slate-900" : "bg-slate-200"}`} />
            )}
            <span
              className={`relative grid size-6 place-items-center rounded-full text-[11px] font-semibold ring-4 ring-white ${
                done ? "bg-slate-900 text-white" : "bg-slate-200 text-slate-500"
              }`}
            >
              {done ? <Icon name="check" className="size-3.5" /> : i + 1}
            </span>
            <span className={`mt-1.5 px-1 text-[11px] leading-tight sm:text-xs ${done ? "font-medium text-slate-900" : "text-slate-500"}`}>
              {STATUS_META[s].label}
            </span>
            {isStockStep && <span className="mt-0.5 text-[10px] text-slate-400">stok {order.type === "sales" ? "düşer" : "girer"}</span>}
          </li>
        );
      })}
    </ol>
  );
}

// ---------- Sipariş detayı ----------

function OrderDrawer({
  order,
  onClose,
  onAdvance,
  onCancel,
  linesLoading = false,
}: {
  order: Order;
  onClose: () => void;
  onAdvance: (o: Order) => void;
  onCancel: (o: Order) => void;
  linesLoading?: boolean;
}) {
  const step = nextStep(order);
  const applied = stockApplied(order);
  const showImpact = order.status !== "cancelled";

  const shortages = order.lines.filter((l) => step?.stock === "out" && (l.currentStock ?? 0) < l.qty);
  // Satış: sevk edilmeden iptal edilebilir (backend stoğu geri ekler). Tedarik: teslim alınmadan iptal edilebilir.
  const canCancel = order.type === "sales" ? order.status === "confirmed" : order.status === "draft" || order.status === "ordered";

  return (
    <Overlay onClose={onClose} side="right">
      <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:px-6">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-mono text-base font-semibold text-slate-900">{order.id}</h2>
            <StatusBadge status={order.status} />
          </div>
          <p className="mt-1 truncate text-sm text-slate-600">{order.party}</p>
          <p className="text-xs text-slate-500">
            <TypeBadge type={order.type} /> · {order.warehouse} · {fmtDate(order.createdAt)}
          </p>
        </div>
        <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Kapat">
          <Icon name="x" className="size-5" />
        </button>
      </div>

      <div className="flex-1 space-y-6 overflow-y-auto px-4 py-5 sm:px-6">
        {order.status === "cancelled" ? (
          <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">
            Bu sipariş iptal edildi. {order.dbId ? "Stok geri eklendi." : "Stok etkilenmedi."}
          </p>
        ) : (
          <Stepper order={order} />
        )}

        {order.expectedAt && order.status === "ordered" && (
          <p className="rounded-xl bg-blue-50 px-4 py-3 text-sm text-blue-800">Beklenen teslim: <span className="font-medium">{fmtDate(order.expectedAt)}</span></p>
        )}

        {/* Kalemler + stok etkisi */}
        <section>
          <div className="mb-2 flex items-end justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900">Kalemler ve stok durumu</h3>
            {showImpact && (
              <span className={`text-[11px] font-medium ${applied ? "text-emerald-600" : "text-slate-500"}`}>
                {applied ? "✓ Stoğa işlendi" : order.type === "sales" ? "Sevkte stoktan düşecek" : "Teslimde stoğa girecek"}
              </span>
            )}
          </div>
          {linesLoading && <p className="rounded-xl border border-slate-200 px-3 py-6 text-center text-xs text-slate-500">Kalemler yükleniyor…</p>}
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 empty:hidden">
            {order.lines.map((l) => {
              const name = l.name ?? l.sku;
              const unit = "adet";
              const now = l.currentStock ?? 0; // satışta toplam stok, tedarikte giriş deposunun stoğu
              const after = order.type === "sales" ? now - l.qty : now + l.qty;
              const short = !applied && order.type === "sales" && after < 0;
              return (
                <li key={l.sku} className="p-3 sm:px-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-900">{name}</p>
                      <p className="text-xs text-slate-500">
                        <span className="font-mono">{l.sku}</span> · {l.qty} {unit} × {tl(l.unitPrice)}
                      </p>
                    </div>
                    <p className="shrink-0 text-sm font-semibold text-slate-900 tabular-nums">{tl(l.qty * l.unitPrice)}</p>
                  </div>
                  {showImpact && (
                    <div className={`mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-2.5 py-1.5 text-xs ${short ? "bg-red-50 text-red-700" : "bg-slate-50 text-slate-600"}`}>
                      <Icon name="box" className="size-3.5" />
                      {applied ? (
                        <span>
                          Güncel stok ({order.type === "sales" ? "tüm depolar" : order.warehouse}): <span className="font-semibold tabular-nums">{now}</span>
                        </span>
                      ) : (
                        <span className="tabular-nums">
                          Mevcut <span className="font-semibold">{now}</span> →{" "}
                          <span className="font-semibold">{after}</span> {order.type === "sales" ? `(−${l.qty})` : `(+${l.qty})`}
                        </span>
                      )}
                      {short && <span className="font-medium">· {Math.abs(after)} {unit} eksik</span>}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="mt-3 flex items-center justify-between px-1 text-sm">
            <span className="text-slate-500">Toplam ({order.lines.length} kalem)</span>
            <span className="text-base font-semibold text-slate-900 tabular-nums">{tl(orderTotal(order))}</span>
          </div>
          {order.note && <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">Not: {order.note}</p>}
        </section>

        {/* Geçmiş */}
        <section>
          <h3 className="mb-3 text-sm font-semibold text-slate-900">İşlem geçmişi</h3>
          <ol className="relative ml-1 border-l border-slate-200">
            {[...order.log].reverse().map((e, i) => (
              <li key={i} className="mb-4 ml-4 last:mb-0">
                <span className={`absolute -left-1.25 mt-1.5 size-2.5 rounded-full ring-4 ring-white ${e.stock ? "bg-emerald-500" : "bg-slate-300"}`} />
                <p className={`text-sm ${e.stock ? "font-medium text-emerald-700" : "text-slate-800"}`}>{e.text}</p>
                <p className="text-[11px] text-slate-400">{fmtDateTime(e.at)}</p>
              </li>
            ))}
          </ol>
        </section>
      </div>

      {(step || canCancel) && (
        <div className="space-y-2 border-t border-slate-100 p-4 sm:px-6">
          {shortages.length > 0 && (
            <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
              <Icon name="alert" className="mt-0.5 size-4 shrink-0" />
              {order.warehouse} içinde {shortages.length} kalem için yeterli stok yok. Sevk için önce stok girişi yapın veya tedarik siparişi oluşturun.
            </p>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            {canCancel && (
              <button type="button" onClick={() => onCancel(order)} className="rounded-lg border border-red-200 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50">
                Siparişi iptal et
              </button>
            )}
            {step && (
              <button
                type="button"
                disabled={shortages.length > 0}
                onClick={() => onAdvance(order)}
                className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-300"
              >
                {step.label}
              </button>
            )}
          </div>
        </div>
      )}
    </Overlay>
  );
}

// ---------- Sipariş oluşturma ----------

// Formun ürün seçeneği (veritabanındaki ürünler). Satışta stok = toplam, tedarikte = giriş deposundaki stok.
type CatalogItem = { id?: number; sku: string; name: string; unit: string; price: number; stock: number };

// Satış siparişi için backend'e gidecek veri (POST /api/orders)
type NewOrderInput = { customer_email: string; items: { product_id: number; quantity: number }[] };

type OrderFormValues = { party: string; warehouseId: number; expectedAt: string; note: string; lines: OrderLine[] };

// Formik hata nesnesini (iç içe: lines[0].qty) düz mesaj listesine çevirir
const flattenErrors = (e: unknown): string[] =>
  typeof e === "string" ? [e] : e && typeof e === "object" ? Object.values(e).flatMap(flattenErrors) : [];

function CreateOrderModal({
  initialType,
  dbProducts,
  warehouses,
  parties,
  onClose,
  onCreatePo,
  onCreateDb,
}: {
  initialType: OrderType;
  dbProducts: DbProductLite[];
  warehouses: DbWarehouse[]; // GET /api/warehouses
  parties: Record<OrderType, string[]>; // geçmiş siparişlerden müşteri / tedarikçi önerileri
  onClose: () => void;
  onCreatePo: (input: NewPurchaseInput) => Promise<string | null>; // tedarik (API) → hata mesajı veya null
  onCreateDb: (input: NewOrderInput) => Promise<string | null>; // satış (API) → hata mesajı veya null
}) {
  const [type, setType] = useState<OrderType>(initialType);
  const isDb = type === "sales"; // satış: fiyat ürün kartından, depo otomatik seçilir
  const submitStatus = useRef<"draft" | "ordered">("ordered"); // tedarikte hangi butona basıldı

  // Tedarikte birim maliyet varsayılanı: satış fiyatının %60'ı (düzenlenebilir)
  const catalogFor = (t: OrderType, whId: number): CatalogItem[] =>
    dbProducts.map((p) => ({
      id: p.id,
      sku: p.sku,
      name: p.name,
      unit: "adet",
      price: t === "sales" ? Number(p.unit_price) : Math.round(Number(p.unit_price) * 0.6),
      stock: t === "sales" ? p.stock_qty : (p.stock_by_warehouse.find((s) => s.warehouse_id === whId)?.qty ?? 0),
    }));
  const firstLine = (list: CatalogItem[]): OrderLine[] => (list[0] ? [{ sku: list[0].sku, qty: 1, unitPrice: list[0].price }] : []);
  const defaultWh = warehouses[0]?.id ?? 0;
  const initialFor = (t: OrderType): OrderFormValues => ({ party: "", warehouseId: defaultWh, expectedAt: "", note: "", lines: firstLine(catalogFor(t, defaultWh)) });

  const today = new Date().toLocaleDateString("sv-SE"); // YYYY-MM-DD, yerel saat
  const schema = Yup.object({
    party: isDb
      ? Yup.string().trim().email("Geçerli bir e-posta girin").required("Müşteri e-postası girin")
      : Yup.string().trim().min(2, "Tedarikçi adı çok kısa").max(160).required("Tedarikçi girin"),
    warehouseId: Yup.number().min(1, "Depo seçin").required("Depo seçin"),
    expectedAt: Yup.string().test("future", "Beklenen teslim tarihi geçmişte olamaz", (v) => !v || v >= today),
    note: Yup.string().max(255, "Not en fazla 255 karakter olabilir"),
    lines: Yup.array()
      .of(
        Yup.object({
          sku: Yup.string().required("Ürün seçin"),
          qty: Yup.number().typeError("Miktar sayı olmalı").integer("Miktar tam sayı olmalı").min(1, "Tüm miktarlar 0'dan büyük olmalı").required("Miktar girin"),
          unitPrice: Yup.number().typeError("Fiyat sayı olmalı").min(0, "Fiyat negatif olamaz"),
        }),
      )
      .min(1, "En az bir kalem ekleyin")
      .test("unique", "Aynı ürün birden fazla satırda olamaz", (ls) => !ls || new Set(ls.map((l) => l.sku)).size === ls.length),
  });

  const formik = useFormik<OrderFormValues>({
    initialValues: initialFor(initialType),
    validationSchema: schema,
    onSubmit: async (v) => {
      const cat = catalogFor(type, v.warehouseId);
      const idOf = (sku: string) => cat.find((c) => c.sku === sku)!.id!;
      // Satış → API. Stok kontrolü ve düşümü backend'de, transaction içinde yapılır.
      // Tedarik → POST /api/purchase-orders (stok teslim alınınca girer)
      const err = isDb
        ? await onCreateDb({ customer_email: v.party.trim(), items: v.lines.map((l) => ({ product_id: idOf(l.sku), quantity: l.qty })) })
        : await onCreatePo({
            supplier: v.party.trim(),
            warehouse_id: v.warehouseId,
            status: submitStatus.current,
            expected_at: v.expectedAt || null,
            note: v.note.trim() || null,
            items: v.lines.map((l) => ({ product_id: idOf(l.sku), quantity: l.qty, unit_cost: l.unitPrice })),
          });
      if (err) return void toast.error(err);
      onClose();
    },
  });

  const { values, setFieldValue } = formik;
  const party = values.party;
  const lines = values.lines;
  const setLines = (fn: (ls: OrderLine[]) => OrderLine[]) => setFieldValue("lines", fn(values.lines));
  const catalog = catalogFor(type, values.warehouseId);
  const bySku = (sku: string) => catalog.find((c) => c.sku === sku);
  const submitting = formik.isSubmitting;
  const errorList = formik.submitCount > 0 ? [...new Set(flattenErrors(formik.errors))] : [];

  function switchType(t: OrderType) {
    setType(t);
    formik.resetForm({ values: initialFor(t) }); // iki listenin ürünleri farklı → kalemleri sıfırla
  }

  function updateLine(i: number, patch: Partial<OrderLine>) {
    setLines((ls) => ls.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  }

  const total = orderTotal({ lines });
  const shortCount = isDb ? lines.filter((l) => (bySku(l.sku)?.stock ?? 0) < l.qty).length : 0;

  return (
    <Overlay onClose={onClose}>
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 sm:px-6 sm:py-4">
        <h2 className="text-base font-semibold text-slate-900">Yeni sipariş</h2>
        <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Kapat">
          <Icon name="x" className="size-5" />
        </button>
      </div>

      <form
        noValidate
        onSubmit={(e) => {
          submitStatus.current = (e.nativeEvent.submitter as HTMLButtonElement | null)?.value === "draft" ? "draft" : "ordered";
          formik.handleSubmit(e);
        }}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4 sm:px-6">
          {/* Tür */}
          <div className="grid grid-cols-2 gap-2">
            {(["sales", "purchase"] as OrderType[]).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => switchType(t)}
                className={`flex items-center gap-3 rounded-xl border p-3 text-left transition ${
                  type === t ? "border-slate-900 bg-slate-50 ring-1 ring-slate-900" : "border-slate-200 hover:bg-slate-50"
                }`}
              >
                <span className={`grid size-9 shrink-0 place-items-center rounded-lg ${type === t ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-500"}`}>
                  <Icon name={t === "sales" ? "cart" : "truck"} />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-slate-900">{t === "sales" ? "Satış siparişi" : "Tedarik siparişi"}</span>
                  <span className="hidden text-xs text-slate-500 sm:block">{t === "sales" ? "Oluşturulunca stoktan düşer" : "Teslim alınınca stoğa girer"}</span>
                </span>
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-xs font-medium text-slate-600">{isDb ? "Müşteri e-postası" : "Tedarikçi"}</span>
              <input
                type={isDb ? "email" : "text"}
                list={`parties-${type}`}
                value={party}
                onChange={(e) => setFieldValue("party", e.target.value)}
                placeholder={isDb ? "musteri@ornek.com" : "Seçin veya yazın"}
                className={inputCls}
              />
              <datalist id={`parties-${type}`}>
                {parties[type].map((p) => <option key={p} value={p} />)}
              </datalist>
              {formik.submitCount > 0 && formik.errors.party && <p className="mt-1 text-xs text-red-600">{formik.errors.party}</p>}
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-600">{isDb ? "Çıkış deposu" : "Giriş deposu"}</span>
              {/* Satışta backend her kalem için stoğu yeten depoyu kendisi seçer */}
              {isDb ? (
                <input value="Otomatik (stoğu yeten depo)" readOnly className={`${inputCls} bg-slate-50 text-slate-500`} />
              ) : (
                <select value={values.warehouseId} onChange={(e) => setFieldValue("warehouseId", Number(e.target.value))} className={inputCls}>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>{w.name}</option>
                  ))}
                </select>
              )}
            </label>
            {!isDb && (
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-600">Beklenen teslim</span>
                <input type="date" value={values.expectedAt} min={today} onChange={(e) => setFieldValue("expectedAt", e.target.value)} className={inputCls} />
              </label>
            )}
          </div>

          {/* Kalemler */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-900">Kalemler</span>
              <button
                type="button"
                disabled={catalog.length === 0}
                onClick={() => {
                  const unused = catalog.find((c) => !lines.some((l) => l.sku === c.sku)) ?? catalog[0];
                  setLines((ls) => [...ls, { sku: unused.sku, qty: 1, unitPrice: unused.price }]);
                }}
                className="inline-flex items-center gap-1 text-sm font-medium text-blue-600 hover:text-blue-700 disabled:opacity-40"
              >
                <Icon name="plus" /> Kalem ekle
              </button>
            </div>

            {catalog.length === 0 && (
              <p className="rounded-xl border border-dashed border-slate-200 px-3 py-4 text-center text-xs text-slate-500">
                Ürünler yükleniyor veya alınamadı. Backend çalışıyor mu?
              </p>
            )}

            <ul className="space-y-3">
              {lines.map((l, i) => {
                const c = bySku(l.sku);
                const now = c?.stock ?? 0;
                const after = isDb ? now - (l.qty || 0) : now + (l.qty || 0);
                const short = isDb && after < 0;
                return (
                  <li key={i} className="rounded-xl border border-slate-200 p-3">
                    <div className="grid grid-cols-6 gap-2 sm:grid-cols-12 sm:items-end">
                      <label className="col-span-6 block sm:col-span-6">
                        <span className="mb-1 block text-[11px] text-slate-500">Ürün</span>
                        <select
                          value={l.sku}
                          onChange={(e) => updateLine(i, { sku: e.target.value, unitPrice: bySku(e.target.value)?.price ?? 0 })}
                          className={inputCls}
                        >
                          {catalog.map((x) => (
                            <option key={x.sku} value={x.sku}>{x.name}</option>
                          ))}
                        </select>
                      </label>
                      <label className="col-span-2 block">
                        <span className="mb-1 block text-[11px] text-slate-500">Miktar</span>
                        <input type="number" min={1} value={l.qty || ""} onChange={(e) => updateLine(i, { qty: Number(e.target.value) })} className={`${inputCls} tabular-nums`} />
                      </label>
                      <label className="col-span-3 block">
                        <span className="mb-1 block text-[11px] text-slate-500">Birim fiyat (₺)</span>
                        {/* Satışta fiyatı backend ürün kartından alır → düzenlenemez */}
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={l.unitPrice}
                          readOnly={isDb}
                          onChange={(e) => updateLine(i, { unitPrice: Number(e.target.value) })}
                          className={`${inputCls} tabular-nums read-only:bg-slate-50 read-only:text-slate-500`}
                        />
                      </label>
                      <div className="col-span-1 flex justify-end">
                        <button
                          type="button"
                          onClick={() => setLines((ls) => ls.filter((_, idx) => idx !== i))}
                          disabled={lines.length === 1}
                          className="rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-30 disabled:hover:bg-transparent"
                          aria-label="Kalemi sil"
                        >
                          <Icon name="trash" />
                        </button>
                      </div>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className={`rounded-md px-2 py-1 tabular-nums ${short ? "bg-red-50 text-red-700" : "bg-slate-50 text-slate-600"}`}>
                        Stok: {now} → {after} {c?.unit ?? "adet"}
                        {short && " · yetersiz stok"}
                      </span>
                      <span className="font-medium text-slate-900 tabular-nums">{tl((l.qty || 0) * l.unitPrice)}</span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>

          {!isDb && (
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-600">Not (opsiyonel)</span>
              <textarea value={values.note} onChange={(e) => setFieldValue("note", e.target.value)} rows={2} className={inputCls} />
            </label>
          )}

          {shortCount > 0 && (
            <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
              <Icon name="alert" className="mt-0.5 size-4 shrink-0" />
              {shortCount} kalem için stok yetersiz. Sipariş oluşturulamaz; miktarı azaltın veya önce stok girişi yapın.
            </p>
          )}
          {errorList.length > 0 && (
            <ul className="list-inside list-disc rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
              {errorList.map((m) => <li key={m}>{m}</li>)}
            </ul>
          )}
        </div>

        <div className="flex flex-col gap-3 border-t border-slate-100 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6 sm:py-4">
          <p className="text-sm text-slate-500">
            Toplam <span className="ml-1 text-lg font-semibold text-slate-900 tabular-nums">{tl(total)}</span>
          </p>
          {isDb ? (
            <button
              type="submit"
              disabled={submitting || catalog.length === 0}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              {submitting ? "Oluşturuluyor…" : "Siparişi oluştur"}
            </button>
          ) : (
            <div className="grid grid-cols-2 gap-2 sm:flex">
              <button type="submit" value="draft" disabled={submitting || catalog.length === 0} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                Taslak kaydet
              </button>
              <button type="submit" value="confirm" disabled={submitting || catalog.length === 0} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:bg-slate-300">
                {submitting ? "Kaydediliyor…" : "Tedarikçiye ilet"}
              </button>
            </div>
          )}
        </div>
      </form>
    </Overlay>
  );
}

// ---------- Sayfa ----------

type TypeFilter = "all" | OrderType;
type StatusFilter = "all" | "open" | Status;



export default function OrdersPage() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [dbProducts, setDbProducts] = useState<DbProductLite[]>([]); // formdaki ürün listesi, fiyat ve stok
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [query, setQuery] = useState("");

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState<OrderType | null>(null);
  const [warehouses, setWarehouses] = useState<DbWarehouse[]>([]);

  const selectedBase = orders.find((o) => o.id === selectedId) ?? null;
  const selectedDbId = selectedBase?.dbId;

  // Seçili veritabanı siparişinin kalemleri (GET /orders/:id)
  const [detail, setDetail] = useState<{ dbId: number; lines: OrderLine[] } | null>(null);
  const [detailVersion, setDetailVersion] = useState(0); // artınca detay (güncel stok) yeniden çekilir
  useEffect(() => {
    if (!selectedDbId) return;
    let ignore = false; // hızlıca başka siparişe geçilirse eski cevabı yok say
    async function load() {
      try {
        const d = await api.get<DbOrderDetail>(`/orders/${selectedDbId}`);
        if (!ignore) setDetail({ dbId: selectedDbId!, lines: toLines(d) });
      } catch {
        if (!ignore) setDetail({ dbId: selectedDbId!, lines: [] });
      }
    }
    load();
    return () => {
      ignore = true;
    };
  }, [selectedDbId, detailVersion]);

  // Panelde gösterilecek sipariş: veritabanı siparişiyse kalemleri detaydan gelir
  const linesLoading = !!selectedDbId && detail?.dbId !== selectedDbId;
  const selected: Order | null =
    selectedBase && selectedDbId ? { ...selectedBase, lines: linesLoading ? [] : detail!.lines } : selectedBase;

  // Bildirim: başlık + satırlar (react-hot-toast)
  function pushToast(t: Omit<Toast, "id">) {
    const content = (
      <div className="min-w-0">
        <p className="font-medium text-slate-900">{t.title}</p>
        {t.lines.map((l) => (
          <p key={l} className="text-xs text-slate-600 tabular-nums">{l}</p>
        ))}
      </div>
    );
    if (t.tone === "ok") toast.success(content);
    else toast.error(content);
  }

  const isOpen = (o: Order) => !["delivered", "received", "cancelled"].includes(o.status);

  const byType = useMemo(() => orders.filter((o) => typeFilter === "all" || o.type === typeFilter), [orders, typeFilter]);

  const statusOptions: { key: StatusFilter; label: string }[] = useMemo(() => {
    const base: Status[] =
      typeFilter === "sales" ? ["draft", "confirmed", "shipped", "delivered", "cancelled"]
      : typeFilter === "purchase" ? ["draft", "ordered", "received", "cancelled"]
      : ["draft", "confirmed", "ordered", "shipped", "delivered", "received", "cancelled"];
    return [{ key: "all", label: "Tümü" }, { key: "open", label: "Açık" }, ...base.map((s) => ({ key: s, label: STATUS_META[s].label }))];
  }, [typeFilter]);

  const countFor = (k: StatusFilter) =>
    k === "all" ? byType.length : k === "open" ? byType.filter(isOpen).length : byType.filter((o) => o.status === k).length;

  const filtered = useMemo(() => {
    const q = query.trim().toLocaleLowerCase("tr-TR");
    return byType
      .filter((o) => (statusFilter === "all" ? true : statusFilter === "open" ? isOpen(o) : o.status === statusFilter))
      .filter((o) => !q || `${o.id} ${o.party}`.toLocaleLowerCase("tr-TR").includes(q))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [byType, statusFilter, query]);

  const summary = {
    openSales: orders.filter((o) => o.type === "sales" && isOpen(o)).length,
    toShip: orders.filter((o) => o.type === "sales" && o.status === "confirmed").length,
    incoming: orders.filter((o) => o.type === "purchase" && o.status === "ordered").length,
    openValue: orders.filter((o) => o.type === "sales" && isOpen(o)).reduce((s, o) => s + orderTotal(o), 0),
  };

  // Veritabanı siparişinin durumunu değiştir → PATCH /api/orders/:id/status
  // İptalde backend stoğu geri ekler; bildirimde stok değişimini gösteriyoruz.
  async function changeDbStatus(order: Order, status: "shipped" | "delivered" | "cancelled") {
    try {
      const row = await api.patch<DbOrder>(`/orders/${order.dbId}/status`, { status });
      const at = nowIso();
      const text =
        status === "cancelled" ? "Sipariş iptal edildi · stok geri eklendi" : STATUS_META[DB_STATUS[row.status]].label;
      setOrders((os) =>
        os.map((o) =>
          o.id === order.id ? { ...toOrder(row), log: [...o.log, { at, text, stock: status === "cancelled" }] } : o,
        ),
      );

      let lines: string[] = [];
      if (status === "cancelled") {
        const before = dbProducts;
        const prods = await api.get<DbProductLite[]>("/products");
        setDbProducts(prods);
        const orderLines = detail && detail.dbId === order.dbId ? detail.lines : [];
        lines = orderLines.map((l) => {
          const b = before.find((p) => p.sku === l.sku)?.stock_qty;
          const a = prods.find((p) => p.sku === l.sku)?.stock_qty;
          return `${l.name ?? l.sku}: ${b ?? "?"} → ${a ?? "?"}`;
        });
      }
      setDetailVersion((v) => v + 1);
      pushToast({ tone: "ok", title: `${order.id} · ${text}`, lines });
    } catch (e) {
      pushToast({ tone: "err", title: `${order.id} güncellenemedi`, lines: [e instanceof ApiError ? e.message : "Sunucuya ulaşılamadı."] });
    }
  }

  // Tedarik siparişi durumu → PATCH /api/purchase-orders/:id/status ("received" olunca stok girer)
  async function changePoStatus(order: Order, status: "ordered" | "received" | "cancelled") {
    try {
      const row = await api.patch<DbPurchaseOrder>(`/purchase-orders/${order.poId}/status`, { status });
      const updated = toPurchaseOrder(row);
      setOrders((os) => os.map((o) => (o.id === order.id ? updated : o)));
      const lines =
        status === "received"
          ? updated.lines.map((l) => `${l.name ?? l.sku}: ${(l.currentStock ?? 0) - l.qty} → ${l.currentStock} (${updated.warehouse})`)
          : [];
      if (status === "received") setDbProducts(await api.get<DbProductLite[]>("/products"));
      pushToast({ tone: "ok", title: `${order.id} · ${STATUS_META[updated.status].label}`, lines });
    } catch (e) {
      pushToast({ tone: "err", title: `${order.id} güncellenemedi`, lines: [e instanceof ApiError ? e.message : "Sunucuya ulaşılamadı."] });
    }
  }

  function advance(order: Order) {
    const step = nextStep(order);
    if (!step) return;
    if (order.type === "purchase") {
      if (step.to === "ordered" || step.to === "received") changePoStatus(order, step.to);
      return;
    }
    if (step.to === "shipped" || step.to === "delivered") changeDbStatus(order, step.to);
  }

  // Yeni tedarik siparişi → POST /api/purchase-orders
  async function createPurchaseOrder(input: NewPurchaseInput): Promise<string | null> {
    try {
      const row = await api.post<DbPurchaseOrder>("/purchase-orders", input);
      const o = toPurchaseOrder(row);
      setOrders((os) => [o, ...os]);
      setSelectedId(o.id);
      pushToast({ tone: "ok", title: `${o.id} oluşturuldu`, lines: [STATUS_META[o.status].label] });
      return null;
    } catch (e) {
      return e instanceof ApiError ? e.message : "Sunucuya ulaşılamadı.";
    }
  }

  // Yeni satış siparişi → POST /api/orders
  async function createDbOrder(input: NewOrderInput): Promise<string | null> {
    try {
      const row = await api.post<DbOrder>("/orders", input);
      const o = toOrder(row);
      setOrders((os) => [o, ...os]);
      setSelectedId(o.id); // detay paneli açılır, kalemleri GET /orders/:id ile gelir

      // Güncel stokları tekrar çek ve bildirimde önce → sonra göster
      const before = dbProducts;
      const prods = await api.get<DbProductLite[]>("/products");
      setDbProducts(prods);
      const changes = input.items.map((it) => {
        const b = before.find((p) => p.id === it.product_id);
        const a = prods.find((p) => p.id === it.product_id);
        return `${a?.name ?? it.product_id}: ${b?.stock_qty ?? "?"} → ${a?.stock_qty ?? "?"}`;
      });
      pushToast({ tone: "ok", title: `${o.id} oluşturuldu · stok düşüldü`, lines: changes });
      return null;
    } catch (e) {
      return e instanceof ApiError ? e.message : "Sunucuya ulaşılamadı.";
    }
  }

  function cancel(order: Order) {
    if (order.type === "purchase") changePoStatus(order, "cancelled");
    else changeDbStatus(order, "cancelled");
  }

  // Sayfa açılınca siparişleri API'den çek (bağımlılık [] → yalnızca bir kez)
  useEffect(() => {
    let ignore = false;
    async function load() {
      try {
        // İki isteği aynı anda at, ikisinin de bitmesini bekle
        const [rows, pos, prods, whs] = await Promise.all([
          api.get<DbOrder[]>("/orders"),
          api.get<DbPurchaseOrder[]>("/purchase-orders"),
          api.get<DbProductLite[]>("/products"),
          api.get<DbWarehouse[]>("/warehouses"),
        ]);
        if (!ignore) {
          setWarehouses(whs);
          setOrders([...rows.map(toOrder), ...pos.map(toPurchaseOrder)]);
          setDbProducts(prods);
        }
      } catch (e) {
        if (!ignore) setLoadError(e instanceof ApiError ? e.message : "Siparişler alınamadı. Backend çalışıyor mu?");
      } finally {
        if (!ignore) setLoading(false);
      }
    }
    load(); // ← tanımladığın fonksiyonu çağırmayı unutma
    return () => {
      ignore = true;
    };
  }, []);

  return (
    <main className="min-h-dvh bg-slate-50">
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
        {/* Başlık */}
        <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Operasyon</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">Siparişler</h1>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:flex">
            <button
              type="button"
              onClick={() => setCreating("purchase")}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50 sm:px-4"
            >
              <Icon name="truck" /> Tedarik siparişi
            </button>
            <button
              type="button"
              onClick={() => setCreating("sales")}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white shadow-sm hover:bg-slate-800 sm:px-4"
            >
              <Icon name="plus" /> Satış siparişi
            </button>
          </div>
        </header>

        {/* Özet */}
        <section className="mt-6 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          {[
            { k: "Açık satış siparişi", v: String(summary.openSales) },
            { k: "Sevk bekleyen", v: String(summary.toShip), accent: "text-violet-600" },
            { k: "Yoldaki tedarik", v: String(summary.incoming), accent: "text-blue-600" },
            { k: "Açık sipariş tutarı", v: tl(summary.openValue) },
          ].map((s) => (
            <div key={s.k} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-xs text-slate-500">{s.k}</p>
              <p className={`mt-1 truncate text-lg font-semibold tabular-nums sm:text-2xl ${s.accent ?? "text-slate-900"}`}>{s.v}</p>
            </div>
          ))}
        </section>

        {/* Liste */}
        <section className="mt-6 rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="space-y-3 border-b border-slate-100 p-4 sm:p-5">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div className="inline-flex self-start rounded-lg bg-slate-100 p-1 text-sm font-medium">
                {([["all", "Tümü"], ["sales", "Satış"], ["purchase", "Tedarik"]] as [TypeFilter, string][]).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => {
                      setTypeFilter(k);
                      setStatusFilter("all");
                    }}
                    className={`rounded-md px-3 py-1.5 transition ${typeFilter === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800"}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="relative md:w-72">
                <Icon name="search" className="pointer-events-none absolute size-4 top-1/2 left-3 -translate-y-1/2 text-slate-400" />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Sipariş no veya müşteri/tedarikçi…" className={`${inputCls} pl-9`} />
              </div>
            </div>

            {/* Durum filtreleri: mobilde yatay kaydırma */}
            <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
              <div className="flex w-max gap-2 sm:w-auto sm:flex-wrap">
                {statusOptions.map((s) => {
                  const active = statusFilter === s.key;
                  return (
                    <button
                      key={s.key}
                      type="button"
                      onClick={() => setStatusFilter(s.key)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium whitespace-nowrap transition ${
                        active ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                      }`}
                    >
                      {s.key !== "all" && s.key !== "open" && <span className={`size-1.5 rounded-full ${STATUS_META[s.key].dot}`} />}
                      {s.label}
                      <span className={`tabular-nums ${active ? "text-slate-300" : "text-slate-400"}`}>{countFor(s.key)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {loading || loadError || filtered.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-16 text-center text-slate-500">
              <Icon name="box" className={`size-8 ${loadError ? "text-red-300" : "text-slate-300"} ${loading ? "animate-pulse" : ""}`} />
              <p className={`text-sm ${loadError ? "text-red-600" : ""}`}>
                {loading ? "Siparişler yükleniyor…" : loadError ?? "Bu filtrelere uyan sipariş yok."}
              </p>
            </div>
          ) : (
            <>
              {/* Mobil: kartlar */}
              <ul className="divide-y divide-slate-100 md:hidden">
                {filtered.map((o) => (
                  <li key={o.id}>
                    <button type="button" onClick={() => setSelectedId(o.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left active:bg-slate-50">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-sm font-semibold text-slate-900">{o.id}</span>
                          <StatusBadge status={o.status} />
                        </div>
                        <p className="mt-0.5 truncate text-sm text-slate-600">{o.party}</p>
                        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                          <TypeBadge type={o.type} />
                          <span>· {o.lines.length} kalem</span>
                          <span>· {fmtDate(o.createdAt)}</span>
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="text-sm font-semibold text-slate-900 tabular-nums">{tl(orderTotal(o))}</p>
                        {stockApplied(o) && <p className="mt-0.5 text-[11px] text-emerald-600">stoğa işlendi</p>}
                      </div>
                      <Icon name="chevron" className="size-4 shrink-0 text-slate-300" />
                    </button>
                  </li>
                ))}
              </ul>

              {/* Tablet/Masaüstü: tablo */}
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-left text-xs font-medium text-slate-500">
                    <tr>
                      <th className="px-5 py-3">Sipariş</th>
                      <th className="px-3 py-3">Tür</th>
                      <th className="px-3 py-3">Müşteri / Tedarikçi</th>
                      <th className="hidden px-3 py-3 lg:table-cell">Depo</th>
                      <th className="hidden px-3 py-3 lg:table-cell">Tarih</th>
                      <th className="px-3 py-3 text-right">Tutar</th>
                      <th className="px-3 py-3">Durum</th>
                      <th className="hidden px-5 py-3 xl:table-cell">Stok</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filtered.map((o) => (
                      <tr key={o.id} onClick={() => setSelectedId(o.id)} className="cursor-pointer hover:bg-slate-50">
                        <td className="px-5 py-3">
                          <span className="font-mono font-semibold text-slate-900">{o.id}</span>
                          <p className="text-xs text-slate-500">{o.lines.length} kalem</p>
                        </td>
                        <td className="px-3 py-3"><TypeBadge type={o.type} /></td>
                        <td className="max-w-56 truncate px-3 py-3 text-slate-700">{o.party}</td>
                        <td className="hidden px-3 py-3 text-slate-600 lg:table-cell">{o.warehouse}</td>
                        <td className="hidden px-3 py-3 whitespace-nowrap text-slate-600 lg:table-cell">{fmtDate(o.createdAt)}</td>
                        <td className="px-3 py-3 text-right font-semibold text-slate-900 tabular-nums">{tl(orderTotal(o))}</td>
                        <td className="px-3 py-3"><StatusBadge status={o.status} /></td>
                        <td className="hidden px-5 py-3 text-xs xl:table-cell">
                          {o.status === "cancelled" ? (
                            <span className="text-slate-400">—</span>
                          ) : stockApplied(o) ? (
                            <span className="text-emerald-600">✓ {o.type === "sales" ? "Düşüldü" : "Girildi"}</span>
                          ) : (
                            <span className="text-slate-500">{o.type === "sales" ? "Sevkte düşecek" : "Teslimde girecek"}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      </div>

      {selected && !creating && (
        <OrderDrawer order={selected} linesLoading={linesLoading} onClose={() => setSelectedId(null)} onAdvance={advance} onCancel={cancel} />
      )}

      {creating && (
        <CreateOrderModal
          initialType={creating}
          dbProducts={dbProducts}
          warehouses={warehouses}
          parties={{
            sales: uniq(orders.filter((o) => o.type === "sales").map((o) => o.party)),
            purchase: uniq(orders.filter((o) => o.type === "purchase").map((o) => o.party)),
          }}
          onCreateDb={createDbOrder}
          onCreatePo={createPurchaseOrder}
          onClose={() => setCreating(null)}
        />
      )}

    </main>
  );
}
