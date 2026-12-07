"use client";

// Destek & Triyaj (/support)
// Müşteri mesajı / iade talebi girilir, siparişle eşleştirilir, LLM'den gelen
// yapılandırılmış JSON sonucu insan tarafından onaylanır veya düzenlenir.
// Talepler, sipariş eşleştirme ve triyaj tamamen API'den: POST /tickets → POST /tickets/:id/triage (LLM)
// → PATCH /tickets/:id/review. Mesaj formu Formik + Yup, bildirimler react-hot-toast.

import { useEffect, useState, type ReactNode } from "react";
import { useFormik } from "formik";
import * as Yup from "yup";
import toast from "react-hot-toast";
import { api, ApiError } from "@/lib/api";
import AuditPanel from "./AuditPanel";

// ---------- Tipler ----------

type Channel = "email" | "whatsapp" | "phone" | "web" | "webhook";
type Category = "return" | "damaged" | "shipping" | "billing" | "question" | "complaint";
type Priority = "low" | "medium" | "high" | "urgent";
type Sentiment = "positive" | "neutral" | "negative";
type Action = "refund" | "exchange" | "resend" | "track_shipment" | "invoice" | "answer" | "escalate";
type TicketStatus = "pending" | "approved" | "rejected";
type OrderStatus = "confirmed" | "shipped" | "delivered" | "cancelled";

type OrderLine = { sku: string; name: string; qty: number; unitPrice: number };
type Order = { id: string; dbId?: number; customer: string; email: string; status: OrderStatus; date: string; deliveredAt?: string; lines: OrderLine[] };

type TriageItem = { sku: string; name: string; qty: number; reason: string };

type TriageResult = {
  category: Category;
  priority: Priority;
  sentiment: Sentiment;
  language: string;
  order_id: string | null;
  items: TriageItem[];
  refund_eligible: boolean;
  suggested_action: Action;
  summary: string;
  reply_draft: string;
  tags: string[];
  clarifying_question: string | null; // eksik bilgi varsa müşteriye sorulacak tek soru
  confidence: number; // 0..1
};

type MessageInput = { channel: Channel; customer: string; contact: string; orderHint: string; message: string };

type Ticket = {
  id: string;
  dbId?: number; // tickets.id
  subject?: string;
  createdAt: string;
  input: MessageInput;
  orderId: string | null;
  result: TriageResult | null; // null → henüz triyaj yapılmadı
  status: TicketStatus;
  edited: boolean;
  note?: string;
};

// ---------- Sabitler ----------

const RETURN_WINDOW_DAYS = 14;

const CHANNELS: Record<Channel, string> = { email: "E-posta", whatsapp: "WhatsApp", phone: "Telefon", web: "Web formu", webhook: "Webhook (n8n)" };

const CATEGORY: Record<Category, { label: string; cls: string }> = {
  return: { label: "İade talebi", cls: "bg-violet-100 text-violet-700 ring-violet-200" },
  damaged: { label: "Hasarlı ürün", cls: "bg-red-100 text-red-700 ring-red-200" },
  shipping: { label: "Kargo / teslimat", cls: "bg-blue-100 text-blue-700 ring-blue-200" },
  billing: { label: "Fatura / ödeme", cls: "bg-amber-100 text-amber-700 ring-amber-200" },
  question: { label: "Genel soru", cls: "bg-slate-100 text-slate-700 ring-slate-200" },
  complaint: { label: "Şikayet", cls: "bg-orange-100 text-orange-700 ring-orange-200" },
};

const PRIORITY: Record<Priority, { label: string; cls: string }> = {
  low: { label: "Düşük", cls: "bg-slate-100 text-slate-600" },
  medium: { label: "Orta", cls: "bg-blue-50 text-blue-700" },
  high: { label: "Yüksek", cls: "bg-orange-50 text-orange-700" },
  urgent: { label: "Acil", cls: "bg-red-50 text-red-700" },
};

const SENTIMENT: Record<Sentiment, string> = { positive: "Olumlu", neutral: "Nötr", negative: "Olumsuz" };

const ACTION: Record<Action, string> = {
  refund: "Para iadesi + stoğa iade girişi",
  exchange: "Değişim (yeni ürün gönder)",
  resend: "Ürünü yeniden gönder",
  track_shipment: "Kargo takibi ve bilgilendirme",
  invoice: "Fatura düzelt / yeniden gönder",
  answer: "Yanıtla ve kapat",
  escalate: "Yöneticiye aktar",
};

const TICKET_STATUS: Record<TicketStatus, { label: string; cls: string }> = {
  pending: { label: "Onay bekliyor", cls: "bg-amber-100 text-amber-700 ring-amber-200" },
  approved: { label: "Onaylandı", cls: "bg-emerald-100 text-emerald-700 ring-emerald-200" },
  rejected: { label: "Reddedildi", cls: "bg-slate-100 text-slate-600 ring-slate-200" },
};

const ORDER_STATUS: Record<OrderStatus, string> = { confirmed: "Onaylandı", shipped: "Sevk edildi", delivered: "Teslim edildi", cancelled: "İptal" };

// ---------- API tipleri ----------

// GET /api/tickets/match-orders
type DbMatch = {
  id: number;
  order_code: string;
  customer_email: string;
  status: "pending" | "confirmed" | "shipped" | "delivered" | "cancelled" | "returned";
  total_amount: string;
  created_at: string;
  score: number;
};

// GET /api/orders/:id (yalnızca kalemler kullanılıyor)
type DbOrderDetail = { items: { sku: string; name: string; quantity: number; unit_price: string }[] };

