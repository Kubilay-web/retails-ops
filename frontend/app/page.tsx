// Genel Bakış / Analitik Paneli (/)
// Server component: veriler render sırasında backend'den çekilir (cache yok, her istekte güncel).
// Dönem seçimi URL'de (?days=14) tutulur; "Yenile" aynı sayfayı yeniden ister.

import Link from "next/link";
import { api } from "@/lib/api";

type Kpi = {
  label: string;
  value: string;
  sub: string;
  delta?: { value: string; positive: boolean };
  tone: "red" | "emerald" | "blue" | "amber";
  icon: "alert" | "cash" | "chart" | "clock";
};

// GET /api/dashboard/sales-trend
type SalesPoint = { day: string; revenue: number; movingAvg: number };
type DbTrendRow = { day: string; revenue: string; orders: number; moving_avg_7d: string };

// GET /api/dashboard/summary (NUMERIC kolonlar JSON'da string gelir)
type Summary = {
  product_count: number;
  critical_count: number;
  stock_value: string;
  revenue_today: string;
  revenue_7d: string;
  revenue_prev_7d: string;
  orders_7d: number;
  open_orders: number;
  avg_order_value_30d: string;
  pending_review: number;
  untriaged: number;
};

// GET /api/reports/triage-summary
type TriageSummary = {
  total_tickets: number;
  untriaged: number;
  pending_review: number;
  by_category: Record<string, number>;
  by_urgency: Record<string, number>;
  runs: number;
  success_pct: string | null;
  avg_latency_ms: string | null;
};

// GET /api/reports/weekly-sales
type WeeklyRow = { week: string; category: string; revenue: string; avg_prev_3w: string | null; change_pct: string | null; drop_alert: boolean };

// GET /api/reports/critical-stock cevabındaki bir satır
type CriticalStockRow = {
  sku: string;
  name: string;
  category: string;
  stock_qty: number;
  min_stock: number;
  eksik: number;
};

const CATEGORY_TR: Record<string, string> = {
  return: "İade",
  damaged: "Hasarlı ürün",
  shipping: "Kargo",
  billing: "Fatura",
  question: "Genel soru",
  complaint: "Şikayet",
};

const RANGES = [7, 14, 30] as const;

// ---------- Yardımcılar ----------

const tl = (n: number) =>
  new Intl.NumberFormat("tr-TR", { style: "currency", currency: "TRY", maximumFractionDigits: 0 }).format(n);

const tlShort = (n: number) =>
  n >= 1000 ? `₺${(n / 1000).toLocaleString("tr-TR", { maximumFractionDigits: 0 })}B` : `₺${n}`;

const shortDate = (iso: string) =>
  new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString("tr-TR", { day: "2-digit", month: "short" });

const pctChange = (cur: number, prev: number) => (prev > 0 ? ((cur - prev) / prev) * 100 : null);

function stockLevel(item: CriticalStockRow) {
  if (item.stock_qty === 0) return { label: "Tükendi", cls: "bg-red-100 text-red-700 ring-red-200", bar: "bg-red-500" };
  const ratio = item.stock_qty / item.min_stock;
  if (ratio < 0.3) return { label: "Çok kritik", cls: "bg-orange-100 text-orange-700 ring-orange-200", bar: "bg-orange-500" };
  return { label: "Kritik", cls: "bg-amber-100 text-amber-700 ring-amber-200", bar: "bg-amber-500" };
}

const toneMap: Record<Kpi["tone"], string> = {
  red: "bg-red-50 text-red-600 ring-red-100",
  emerald: "bg-emerald-50 text-emerald-600 ring-emerald-100",
  blue: "bg-blue-50 text-blue-600 ring-blue-100",
  amber: "bg-amber-50 text-amber-600 ring-amber-100",
};

// ---------- İkonlar ----------

function Icon({ name, className = "size-5" }: { name: Kpi["icon"] | "refresh" | "arrow"; className?: string }) {
  const p = {
    className,
    fill: "none",
    viewBox: "0 0 24 24",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (name) {
    case "alert":
      return (
        <svg {...p}>
          <path d="M12 9v4m0 4h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
        </svg>
      );
    case "cash":
      return (
        <svg {...p}>
          <rect x="2" y="6" width="20" height="12" rx="2" />
          <circle cx="12" cy="12" r="2.5" />
          <path d="M6 12h.01M18 12h.01" />
        </svg>
      );
    case "chart":
      return (
        <svg {...p}>
          <path d="M3 3v18h18" />
          <path d="m7 15 4-4 3 3 5-6" />
        </svg>
      );
    case "clock":
      return (
        <svg {...p}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
      );
    case "refresh":
      return (
        <svg {...p}>
          <path d="M21 12a9 9 0 0 1-15.5 6.2L3 16m0 5v-5h5M3 12a9 9 0 0 1 15.5-6.2L21 8m0-5v5h-5" />
        </svg>
      );
    case "arrow":
      return (
        <svg {...p}>
          <path d="M5 12h14m-6-6 6 6-6 6" />
        </svg>
      );
  }
}

// ---------- Bileşenler ----------

function KpiCard({ kpi }: { kpi: Kpi }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs font-medium text-slate-500 sm:text-sm">{kpi.label}</p>
        <span className={`grid size-9 shrink-0 place-items-center rounded-xl ring-1 ${toneMap[kpi.tone]}`}>
          <Icon name={kpi.icon} />
        </span>
      </div>
      <p className="mt-2 text-xl font-semibold tracking-tight text-slate-900 tabular-nums sm:text-2xl lg:text-3xl">
        {kpi.value}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
        {kpi.delta && (
          <span
            className={`rounded-md px-1.5 py-0.5 text-xs font-medium tabular-nums ${
              kpi.delta.positive ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
            }`}
          >
            {kpi.delta.value}
          </span>
        )}
        <span className="truncate text-xs text-slate-500">{kpi.sub}</span>
      </div>
    </div>
  );
}