// GET /api/tickets ve POST /api/tickets
type DbTicket = {
  id: number;
  order_id: number | null;
  customer_email: string;
  subject: string;
  body: string;
  status: "open" | "in_review" | "resolved" | "closed";
  created_at: string;
  channel?: Channel;
  order_code?: string | null;
  triage?: TriageResult | null; // operatörün düzenlediği hali ya da son geçerli LLM yanıtı
  edited?: boolean;
  operator_note?: string | null;
};

// POST /api/tickets/:id/triage
type DbTriageResponse = {
  ticket_id: number;
  result: TriageResult;
  run: { validation_status: "valid" | "retried_valid"; retry_count: number; latency_ms: number; prompt_tokens: number; completion_tokens: number };
};

const DB_ORDER_STATUS: Record<DbMatch["status"], OrderStatus> = {
  pending: "confirmed",
  confirmed: "confirmed",
  shipped: "shipped",
  delivered: "delivered",
  cancelled: "cancelled",
  returned: "cancelled",
};

const DB_TICKET_STATUS: Record<DbTicket["status"], TicketStatus> = {
  open: "pending",
  in_review: "pending",
  resolved: "approved",
  closed: "rejected",
};

// Puan backend'de hesaplanıyor: 70 = mesajda sipariş kodu, 20 = e-posta eşleşmesi
const toMatch = (m: DbMatch): Match => ({
  order: {
    id: m.order_code,
    dbId: m.id,
    customer: m.customer_email,
    email: m.customer_email,
    status: DB_ORDER_STATUS[m.status],
    date: m.created_at,
    lines: [], // seçilince GET /orders/:id ile gelir
  },
  score: m.score,
  reasons: [...(m.score >= 70 ? ["Sipariş no eşleşti"] : []), ...(m.score % 70 >= 20 ? ["E-posta eşleşti"] : [])],
});

const toTicket = (t: DbTicket): Ticket => ({
  id: `TRJ-${t.id}`,
  dbId: t.id,
  subject: t.subject,
  createdAt: t.created_at,
  input: { channel: t.channel ?? "web", customer: "", contact: t.customer_email, orderHint: t.order_code ?? "", message: t.body },
  orderId: t.order_code ?? null,
  result: t.triage ?? null,
  status: DB_TICKET_STATUS[t.status],
  edited: t.edited ?? false,
  note: t.operator_note ?? undefined,
});

// ---------- Yardımcılar ----------

const tl = (n: number) => new Intl.NumberFormat("tr-TR", { style: "currency", currency: "TRY", maximumFractionDigits: 0 }).format(n);
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("tr-TR", { day: "2-digit", month: "short", year: "numeric" });
const fmtDateTime = (iso: string) => new Date(iso).toLocaleString("tr-TR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const daysBetween = (a: string, b: string) => Math.round((new Date(b).getTime() - new Date(a).getTime()) / 86400000);

const inputCls =
  "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 shadow-sm placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 focus:outline-none";

// ---------- Sipariş eşleştirme ----------

type Match = { order: Order; score: number; reasons: string[] };

// JSON düzenleyiciden gelen veriyi doğrula
function validateResult(v: unknown): { ok: true; value: TriageResult } | { ok: false; error: string } {
  if (!v || typeof v !== "object") return { ok: false, error: "Kök değer bir nesne olmalı." };
  const o = v as Record<string, unknown>;
  const oneOf = (k: string, keys: object) => typeof o[k] === "string" && (o[k] as string) in keys;
  if (!oneOf("category", CATEGORY)) return { ok: false, error: `category: ${Object.keys(CATEGORY).join(" | ")} olmalı.` };
  if (!oneOf("priority", PRIORITY)) return { ok: false, error: `priority: ${Object.keys(PRIORITY).join(" | ")} olmalı.` };
  if (!oneOf("sentiment", SENTIMENT)) return { ok: false, error: `sentiment: ${Object.keys(SENTIMENT).join(" | ")} olmalı.` };
  if (!oneOf("suggested_action", ACTION)) return { ok: false, error: `suggested_action: ${Object.keys(ACTION).join(" | ")} olmalı.` };
  if (!(o.order_id === null || typeof o.order_id === "string")) return { ok: false, error: "order_id: string veya null olmalı." };
  if (typeof o.refund_eligible !== "boolean") return { ok: false, error: "refund_eligible: boolean olmalı." };
  if (typeof o.summary !== "string" || typeof o.reply_draft !== "string") return { ok: false, error: "summary ve reply_draft string olmalı." };
  if (typeof o.confidence !== "number" || o.confidence < 0 || o.confidence > 1) return { ok: false, error: "confidence: 0 ile 1 arasında sayı olmalı." };
  if (!Array.isArray(o.tags) || !o.tags.every((x) => typeof x === "string")) return { ok: false, error: "tags: string dizisi olmalı." };
  if (!Array.isArray(o.items)) return { ok: false, error: "items: dizi olmalı." };
  for (const [i, it] of (o.items as unknown[]).entries()) {
    const x = it as Record<string, unknown>;
    if (!x || typeof x.sku !== "string" || typeof x.name !== "string" || typeof x.qty !== "number" || typeof x.reason !== "string")
      return { ok: false, error: `items[${i}]: { sku, name, qty:number, reason } olmalı.` };
  }
  const value = o as TriageResult;
  if (!(o.clarifying_question == null || typeof o.clarifying_question === "string"))
    return { ok: false, error: "clarifying_question: string veya null olmalı." };
  return {
    ok: true,
    value: { ...value, language: typeof value.language === "string" ? value.language : "tr", clarifying_question: value.clarifying_question ?? null },
  };
}

// ---------- İkonlar ----------

type IconName = "sparkle" | "link" | "check" | "x" | "code" | "form" | "refresh" | "inbox" | "alert" | "trash" | "plus" | "copy";

function Icon({ name, className = "size-4" }: { name: IconName; className?: string }) {
  const paths: Record<IconName, ReactNode> = {
    sparkle: <path d="M12 3v4M12 17v4M3 12h4M17 12h4M6.3 6.3l2.5 2.5M15.2 15.2l2.5 2.5M6.3 17.7l2.5-2.5M15.2 8.8l2.5-2.5" />,
    link: <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
    check: <path d="m5 12 5 5 9-10" />,
    x: <path d="M6 6l12 12M18 6 6 18" />,
    code: <path d="m8 7-5 5 5 5M16 7l5 5-5 5" />,
    form: <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 8h8M8 12h8M8 16h5" /></>,
    refresh: <path d="M21 12a9 9 0 0 1-15.5 6.2L3 16m0 5v-5h5M3 12a9 9 0 0 1 15.5-6.2L21 8m0-5v5h-5" />,
    inbox: <><path d="M3 13h5l1.5 3h5L16 13h5" /><path d="M5 5h14l2 8v6H3v-6l2-8Z" /></>,
    alert: <path d="M12 9v4m0 4h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />,
    trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />,
    plus: <path d="M12 5v14M5 12h14" />,
    copy: <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h8" /></>,
  };
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {paths[name]}
    </svg>
  );
}