function SalesTrendChart({ data, days }: { data: SalesPoint[]; days: number }) {
  const W = 700;
  const H = 240;
  const pad = { t: 16, r: 12, b: 8, l: 12 };
  const values = data.map((d) => d.revenue);
  const max = Math.max(1, ...values, ...data.map((d) => d.movingAvg)) * 1.08;
  const min = 0; // ciro grafiği sıfırdan başlar: boş günler gerçek boyutuyla görünsün
  const x = (i: number) => pad.l + (i * (W - pad.l - pad.r)) / (data.length - 1);
  const y = (v: number) => pad.t + (1 - (v - min) / (max - min)) * (H - pad.t - pad.b);

  const line = data.map((d, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(d.revenue).toFixed(1)}`).join(" ");
  const avgLine = data.map((d, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(d.movingAvg).toFixed(1)}`).join(" ");
  const area = `${line} L${x(data.length - 1)},${H - pad.b} L${x(0)},${H - pad.b} Z`;
  const gridLines = [0.25, 0.5, 0.75].map((r) => pad.t + r * (H - pad.t - pad.b));
  const ticks = [max, (max + min) / 2, min];

  const total = values.reduce((a, b) => a + b, 0);
  const avg = total / values.length;
  const best = data.reduce((a, b) => (b.revenue > a.revenue ? b : a));

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6 lg:col-span-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Satış Trendi</h2>
          <p className="text-sm text-slate-500">
            Son {data.length} günlük ciro · <span className="text-slate-400">kesikli çizgi: 7 günlük hareketli ortalama</span>
          </p>
        </div>
        <nav aria-label="Dönem" className="inline-flex self-start rounded-lg bg-slate-100 p-1 text-xs font-medium">
          {RANGES.map((r) => (
            <Link
              key={r}
              href={`/?days=${r}`}
              scroll={false}
              className={`rounded-md px-3 py-1.5 transition ${
                r === days ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800"
              }`}
            >
              {r}G
            </Link>
          ))}
        </nav>
      </div>

      <dl className="mt-4 grid grid-cols-3 gap-2 sm:gap-4">
        {[
          { k: "Toplam", v: tl(total) },
          { k: "Günlük ort.", v: tl(avg) },
          { k: "En yüksek", v: `${tl(best.revenue)}`, s: shortDate(best.day) },
        ].map((s) => (
          <div key={s.k} className="rounded-xl bg-slate-50 px-3 py-2">
            <dt className="text-[11px] text-slate-500 sm:text-xs">{s.k}</dt>
            <dd className="truncate text-sm font-semibold text-slate-900 tabular-nums sm:text-base">
              {s.v}
              {s.s && <span className="ml-1 hidden text-xs font-normal text-slate-500 md:inline">({s.s})</span>}
            </dd>
          </div>
        ))}
      </dl>

      <div className="relative mt-5">
        {/* Y ekseni etiketleri */}
        <div className="pointer-events-none absolute inset-y-0 left-0 flex flex-col justify-between py-2 text-[10px] text-slate-400 tabular-nums sm:text-xs">
          {ticks.map((t, i) => (
            <span key={i}>{tlShort(t)}</span>
          ))}
        </div>

        <div className="ml-10 sm:ml-12">
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-48 w-full sm:h-60 lg:h-64" role="img" aria-label="Günlük ciro grafiği">
            <defs>
              <linearGradient id="salesFill" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="rgb(37 99 235)" stopOpacity="0.22" />
                <stop offset="100%" stopColor="rgb(37 99 235)" stopOpacity="0" />
              </linearGradient>
            </defs>
            {gridLines.map((gy) => (
              <line key={gy} x1={0} x2={W} y1={gy} y2={gy} stroke="rgb(226 232 240)" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
            ))}
            <path d={area} fill="url(#salesFill)" />
            <path d={line} fill="none" stroke="rgb(37 99 235)" strokeWidth={2.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            <path d={avgLine} fill="none" stroke="rgb(100 116 139)" strokeWidth={1.5} strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />
            {data.map((d, i) => (
              <g key={d.day} className="group">
                <rect x={x(i) - 18} y={0} width={36} height={H} fill="transparent" />
                <line
                  x1={x(i)}
                  x2={x(i)}
                  y1={pad.t}
                  y2={H - pad.b}
                  stroke="rgb(148 163 184)"
                  vectorEffect="non-scaling-stroke"
                  className="opacity-0 transition-opacity group-hover:opacity-100"
                />
                <title>{`${shortDate(d.day)}: ${tl(d.revenue)} · 7g ort. ${tl(d.movingAvg)}`}</title>
              </g>
            ))}
          </svg>

          {/* X ekseni etiketleri */}
          <div className="mt-2 flex justify-between text-[10px] text-slate-400 sm:text-xs">
            {data.map((d, i) => (
              <span
                key={d.day}
                className={
                  i === 0 || i === data.length - 1
                    ? ""
                    : i % 2 === 0
                      ? "hidden sm:inline"
                      : "hidden lg:inline"
                }
              >
                {shortDate(d.day)}
              </span>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

function CriticalStockList({ items }: { items: CriticalStockRow[] }) {
  return (
    <section className="flex flex-col rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-span-2">
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 p-4 sm:px-6 sm:py-5">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
            Kritik Stok Uyarıları
            <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700">{items.length}</span>
          </h2>
          <p className="text-sm text-slate-500">Minimum seviyenin altındaki ürünler</p>
        </div>
        <Link href="/inventory" className="inline-flex shrink-0 items-center gap-1 text-sm font-medium text-blue-600 hover:text-blue-700">
          <span className="hidden sm:inline">Tümünü gör</span>
          <Icon name="arrow" className="size-4" />
        </Link>
      </div>

      {items.length === 0 && <p className="px-6 py-10 text-center text-sm text-slate-500">Kritik seviyede ürün yok.</p>}
      <ul className="divide-y divide-slate-100">
        {items.map((item) => {
          const lvl = stockLevel(item);
          const pct = Math.min(100, Math.round((item.stock_qty / item.min_stock) * 100));
          return (
            <li key={item.sku} className="px-4 py-3 transition hover:bg-slate-50 sm:px-6">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-slate-900">{item.name}</p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    <span className="font-mono">{item.sku}</span> · {item.category}
                  </p>
                </div>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ${lvl.cls}`}>{lvl.label}</span>
              </div>
              <div className="mt-2 flex items-center gap-3">
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                  <div className={`h-full rounded-full ${lvl.bar}`} style={{ width: `${Math.max(pct, 2)}%` }} />
                </div>
                <span className="w-16 shrink-0 text-right text-xs text-slate-600 tabular-nums">
                  {item.stock_qty}/{item.min_stock}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                {item.stock_qty === 0 ? "Stok bitti · " : ""}
                {item.eksik} adet eksik
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function TriagePanel({ t }: { t: TriageSummary }) {
  const cats = Object.entries(t.by_category).sort((a, b) => b[1] - a[1]);
  const maxCat = Math.max(1, ...cats.map(([, n]) => n));
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6 lg:col-span-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Destek Triyajı (LLM)</h2>
          <p className="text-sm text-slate-500">Kategori dağılımı ve model çalıştırma kalitesi</p>
        </div>
        <Link href="/support" className="inline-flex shrink-0 items-center gap-1 text-sm font-medium text-blue-600 hover:text-blue-700">
          <span className="hidden sm:inline">Kuyruğa git</span>
          <Icon name="arrow" className="size-4" />
        </Link>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-4">
        {[
          { k: "Toplam talep", v: t.total_tickets },
          { k: "Onay bekleyen", v: t.pending_review },
          { k: "Başarı oranı", v: t.success_pct ? `%${Number(t.success_pct).toLocaleString("tr-TR")}` : "—" },
          { k: "Ort. gecikme", v: t.avg_latency_ms ? `${(Number(t.avg_latency_ms) / 1000).toLocaleString("tr-TR", { maximumFractionDigits: 1 })} sn` : "—" },
        ].map((x) => (
          <div key={x.k} className="rounded-xl bg-slate-50 px-3 py-2">
            <dt className="text-[11px] text-slate-500 sm:text-xs">{x.k}</dt>
            <dd className="text-sm font-semibold text-slate-900 tabular-nums sm:text-base">{x.v}</dd>
          </div>
        ))}
      </dl>
      <ul className="mt-5 space-y-2">
        {cats.length === 0 && <li className="text-sm text-slate-500">Henüz triyaj edilmiş talep yok.</li>}
        {cats.map(([cat, n]) => (
          <li key={cat} className="flex items-center gap-3 text-sm">
            <span className="w-28 shrink-0 truncate text-slate-600">{CATEGORY_TR[cat] ?? cat}</span>
            <span className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
              <span className="block h-full rounded-full bg-violet-500" style={{ width: `${(n / maxCat) * 100}%` }} />
            </span>
            <span className="w-6 text-right text-slate-700 tabular-nums">{n}</span>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-xs text-slate-400">
        {t.runs} model çalıştırması · {t.untriaged} talep triyaj bekliyor
      </p>
    </section>
  );
}

function SalesDropList({ rows }: { rows: WeeklyRow[] }) {
  return (
    <section className="flex flex-col rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-span-2">
      <div className="border-b border-slate-100 p-4 sm:px-6 sm:py-5">
        <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
          Satış Düşüşü Uyarıları
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-700">{rows.length}</span>
        </h2>
        <p className="text-sm text-slate-500">Haftalık ciro, önceki 3 haftanın ortalamasının %30 altında</p>
      </div>
      {rows.length === 0 && <p className="px-6 py-10 text-center text-sm text-slate-500">Son haftalarda belirgin düşüş yok.</p>}
      <ul className="divide-y divide-slate-100">
        {rows.map((r) => {
          const drop = r.avg_prev_3w ? Math.round((1 - Number(r.revenue) / Number(r.avg_prev_3w)) * 100) : 0;
          return (
            <li key={r.week + r.category} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-6">
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-900">{r.category}</p>
                <p className="text-xs text-slate-500">
                  {shortDate(r.week)} haftası · {tl(Number(r.revenue))} (ort. {tl(Number(r.avg_prev_3w))})
                </p>
              </div>
              <span className="shrink-0 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700 ring-1 ring-amber-200 tabular-nums">
                −%{drop}
              </span>
            </li>
          );
        })}
      </ul>
      <Link href="/reports?r=weekly-sales" className="mt-auto border-t border-slate-100 px-6 py-3 text-sm font-medium text-blue-600 hover:text-blue-700">
        Haftalık satış raporu →
      </Link>
    </section>
  );
}

// ---------- Sayfa ----------

export default async function Home(props: PageProps<"/">) {
  const sp = await props.searchParams;
  const days = RANGES.find((r) => String(r) === sp.days) ?? 14;
  const now = new Date();
  const today = now.toLocaleDateString("tr-TR", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

  // Panelin tüm verisi paralel istenir; backend kapalıysa sayfa çökmez, uyarı gösterir
  let data;
  try {
    const [summary, trend, critical, triage, weekly] = await Promise.all([
      api.get<Summary>("/dashboard/summary"),
      api.get<DbTrendRow[]>(`/dashboard/sales-trend?days=${days}`),
      api.get<CriticalStockRow[]>("/reports/critical-stock"),
      api.get<TriageSummary>("/reports/triage-summary"),
      api.get<WeeklyRow[]>("/reports/weekly-sales?weeks=6"),
    ]);
    data = { summary, trend, critical, triage, weekly };
  } catch {
    return (
      <main className="min-h-dvh bg-slate-50">
        <div className="mx-auto max-w-3xl px-4 py-16 text-center">
          <h1 className="text-xl font-semibold text-slate-900">Panel verileri alınamadı</h1>
          <p className="mt-2 text-sm text-slate-500">
            Backend çalışıyor mu? <code className="rounded bg-slate-100 px-1.5 py-0.5">cd backend &amp;&amp; npm run dev</code>
          </p>
          <Link href="/" className="mt-6 inline-block rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white">
            Tekrar dene
          </Link>
        </div>
      </main>
    );
  }

  const { summary: s, triage } = data;
  const rev7 = Number(s.revenue_7d);
  const revPrev = Number(s.revenue_prev_7d);
  const weekChange = pctChange(rev7, revPrev);
  const kpis: Kpi[] = [
    {
      label: "Kritik Stok",
      value: String(s.critical_count),
      sub: `${s.product_count} üründen minimum seviyenin altında`,
      tone: "red",
      icon: "alert",
    },
    {
      label: "Günün Cirosu",
      value: tl(Number(s.revenue_today)),
      sub: `${s.open_orders} açık sipariş`,
      tone: "emerald",
      icon: "cash",
    },
    {
      label: "Son 7 Gün Ciro",
      value: tl(rev7),
      sub: `Önceki 7 gün: ${tl(revPrev)}`,
      delta: weekChange === null ? undefined : { value: `%${weekChange.toLocaleString("tr-TR", { maximumFractionDigits: 1 })}`, positive: weekChange >= 0 },
      tone: "blue",
      icon: "chart",
    },
    {
      label: "Onay Bekleyen Triyaj",
      value: String(s.pending_review),
      sub: `${s.untriaged} talep henüz analiz edilmedi`,
      tone: "amber",
      icon: "clock",
    },
  ];
  const trend: SalesPoint[] = data.trend.map((r) => ({ day: r.day, revenue: Number(r.revenue), movingAvg: Number(r.moving_avg_7d) }));
  // Son iki haftanın düşüş uyarıları
  const weeks = [...new Set(data.weekly.map((r) => r.week))].sort().slice(-2);
  const drops = data.weekly.filter((r) => r.drop_alert && weeks.includes(r.week));

  return (
    <main className="min-h-dvh bg-slate-50">
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
        <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Genel Bakış</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">Analitik Paneli</h1>
            <p className="mt-1 text-sm text-slate-500 capitalize">{today}</p>
          </div>
          <Link
            href={`/?days=${days}`}
            scroll={false}
            className="inline-flex items-center gap-2 self-start rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white shadow-sm hover:bg-slate-800 sm:self-auto sm:px-4"
          >
            <Icon name="refresh" className="size-4" />
            Yenile
          </Link>
        </header>

        <section aria-label="Temel göstergeler" className="mt-6 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
          {kpis.map((k) => (
            <KpiCard key={k.label} kpi={k} />
          ))}
        </section>

        <div className="mt-6 grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-5">
          <SalesTrendChart data={trend} days={days} />
          <CriticalStockList items={data.critical} />
        </div>

        <div className="mt-6 grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-5">
          <TriagePanel t={triage} />
          <SalesDropList rows={drops} />
        </div>

        <p className="mt-6 text-center text-xs text-slate-400">
          Son güncelleme: {now.toLocaleString("tr-TR", { dateStyle: "short", timeStyle: "short" })} · Stok değeri {tl(Number(s.stock_value))} · 30 günlük ort. sepet{" "}
          {tl(Number(s.avg_order_value_30d))}
        </p>
      </div>
    </main>
  );
}