// ---------- Küçük bileşenler ----------

function Card({ title, subtitle, right, children, className = "" }: { title: string; subtitle?: string; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-2xl border border-slate-200 bg-white shadow-sm ${className}`}>
      <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-4 py-3 sm:px-5 sm:py-4">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-slate-900">{title}</h2>
          {subtitle && <p className="text-sm text-slate-500">{subtitle}</p>}
        </div>
        {right}
      </div>
      {children}
    </section>
  );
}

function Field({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1 block text-xs font-medium text-slate-600">{label}</span>
      {children}
    </label>
  );
}

function Badge({ cls, children }: { cls: string; children: ReactNode }) {
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-transparent ${cls}`}>{children}</span>;
}

function ResultSkeleton() {
  return (
    <div className="animate-pulse space-y-4 p-4 sm:p-5">
      <div className="flex gap-2">
        <div className="h-6 w-24 rounded-full bg-slate-200" />
        <div className="h-6 w-16 rounded-full bg-slate-200" />
        <div className="h-6 w-20 rounded-full bg-slate-200" />
      </div>
      <div className="h-4 w-3/4 rounded bg-slate-200" />
      <div className="h-4 w-1/2 rounded bg-slate-200" />
      <div className="h-28 rounded-xl bg-slate-100" />
      <p className="text-center text-xs text-slate-500">LLM mesajı analiz ediyor…</p>
    </div>
  );
}

// ---------- Sayfa ----------

const emptyInput: MessageInput = { channel: "email", customer: "", contact: "", orderHint: "", message: "" };

export default function SupportPage() {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [queueError, setQueueError] = useState<string | null>(null);
  // Mesaj formu: Formik + Yup. Kanal telefon/WhatsApp ise telefon, diğerlerinde e-posta beklenir.
  const formik = useFormik<MessageInput>({
    initialValues: emptyInput,
    validationSchema: Yup.object({
      channel: Yup.string().oneOf(Object.keys(CHANNELS)).required(),
      customer: Yup.string().trim().max(120, "En fazla 120 karakter"),
      contact: Yup.string()
        .trim()
        .required("E-posta / telefon gerekli")
        .when("channel", ([ch], sch) =>
          ch === "phone" || ch === "whatsapp"
            ? sch.matches(/^(\+?[\d\s()-]{10,20}|[^\s@]+@[^\s@]+\.[^\s@]+)$/, "Geçerli bir telefon veya e-posta girin")
            : sch.email("Geçerli bir e-posta girin"),
        ),
      orderHint: Yup.string().trim().matches(/^(SIP-[\w-]+)?$/, "Biçim: SIP-…"),
      message: Yup.string().trim().min(10, "Mesaj en az 10 karakter olmalı").max(4000, "Mesaj en fazla 4000 karakter").required("Mesaj gerekli"),
    }),
    onSubmit: () => analyze(),
  });
  const input = formik.values;
  const setInput = (v: MessageInput) => formik.resetForm({ values: v });
  const fieldError = (k: keyof MessageInput) =>
    formik.touched[k] && formik.errors[k] ? <span className="mt-1 block text-xs text-red-600">{formik.errors[k]}</span> : null;
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [orderTouched, setOrderTouched] = useState(false);

  const [loading, setLoading] = useState(false);
  const [original, setOriginal] = useState<TriageResult | null>(null);
  const [result, setResult] = useState<TriageResult | null>(null);
  const [view, setView] = useState<"form" | "json">("form");
  const [jsonDraft, setJsonDraft] = useState("");
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [activeTicketId, setActiveTicketId] = useState<string | null>(null);

  const [queueFilter, setQueueFilter] = useState<TicketStatus | "all">("all");

  // Triyaj kuyruğu: sayfa açılınca GET /api/tickets
  useEffect(() => {
    let ignore = false;
    async function load() {
      try {
        const rows = await api.get<DbTicket[]>("/tickets");
        if (!ignore) setTickets(rows.map(toTicket));
      } catch (e) {
        if (!ignore) setQueueError(e instanceof ApiError ? e.message : "Talepler alınamadı. Backend çalışıyor mu?");
      }
    }
    load();
    return () => {
      ignore = true;
    };
  }, []);

  // Sipariş eşleştirme: kullanıcı yazmayı bıraktıktan 400 ms sonra API'ye sor (debounce).
  // Her tuşta effect yeniden çalışır; cleanup önceki zamanlayıcıyı iptal eder, böylece sadece son yazılan gider.
  const [matches, setMatches] = useState<Match[]>([]);
  const matchText = `${input.orderHint} ${input.message}`.trim();
  const matchEmail = input.contact.trim();
  useEffect(() => {
    let ignore = false;
    const timer = setTimeout(async () => {
      try {
        const rows =
          matchText || matchEmail
            ? await api.get<DbMatch[]>(`/tickets/match-orders?${new URLSearchParams({ text: matchText, email: matchEmail })}`)
            : [];
        if (!ignore) setMatches(rows.map(toMatch));
      } catch {
        if (!ignore) setMatches([]);
      }
    }, 400);
    return () => {
      ignore = true;
      clearTimeout(timer);
    };
  }, [matchText, matchEmail]);

  // Kullanıcı elle seçmediyse en iyi eşleşme otomatik seçilir
  const effectiveOrderId = orderTouched ? selectedOrderId : (matches[0]?.order.id ?? null);
  const matchedOrder = matches.find((m) => m.order.id === effectiveOrderId)?.order ?? null;
  const selectedDbId = matchedOrder?.dbId;

  // Seçili siparişin kalemleri: GET /api/orders/:id
  const [detail, setDetail] = useState<{ dbId: number; lines: OrderLine[] } | null>(null);
  useEffect(() => {
    if (!selectedDbId) return;
    let ignore = false;
    async function load() {
      try {
        const d = await api.get<DbOrderDetail>(`/orders/${selectedDbId}`);
        const lines = d.items.map((it) => ({ sku: it.sku, name: it.name, qty: it.quantity, unitPrice: Number(it.unit_price) }));
        if (!ignore) setDetail({ dbId: selectedDbId!, lines });
      } catch {
        if (!ignore) setDetail({ dbId: selectedDbId!, lines: [] });
      }
    }
    load();
    return () => {
      ignore = true;
    };
  }, [selectedDbId]);

  const order: Order | null = matchedOrder
    ? { ...matchedOrder, lines: detail && detail.dbId === matchedOrder.dbId ? detail.lines : [] }
    : null;

  const edited = !!result && !!original && JSON.stringify(result) !== JSON.stringify(original);

  function update<K extends keyof MessageInput>(k: K, v: MessageInput[K]) {
    formik.setFieldValue(k, v);
  }

  function resetWorkspace() {
    setInput(emptyInput);
    setSelectedOrderId(null);
    setOrderTouched(false);
    setResult(null);
    setOriginal(null);
    setNote("");
    setActiveTicketId(null);
    setJsonError(null);
        setView("form");
  }

  async function analyze() {

    // 1) Talep henüz kaydedilmediyse önce veritabanına kaydet: POST /api/tickets
    let ticketId = activeTicketId;
    let dbId = tickets.find((t) => t.id === activeTicketId)?.dbId;
    if (!dbId) {
      try {
        const row = await api.post<DbTicket>("/tickets", {
          customer_email: input.contact.trim(),
          body: input.message,
          order_id: order?.dbId ?? null,
          channel: input.channel,
        });
        const t: Ticket = { ...toTicket({ ...row, order_code: order?.id ?? null }), input };
        setTickets((ts) => [t, ...ts]);
        setActiveTicketId(t.id);
        ticketId = t.id;
        dbId = row.id;
      } catch (err) {
        return void toast.error(err instanceof ApiError ? err.message : "Talep kaydedilemedi. Backend çalışıyor mu?");
      }
    }

    // 2) Triyaj backend'de: Claude → doğrulama (gerekirse tekrar) → prompt_runs + ticket_classifications
    setLoading(true);
    setResult(null);
    setJsonError(null);
    try {
      const { result: r, run } = await api.post<DbTriageResponse>(`/tickets/${dbId}/triage`);
      setOriginal(r);
      setResult(r);
      setJsonDraft(JSON.stringify(r, null, 2));
      setTickets((ts) => ts.map((t) => (t.id === ticketId ? { ...t, result: r, orderId: r.order_id ?? t.orderId, edited: false } : t)));
      toast.success(
        `${ticketId} analiz edildi · ${(run.latency_ms / 1000).toFixed(1)} sn` +
          (run.retry_count ? ` · ${run.retry_count} tekrar deneme` : ""),
      );
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Analiz başarısız. Backend çalışıyor mu?");
    } finally {
      setLoading(false);
    }
  }

  function patch(p: Partial<TriageResult>) {
    setResult((r) => {
      if (!r) return r;
      const next = { ...r, ...p };
      setJsonDraft(JSON.stringify(next, null, 2));
      return next;
    });
  }

  function patchItem(i: number, p: Partial<TriageItem>) {
    if (!result) return;
    patch({ items: result.items.map((it, idx) => (idx === i ? { ...it, ...p } : it)) });
  }

  function applyJson() {
    try {
      const v = validateResult(JSON.parse(jsonDraft));
      if (!v.ok) return setJsonError(v.error);
      setResult(v.value);
      setJsonError(null);
      setView("form");
    } catch (err) {
      setJsonError(`Geçersiz JSON: ${(err as Error).message}`);
    }
  }

  async function decide(status: Exclude<TicketStatus, "pending"> | "pending") {
    if (!result) return;
    const id = activeTicketId ?? `TRJ-yerel-${crypto.randomUUID().slice(0, 4)}`;
    const existing = tickets.find((t) => t.id === id);

    // Onay/ret veritabanına yazılır: PATCH /api/tickets/:id/review ("Beklet" zaten in_review durumunda)
    if (existing?.dbId && status !== "pending") {
      try {
        await api.patch(`/tickets/${existing.dbId}/review`, {
          decision: status,
          result: edited ? result : null, // düzenlendiyse yeni hali kaydedilir
          note: note.trim() || null,
        });
      } catch (err) {
        return void toast.error(err instanceof ApiError ? err.message : "Karar kaydedilemedi.");
      }
    }
    const ticket: Ticket = {
      ...existing,
      id,
      createdAt: tickets.find((t) => t.id === id)?.createdAt ?? new Date().toISOString().slice(0, 19),
      input,
      orderId: result.order_id,
      result,
      status,
      edited: edited || !!tickets.find((t) => t.id === id)?.edited,
      note: note.trim() || undefined,
    };
    setTickets((ts) => [ticket, ...ts.filter((t) => t.id !== id)]);
    toast.success(
      status === "approved"
        ? `${id} onaylandı · ${ACTION[result.suggested_action]}${result.suggested_action === "refund" && result.items.length ? " (iade stok girişi oluşturulacak)" : ""}`
        : status === "rejected"
          ? `${id} reddedildi`
          : `${id} onay kuyruğuna eklendi`,
    );
    resetWorkspace();
  }

  function openTicket(t: Ticket) {
    setInput(t.input);
    setSelectedOrderId(t.orderId);
    setOrderTouched(true);
    setOriginal(t.result);
    setResult(t.result);
    setJsonDraft(t.result ? JSON.stringify(t.result, null, 2) : "");
        setNote(t.note ?? "");
    setActiveTicketId(t.id);
    setView("form");
    setJsonError(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const queue = tickets.filter((t) => queueFilter === "all" || t.status === queueFilter);
  const counts = {
    pending: tickets.filter((t) => t.status === "pending").length,
    approved: tickets.filter((t) => t.status === "approved").length,
    rejected: tickets.filter((t) => t.status === "rejected").length,
  };
  const activeTicket = tickets.find((t) => t.id === activeTicketId);
  const readOnly = !!activeTicket && activeTicket.status !== "pending";

  const warnings: string[] = [];
  if (result) {
    if (!result.order_id) warnings.push("Mesaj bir siparişle eşleşmedi. Onaylamadan önce siparişi elle seçin.");
    if (result.confidence < 0.7) warnings.push(`Model güveni düşük (%${Math.round(result.confidence * 100)}). Sonucu dikkatle kontrol edin.`);
    if ((result.suggested_action === "refund" || result.suggested_action === "exchange") && !result.refund_eligible)
      warnings.push(`İade/değişim önerildi ancak sipariş ${RETURN_WINDOW_DAYS} günlük iade süresine uygun değil.`);
    if (order && result.items.some((it) => (order.lines.find((l) => l.sku === it.sku)?.qty ?? 0) < it.qty))
      warnings.push("Bazı kalemlerde talep edilen miktar sipariş miktarını aşıyor.");
    if (order && result.order_id && result.order_id !== order.id) warnings.push(`JSON'daki order_id (${result.order_id}) seçili siparişle (${order.id}) uyuşmuyor.`);
  }

  return (
    <main className="min-h-dvh bg-slate-50">
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
        <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Müşteri hizmetleri</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">Destek &amp; Triyaj</h1>
            <p className="mt-1 text-sm text-slate-500">Mesajı girin, siparişle eşleştirin, LLM önerisini kontrol edip onaylayın.</p>
          </div>
          <div className="grid grid-cols-3 gap-2 text-center sm:flex">
            {(["pending", "approved", "rejected"] as TicketStatus[]).map((s) => (
              <div key={s} className="rounded-xl border border-slate-200 bg-white px-3 py-2 shadow-sm sm:min-w-28">
                <p className="text-lg font-semibold text-slate-900 tabular-nums">{counts[s]}</p>
                <p className="text-[11px] text-slate-500">{TICKET_STATUS[s].label}</p>
              </div>
            ))}
          </div>
        </header>

        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* SOL: Girdi + eşleştirme */}
          <div className="min-w-0 space-y-6">
            <Card
              title={activeTicket ? `Talep ${activeTicket.id}` : "Yeni talep"}
              subtitle={activeTicket ? `${fmtDateTime(activeTicket.createdAt)} · ${TICKET_STATUS[activeTicket.status].label}` : "Müşteri mesajı veya iade talebi"}
              right={
                (activeTicket || input.message) && (
                  <button type="button" onClick={resetWorkspace} className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-sm font-medium text-slate-600 hover:bg-slate-100">
                    <Icon name="plus" /> Yeni
                  </button>
                )
              }
            >
              <form noValidate onSubmit={formik.handleSubmit} className="space-y-4 p-4 sm:p-5">
                <fieldset disabled={readOnly} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field label="Kanal">
                    <select value={input.channel} onChange={(e) => update("channel", e.target.value as Channel)} className={inputCls}>
                      {Object.entries(CHANNELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  </Field>
                  <Field label="Müşteri adı">
                    <input name="customer" value={input.customer} onBlur={formik.handleBlur} onChange={(e) => update("customer", e.target.value)} placeholder="Ad soyad / firma" className={inputCls} />
                    {fieldError("customer")}
                  </Field>
                  <Field label="E-posta / telefon">
                    <input name="contact" value={input.contact} onBlur={formik.handleBlur} onChange={(e) => update("contact", e.target.value)} placeholder="ornek@mail.com" className={inputCls} />
                    {fieldError("contact")}
                  </Field>
                  <Field label="Sipariş no (biliniyorsa)">
                    <input name="orderHint" value={input.orderHint} onBlur={formik.handleBlur} onChange={(e) => update("orderHint", e.target.value.toUpperCase())} placeholder="SIP-00000" className={`${inputCls} font-mono`} />
                    {fieldError("orderHint")}
                  </Field>
                  <Field label="Mesaj" className="sm:col-span-2">
                    <textarea
                      name="message"
                      value={input.message}
                      onBlur={formik.handleBlur}
                      onChange={(e) => update("message", e.target.value)}
                      rows={6}
                      placeholder="Müşterinin mesajını buraya yapıştırın…"
                      className={`${inputCls} resize-y`}
                    />
                    {fieldError("message")}
                    <span className="mt-1 block text-right text-[11px] text-slate-400 tabular-nums">{input.message.length} / 4000 karakter</span>
                  </Field>
                </fieldset>


                {!readOnly && (
                  <button
                    type="submit"
                    disabled={loading || formik.isSubmitting}
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-300"
                  >
                    <Icon name={result ? "refresh" : "sparkle"} className={`size-4 ${loading ? "animate-spin" : ""}`} />
                    {loading ? "Analiz ediliyor…" : result ? "Yeniden analiz et" : "LLM ile analiz et"}
                  </button>
                )}
              </form>
            </Card>

            {/* Sipariş eşleştirme */}
            <Card title="Siparişle eşleştirme" subtitle={matches.length ? `${matches.length} olası sipariş bulundu` : "Sipariş no, e-posta veya müşteri adına göre aranır"}>
              {matches.length === 0 ? (
                <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-sm text-slate-500">
                  <Icon name="link" className="size-6 text-slate-300" />
                  Henüz eşleşen sipariş yok.
                </div>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {matches.map((m) => {
                    const active = m.order.id === effectiveOrderId;
                    return (
                      <li key={m.order.id}>
                        <button
                          type="button"
                          disabled={readOnly}
                          onClick={() => {
                            setOrderTouched(true);
                            setSelectedOrderId(active ? null : m.order.id);
                            if (result) patch({ order_id: active ? null : m.order.id });
                          }}
                          className={`flex w-full items-start gap-3 px-4 py-3 text-left transition sm:px-5 ${active ? "bg-blue-50/60" : "hover:bg-slate-50"}`}
                        >
                          <span className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border ${active ? "border-blue-600 bg-blue-600 text-white" : "border-slate-300"}`}>
                            {active && <Icon name="check" className="size-3" />}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span className="font-mono text-sm font-semibold text-slate-900">{m.order.id}</span>
                              <span className="text-xs text-slate-500">{ORDER_STATUS[m.order.status]} · {fmtDate(m.order.date)}</span>
                            </div>
                            <p className="truncate text-sm text-slate-600">{m.order.customer}</p>
                            <p className="mt-1 flex flex-wrap gap-1">
                              {m.reasons.map((r) => (
                                <span key={r} className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">{r}</span>
                              ))}
                            </p>
                          </div>
                          <div className="w-14 shrink-0 text-right">
                            <p className="text-sm font-semibold text-slate-900 tabular-nums">%{m.score}</p>
                            <div className="mt-1 h-1 overflow-hidden rounded-full bg-slate-100">
                              <div className={`h-full rounded-full ${m.score >= 70 ? "bg-emerald-500" : m.score >= 30 ? "bg-amber-500" : "bg-slate-400"}`} style={{ width: `${m.score}%` }} />
                            </div>
                          </div>
                        </button>
                        {active && (
                          <div className="space-y-1 bg-blue-50/60 px-4 pb-3 pl-12 sm:px-5 sm:pl-13">
                            {(order?.lines ?? []).map((l) => (
                              <div key={l.sku} className="flex justify-between gap-2 text-xs text-slate-600">
                                <span className="truncate">{l.qty} × {l.name}</span>
                                <span className="shrink-0 tabular-nums">{tl(l.qty * l.unitPrice)}</span>
                              </div>
                            ))}
                            {m.order.deliveredAt && (
                              <p className="pt-1 text-[11px] text-slate-500">
                                Teslim: {fmtDate(m.order.deliveredAt)} · {daysBetween(m.order.deliveredAt, new Date().toISOString())} gün önce
                                {daysBetween(m.order.deliveredAt, new Date().toISOString()) > RETURN_WINDOW_DAYS && <span className="font-medium text-red-600"> · iade süresi doldu</span>}
                              </p>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>
          </div>

          {/* SAĞ: LLM sonucu + onay */}
          <div className="min-w-0 lg:sticky lg:top-6 lg:self-start">
            <Card
              title="LLM triyaj sonucu"
              subtitle={result ? (edited ? "Düzenlendi · onay bekliyor" : "Yapılandırılmış JSON çıktısı") : "Analiz sonrası burada görünür"}
              right={
                result && (
                  <div className="inline-flex shrink-0 rounded-lg bg-slate-100 p-1 text-xs font-medium">
                    {(["form", "json"] as const).map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => setView(v)}
                        className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition ${view === v ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"}`}
                      >
                        <Icon name={v === "form" ? "form" : "code"} className="size-3.5" /> {v === "form" ? "Form" : "JSON"}
                      </button>
                    ))}
                  </div>
                )
              }
            >
              {loading ? (
                <ResultSkeleton />
              ) : !result ? (
                <div className="flex flex-col items-center gap-2 px-4 py-16 text-center text-sm text-slate-500">
                  <Icon name="sparkle" className="size-8 text-slate-300" />
                  Mesajı girip <span className="font-medium text-slate-700">“LLM ile analiz et”</span>e basın.
                </div>
              ) : view === "json" ? (
                <div className="space-y-3 p-4 sm:p-5">
                  <textarea
                    value={jsonDraft}
                    onChange={(e) => setJsonDraft(e.target.value)}
                    readOnly={readOnly}
                    spellCheck={false}
                    rows={20}
                    className="w-full resize-y rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-xs leading-relaxed text-slate-200 focus:ring-2 focus:ring-blue-500/40 focus:outline-none"
                  />
                  {jsonError && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{jsonError}</p>}
                  <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
                    <button type="button" onClick={() => navigator.clipboard?.writeText(jsonDraft)} className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
                      <Icon name="copy" /> Kopyala
                    </button>
                    {!readOnly && (
                      <div className="grid grid-cols-2 gap-2 sm:flex">
                        <button type="button" onClick={() => { setJsonDraft(JSON.stringify(result, null, 2)); setJsonError(null); }} className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
                          Geri al
                        </button>
                        <button type="button" onClick={applyJson} className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800">
                          JSON&apos;u uygula
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <fieldset disabled={readOnly} className="space-y-5 p-4 sm:p-5">
                  {/* Etiketler + güven */}
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge cls={CATEGORY[result.category].cls}>{CATEGORY[result.category].label}</Badge>
                    <Badge cls={PRIORITY[result.priority].cls}>Öncelik: {PRIORITY[result.priority].label}</Badge>
                    <Badge cls={result.sentiment === "negative" ? "bg-red-50 text-red-700" : result.sentiment === "positive" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}>
                      {SENTIMENT[result.sentiment]}
                    </Badge>
                    <Badge cls={result.refund_eligible ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}>
                      {result.refund_eligible ? "İadeye uygun" : "İadeye uygun değil"}
                    </Badge>
                    <span className="ml-auto flex items-center gap-2 text-xs text-slate-500">
                      Güven
                      <span className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-100">
                        <span className={`block h-full rounded-full ${result.confidence >= 0.8 ? "bg-emerald-500" : result.confidence >= 0.7 ? "bg-amber-500" : "bg-red-500"}`} style={{ width: `${result.confidence * 100}%` }} />
                      </span>
                      <span className="font-medium text-slate-700 tabular-nums">%{Math.round(result.confidence * 100)}</span>
                    </span>
                  </div>

                  {warnings.length > 0 && (
                    <ul className="space-y-1.5 rounded-xl bg-amber-50 p-3">
                      {warnings.map((w) => (
                        <li key={w} className="flex items-start gap-2 text-xs text-amber-800">
                          <Icon name="alert" className="mt-0.5 size-3.5 shrink-0" /> {w}
                        </li>
                      ))}
                    </ul>
                  )}

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Field label="Kategori">
                      <select value={result.category} onChange={(e) => patch({ category: e.target.value as Category })} className={inputCls}>
                        {Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                      </select>
                    </Field>
                    <Field label="Öncelik">
                      <select value={result.priority} onChange={(e) => patch({ priority: e.target.value as Priority })} className={inputCls}>
                        {Object.entries(PRIORITY).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                      </select>
                    </Field>
                    <Field label="Önerilen aksiyon" className="sm:col-span-2">
                      <select value={result.suggested_action} onChange={(e) => patch({ suggested_action: e.target.value as Action })} className={inputCls}>
                        {Object.entries(ACTION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                      </select>
                    </Field>
                    <Field label="Özet" className="sm:col-span-2">
                      <textarea value={result.summary} onChange={(e) => patch({ summary: e.target.value })} rows={2} className={`${inputCls} resize-y`} />
                    </Field>
                  </div>

                  {/* Etkilenen kalemler */}
                  <div>
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-xs font-medium text-slate-600">Etkilenen kalemler</span>
                      {order && !readOnly && (
                        <select
                          value=""
                          onChange={(e) => {
                            const l = order.lines.find((x) => x.sku === e.target.value);
                            if (l) patch({ items: [...result.items, { sku: l.sku, name: l.name, qty: 1, reason: "" }] });
                          }}
                          className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-600"
                          aria-label="Kalem ekle"
                        >
                          <option value="">+ Kalem ekle</option>
                          {order.lines.filter((l) => !result.items.some((it) => it.sku === l.sku)).map((l) => (
                            <option key={l.sku} value={l.sku}>{l.name}</option>
                          ))}
                        </select>
                      )}
                    </div>
                    {result.items.length === 0 ? (
                      <p className="rounded-xl border border-dashed border-slate-200 px-3 py-4 text-center text-xs text-slate-500">Ürün kalemi yok.</p>
                    ) : (
                      <ul className="space-y-2">
                        {result.items.map((it, i) => {
                          const max = order?.lines.find((l) => l.sku === it.sku)?.qty;
                          return (
                            <li key={`${it.sku}-${i}`} className="grid grid-cols-12 items-center gap-2 rounded-xl border border-slate-200 p-2.5">
                              <div className="col-span-12 min-w-0 sm:col-span-5">
                                <p className="truncate text-sm font-medium text-slate-900">{it.name}</p>
                                <p className="font-mono text-[11px] text-slate-500">{it.sku}{max !== undefined && ` · siparişte ${max}`}</p>
                              </div>
                              <input type="number" min={1} max={max} value={it.qty} onChange={(e) => patchItem(i, { qty: Number(e.target.value) })} aria-label="Miktar" className={`${inputCls} col-span-3 py-1.5 tabular-nums sm:col-span-2`} />
                              <input value={it.reason} onChange={(e) => patchItem(i, { reason: e.target.value })} placeholder="Neden" aria-label="Neden" className={`${inputCls} col-span-7 py-1.5 sm:col-span-4`} />
                              <button type="button" onClick={() => patch({ items: result.items.filter((_, idx) => idx !== i) })} className="col-span-2 justify-self-end rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 sm:col-span-1" aria-label="Kalemi kaldır">
                                <Icon name="trash" />
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>

                  <Field label="Müşteriye yanıt taslağı">
                    <textarea value={result.reply_draft} onChange={(e) => patch({ reply_draft: e.target.value })} rows={7} className={`${inputCls} resize-y`} />
                  </Field>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {result.tags.map((tag) => (
                      <span key={tag} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">
                        #{tag}
                        {!readOnly && (
                          <button type="button" onClick={() => patch({ tags: result.tags.filter((t) => t !== tag) })} className="text-slate-400 hover:text-slate-700" aria-label={`${tag} etiketini kaldır`}>
                            <Icon name="x" className="size-3" />
                          </button>
                        )}
                      </span>
                    ))}
                    {!readOnly && (
                      <input
                        placeholder="+ etiket"
                        onKeyDown={(e) => {
                          const v = e.currentTarget.value.trim();
                          if (e.key === "Enter" && v) {
                            e.preventDefault();
                            if (!result.tags.includes(v)) patch({ tags: [...result.tags, v] });
                            e.currentTarget.value = "";
                          }
                        }}
                        className="w-24 rounded-full border border-dashed border-slate-300 px-2 py-0.5 text-xs focus:border-blue-500 focus:outline-none"
                      />
                    )}
                  </div>

                  <Field label="İç not (opsiyonel)">
                    <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ekip için not…" className={inputCls} />
                  </Field>
                </fieldset>
              )}

              {result && !loading && !readOnly && (
                <div className="flex flex-col gap-2 border-t border-slate-100 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                  <p className="text-xs text-slate-500">
                    {edited ? <span className="font-medium text-amber-700">● Model çıktısı düzenlendi</span> : "Model çıktısı değiştirilmedi"}
                  </p>
                  <div className="grid grid-cols-3 gap-2 sm:flex">
                    <button type="button" onClick={() => decide("rejected")} className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
                      <Icon name="x" /> Reddet
                    </button>
                    <button type="button" onClick={() => decide("pending")} className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
                      Beklet
                    </button>
                    <button type="button" onClick={() => decide("approved")} className="inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-600 px-3 py-2 text-sm font-medium text-white hover:bg-emerald-700">
                      <Icon name="check" /> Onayla
                    </button>
                  </div>
                </div>
              )}
              {readOnly && activeTicket && (
                <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500 sm:px-5">
                  Bu talep {TICKET_STATUS[activeTicket.status].label.toLocaleLowerCase("tr-TR")}; yalnızca görüntüleniyor.
                  {activeTicket.note && <> Not: <span className="text-slate-700">{activeTicket.note}</span></>}
                </p>
              )}
            </Card>
          </div>
        </div>

        {/* Triyaj kuyruğu */}
        <Card
          className="mt-6"
          title="Triyaj kuyruğu"
          subtitle="İşlenen talepler ve onay bekleyenler"
          right={
            <select value={queueFilter} onChange={(e) => setQueueFilter(e.target.value as TicketStatus | "all")} aria-label="Durum" className="shrink-0 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm text-slate-700">
              <option value="all">Tümü ({tickets.length})</option>
              {(["pending", "approved", "rejected"] as TicketStatus[]).map((s) => <option key={s} value={s}>{TICKET_STATUS[s].label} ({counts[s]})</option>)}
            </select>
          }
        >
          {queue.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-sm text-slate-500">
              <Icon name="inbox" className={`size-6 ${queueError ? "text-red-300" : "text-slate-300"}`} />
              <span className={queueError ? "text-red-600" : ""}>{queueError ?? "Bu filtrede talep yok."}</span>
            </div>
          ) : (
            <ul className="grid grid-cols-1 divide-y divide-slate-100 md:grid-cols-2 md:divide-y-0 md:gap-px md:bg-slate-100 xl:grid-cols-3">
              {queue.map((t) => (
                <li key={t.id} className="bg-white">
                  <button type="button" onClick={() => openTicket(t)} className={`flex h-full w-full flex-col gap-2 p-4 text-left hover:bg-slate-50 sm:px-5 ${t.id === activeTicketId ? "bg-blue-50/60" : ""}`}>
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="font-mono text-sm font-semibold text-slate-900">{t.id}</span>
                      <Badge cls={`ring-1 ${TICKET_STATUS[t.status].cls}`}>{TICKET_STATUS[t.status].label}</Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {t.result ? (
                        <>
                          <Badge cls={CATEGORY[t.result.category].cls}>{CATEGORY[t.result.category].label}</Badge>
                          <Badge cls={PRIORITY[t.result.priority].cls}>{PRIORITY[t.result.priority].label}</Badge>
                        </>
                      ) : (
                        <Badge cls="bg-slate-100 text-slate-500">Triyaj bekliyor</Badge>
                      )}
                      {t.edited && <span className="text-[11px] text-amber-700">düzenlendi</span>}
                    </div>
                    <p className="line-clamp-2 text-sm text-slate-600">{t.result?.summary ?? t.subject}</p>
                    <p className="mt-auto text-[11px] text-slate-400">
                      {t.input.customer || t.input.contact || "—"} · {CHANNELS[t.input.channel]} · {t.orderId ?? "siparişsiz"} · {fmtDateTime(t.createdAt)}
                    </p>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="mx-auto max-w-7xl px-4 pb-8 sm:px-6 lg:px-8">
        <AuditPanel />
      </div>

    </main>
  );
}
