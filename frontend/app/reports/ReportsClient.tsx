"use client";

// Raporlar ve Dışa Aktarım
// Satırlar GET /api/reports/:key'den, rapor başlıkları GET /api/reports'tan gelir.
// Bu dosya kolonların nasıl gösterileceğini ve özet kartlarını tanımlar.

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiError } from "@/lib/api";
import { useCategories, useWarehouses } from "@/lib/lookups";

// ---------- Tipler ----------

export type ReportKey = "stock-on-hand" | "critical-stock" | "category-performance" | "turnover" | "weekly-sales" | "triage-quality";
type Format = "text" | "mono" | "int" | "tl" | "pct" | "change" | "share" | "ratio" | "days" | "ms" | "badge" | "date" | "warehouses";
type Cell = string | number | boolean | null | Record<string, number>;
type Row = Record<string, Cell>;
type Column = { key: string; label: string; format: Format; align?: "left" | "right"; hideBelow?: "lg" | "xl" };
type Filter = "days" | "weeks" | "category" | "warehouse";

type ReportUi = {
  key: ReportKey;
  short: string;
  columns: Column[];
  defaultSort: { key: string; dir: "asc" | "desc" };
  filters: Filter[];
  derive?: (r: Row) => Row; // API satırına ekranda hesaplanan alan ekler
  summarize: (rows: Row[]) => { label: string; value: string }[];
};

type ReportMeta = { key: string; title: string; description: string };

// ---------- Yardımcılar ----------

const tl = (n: number) => new Intl.NumberFormat("tr-TR", { style: "currency", currency: "TRY", maximumFractionDigits: 0 }).format(n);
const num = (v: Cell) => (v === null || v === undefined || v === "" ? NaN : Number(v));
const sum = (rows: Row[], k: string) => rows.reduce((s, r) => s + (num(r[k]) || 0), 0);
const fmtNum = (n: number, d = 0) => n.toLocaleString("tr-TR", { maximumFractionDigits: d });
const fmtDate = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString("tr-TR", { day: "2-digit", month: "short", year: "numeric" });
const NUMERIC: Format[] = ["int", "tl", "pct", "change", "share", "ratio", "days", "ms"];

// ---------- Rapor tanımları (görünüm) ----------

const REPORTS: ReportUi[] = [
  {
    key: "stock-on-hand",
    short: "Eldeki stok",
    filters: ["category", "warehouse"],
    defaultSort: { key: "stock_value", dir: "desc" },
    columns: [
      { key: "sku", label: "SKU", format: "mono" },
      { key: "name", label: "Ürün", format: "text" },
      { key: "category", label: "Kategori", format: "text", hideBelow: "lg" },
      { key: "warehouse", label: "Depo", format: "text" },
      { key: "qty", label: "Adet", format: "int", align: "right" },
      { key: "unit_price", label: "Birim fiyat", format: "tl", align: "right", hideBelow: "xl" },
      { key: "stock_value", label: "Stok değeri", format: "tl", align: "right" },
      { key: "value_share_pct", label: "Değer payı", format: "share" },
    ],
    summarize: (rows) => [
      { label: "Toplam stok değeri", value: tl(sum(rows, "stock_value")) },
      { label: "Toplam adet", value: fmtNum(sum(rows, "qty")) },
      { label: "Ürün × depo satırı", value: String(rows.length) },
    ],
  },
  {
    key: "critical-stock",
    short: "Kritik stok",
    filters: [],
    defaultSort: { key: "eksik", dir: "desc" },
    derive: (r) => ({
      ...r,
      level: num(r.stock_qty) === 0 ? "Tükendi" : num(r.stock_qty) / num(r.min_stock) < 0.3 ? "Çok kritik" : "Kritik",
    }),
    columns: [
      { key: "sku", label: "SKU", format: "mono" },
      { key: "name", label: "Ürün", format: "text" },
      { key: "category", label: "Kategori", format: "text", hideBelow: "xl" },
      { key: "stock_qty", label: "Stok", format: "int", align: "right" },
      { key: "min_stock", label: "Minimum", format: "int", align: "right" },
      { key: "eksik", label: "Eksik", format: "int", align: "right" },
      { key: "suggested_order", label: "Önerilen sipariş", format: "int", align: "right" },
      { key: "by_warehouse", label: "Depo dağılımı", format: "warehouses", hideBelow: "lg" },
      { key: "level", label: "Durum", format: "badge" },
    ],
    summarize: (rows) => [
      { label: "Kritik ürün", value: String(rows.length) },
      { label: "Toplam eksik", value: `${fmtNum(sum(rows, "eksik"))} adet` },
      { label: "Önerilen toplam sipariş", value: `${fmtNum(sum(rows, "suggested_order"))} adet` },
    ],
  },
  {
    key: "category-performance",
    short: "Kategori",
    filters: ["days"],
    defaultSort: { key: "rank", dir: "asc" },
    columns: [
      { key: "rank", label: "Sıra", format: "int", align: "right" },
      { key: "category", label: "Kategori", format: "text" },
      { key: "revenue", label: "Ciro", format: "tl", align: "right" },
      { key: "units", label: "Adet", format: "int", align: "right" },
      { key: "prev_revenue", label: "Önceki dönem", format: "tl", align: "right", hideBelow: "lg" },
      { key: "change_pct", label: "Değişim", format: "change", align: "right" },
      { key: "share_pct", label: "Ciro payı", format: "share" },
    ],
    summarize: (rows) => {
      const cur = sum(rows, "revenue");
      const prev = sum(rows, "prev_revenue");
      return [
        { label: "Dönem cirosu", value: tl(cur) },
        { label: "Önceki dönem", value: tl(prev) },
        { label: "Değişim", value: prev ? `%${fmtNum(((cur - prev) / prev) * 100, 1)}` : "—" },
      ];
    },
  },
  {
    key: "turnover",
    short: "Devir hızı",
    filters: ["days"],
    defaultSort: { key: "turnover", dir: "asc" },
    columns: [
      { key: "sku", label: "SKU", format: "mono" },
      { key: "name", label: "Ürün", format: "text" },
      { key: "start_stock", label: "Dönem başı", format: "int", align: "right", hideBelow: "xl" },
      { key: "end_stock", label: "Dönem sonu", format: "int", align: "right", hideBelow: "lg" },
      { key: "avg_stock", label: "Ort. stok", format: "ratio", align: "right" },
      { key: "units_sold", label: "Satış", format: "int", align: "right" },
      { key: "turnover", label: "Devir", format: "ratio", align: "right" },
      { key: "days_of_supply", label: "Yeter süre", format: "days", align: "right" },
      { key: "speed", label: "Hız", format: "badge" },
    ],
    summarize: (rows) => {
      const t = rows.map((r) => num(r.turnover)).filter((n) => !Number.isNaN(n));
      return [
        { label: "Ortalama devir", value: t.length ? fmtNum(t.reduce((a, b) => a + b, 0) / t.length, 2) : "—" },
        { label: "Yavaş dönen", value: String(rows.filter((r) => r.speed === "Yavaş").length) },
        { label: "Satışı olmayan", value: String(rows.filter((r) => r.speed === "Satış yok").length) },
      ];
    },
  },
  {
    key: "weekly-sales",
    short: "Haftalık satış",
    filters: ["weeks"],
    defaultSort: { key: "week", dir: "desc" },
    derive: (r) => ({ ...r, alert: r.drop_alert ? "Düşüş" : "Normal" }),
    columns: [
      { key: "week", label: "Hafta", format: "date" },
      { key: "category", label: "Kategori", format: "text" },
      { key: "revenue", label: "Ciro", format: "tl", align: "right" },
      { key: "prev_revenue", label: "Önceki hafta", format: "tl", align: "right", hideBelow: "lg" },
      { key: "change_pct", label: "Değişim", format: "change", align: "right" },
      { key: "avg_prev_3w", label: "Önceki 3 hf. ort.", format: "tl", align: "right", hideBelow: "lg" },
      { key: "alert", label: "Uyarı", format: "badge" },
    ],
    summarize: (rows) => {
      const weeks = [...new Set(rows.map((r) => String(r.week)))].sort();
      const last = weeks.at(-1);
      return [
        { label: "Düşüş uyarısı", value: String(rows.filter((r) => r.drop_alert).length) },
        { label: "Bu haftanın cirosu", value: tl(sum(rows.filter((r) => r.week === last), "revenue")) },
        { label: "Hafta sayısı", value: String(weeks.length) },
      ];
    },
  },
  {
    key: "triage-quality",
    short: "LLM kalitesi",
    filters: [],
    defaultSort: { key: "runs", dir: "desc" },
    columns: [
      { key: "prompt_version", label: "Prompt", format: "mono" },
      { key: "model_name", label: "Model", format: "text" },
      { key: "category", label: "Kategori", format: "text" },
      { key: "runs", label: "Çalıştırma", format: "int", align: "right" },
      { key: "retried_valid", label: "Tekrarla geçerli", format: "int", align: "right", hideBelow: "xl" },
      { key: "failed", label: "Başarısız", format: "int", align: "right" },
      { key: "retry_or_fail_pct", label: "Tekrar/hata", format: "pct", align: "right" },
      { key: "operator_edited", label: "Düzenlenen", format: "int", align: "right", hideBelow: "lg" },
      { key: "avg_latency_ms", label: "Ort. gecikme", format: "ms", align: "right" },
      { key: "p95_latency_ms", label: "p95", format: "ms", align: "right", hideBelow: "xl" },
      { key: "avg_tokens", label: "Ort. token", format: "int", align: "right", hideBelow: "lg" },
    ],
    summarize: (rows) => {
      const runs = sum(rows, "runs");
      const bad = sum(rows, "failed") + sum(rows, "retried_valid");
      return [
        { label: "Toplam çalıştırma", value: String(runs) },
        { label: "Tekrar / hata oranı", value: runs ? `%${fmtNum((bad / runs) * 100, 1)}` : "—" },
        { label: "Operatör düzenlemesi", value: String(sum(rows, "operator_edited")) },
      ];
    },
  },
];

// ---------- Hücre biçimleri ----------

const BADGE: Record<string, string> = {
  Tükendi: "bg-red-100 text-red-700 ring-red-200",
  "Çok kritik": "bg-orange-100 text-orange-700 ring-orange-200",
  Kritik: "bg-amber-100 text-amber-700 ring-amber-200",
  Düşüş: "bg-amber-100 text-amber-700 ring-amber-200",
  Yavaş: "bg-amber-100 text-amber-700 ring-amber-200",
  "Satış yok": "bg-red-100 text-red-700 ring-red-200",
  Hızlı: "bg-emerald-100 text-emerald-700 ring-emerald-200",
};

function formatCell(v: Cell, f: Format): ReactNode {
  if (v === null || v === undefined) return <span className="text-slate-400">—</span>;
  const n = num(v);
  switch (f) {
    case "mono":
      return <span className="font-mono text-xs text-slate-500">{String(v)}</span>;
    case "int":
      return fmtNum(n);
    case "tl":
      return tl(n);
    case "pct":
      return `%${fmtNum(n, 1)}`;
    case "change":
      return <span className={n < 0 ? "text-red-600" : n > 0 ? "text-emerald-600" : ""}>{`${n > 0 ? "+" : ""}%${fmtNum(n, 1)}`}</span>;
    case "ratio":
      return n.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    case "days":
      return `${fmtNum(n)} gün`;
    case "ms":
      return n >= 1000 ? `${fmtNum(n / 1000, 1)} sn` : `${fmtNum(n)} ms`;
    case "date":
      return fmtDate(String(v));
    case "warehouses":
      return (
        <span className="text-xs text-slate-500">
          {Object.entries(v as Record<string, number>)
            .map(([w, q]) => `${w.split(" ")[0]} ${q}`)
            .join(" · ")}
        </span>
      );
    case "share":
      return (
        <span className="flex items-center gap-2">
          <span className="h-1.5 w-full min-w-12 overflow-hidden rounded-full bg-slate-100">
            <span className="block h-full rounded-full bg-blue-500" style={{ width: `${Math.min(100, n || 0)}%` }} />
          </span>
          <span className="w-12 shrink-0 text-right text-xs tabular-nums">%{fmtNum(n || 0, 1)}</span>
        </span>
      );
    case "badge":
      return (
        <span className={`rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ${BADGE[String(v)] ?? "bg-slate-100 text-slate-700 ring-slate-200"}`}>
          {String(v)}
        </span>
      );
    default:
      return String(v);
  }
}

const hideCls = (c: Column) => (c.hideBelow === "lg" ? "hidden lg:table-cell" : c.hideBelow === "xl" ? "hidden xl:table-cell" : "");

// ---------- Dışa aktarım ----------

function download(filename: string, content: string, mime: string) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function toCsv(columns: Column[], rows: Row[]) {
  const text = (v: Cell, f: Format) => {
    if (v === null || v === undefined) return "";
    if (f === "warehouses") return Object.entries(v as Record<string, number>).map(([w, q]) => `${w}: ${q}`).join(", ");
    if (NUMERIC.includes(f)) return String(v).replace(".", ","); // Türkçe Excel ondalık virgül bekler
    return String(v);
  };
  const esc = (s: string) => (/[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const head = columns.map((c) => esc(c.label)).join(";");
  const body = rows.map((r) => columns.map((c) => esc(text(r[c.key], c.format))).join(";"));
  return "﻿" + [head, ...body].join("\n"); // BOM: Excel UTF-8'i doğru açsın
}

// ---------- İkonlar ----------

type IconName = "download" | "sort" | "up" | "down" | "table";

function Icon({ name, className = "size-4" }: { name: IconName; className?: string }) {
  const paths: Record<IconName, ReactNode> = {
    download: <path d="M12 4v11m-5-5 5 5 5-5M4 20h16" />,
    sort: <path d="m8 9 4-4 4 4M8 15l4 4 4-4" />,
    up: <path d="m8 14 4-4 4 4" />,
    down: <path d="m8 10 4 4 4-4" />,
    table: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 10h18M9 10v10" /></>,
  };
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {paths[name]}
    </svg>
  );
}

const inputCls =
  "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 shadow-sm focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 focus:outline-none";

// ---------- Sayfa ----------

export default function ReportsClient({ initialKey }: { initialKey: ReportKey }) {
  const [reportKey, setReportKey] = useState<ReportKey>(initialKey);
  const WAREHOUSES = useWarehouses(); // filtre listeleri veritabanından
  const CATEGORIES = useCategories();
  const report = REPORTS.find((r) => r.key === reportKey)!;
  const [sort, setSort] = useState(report.defaultSort);

  // Filtre değerleri (her rapor kendi kullandıklarını gönderir)
  const [days, setDays] = useState(30);
  const [weeks, setWeeks] = useState(8);
  const [category, setCategory] = useState("");
  const [warehouse, setWarehouse] = useState("");

  const query = useMemo(() => {
    const q = new URLSearchParams();
    if (report.filters.includes("days")) q.set("days", String(days));
    if (report.filters.includes("weeks")) q.set("weeks", String(weeks));
    if (report.filters.includes("category") && category) q.set("category", category);
    if (report.filters.includes("warehouse") && warehouse) q.set("warehouse_id", warehouse);
    return q.toString();
  }, [report, days, weeks, category, warehouse]);

  // Satırlar: rapor veya filtre değişince
  const [data, setData] = useState<{ key: string; rows: Row[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestKey = `${reportKey}?${query}`;
  useEffect(() => {
    let ignore = false;
    async function load() {
      try {
        const rows = await api.get<Row[]>(`/reports/${requestKey}`);
        if (!ignore) {
          setData({ key: requestKey, rows });
          setError(null);
        }
      } catch (e) {
        if (!ignore) setError(e instanceof ApiError ? e.message : "Rapor alınamadı. Backend çalışıyor mu?");
      }
    }
    load();
    return () => {
      ignore = true;
    };
  }, [requestKey]);
  const loading = data?.key !== requestKey && !error;

  // Rapor başlık ve açıklamaları: GET /api/reports
  const [metas, setMetas] = useState<ReportMeta[]>([]);
  useEffect(() => {
    let ignore = false;
    api
      .get<ReportMeta[]>("/reports")
      .then((m) => !ignore && setMetas(m))
      .catch(() => {});
    return () => {
      ignore = true;
    };
  }, []);
  const meta = metas.find((m) => m.key === reportKey);

  const rows = useMemo(() => {
    if (!data || data.key !== requestKey) return [];
    const derived = report.derive ? data.rows.map(report.derive) : data.rows;
    const col = report.columns.find((c) => c.key === sort.key);
    const numeric = col ? NUMERIC.includes(col.format) : false;
    const dir = sort.dir === "asc" ? 1 : -1;
    return [...derived].sort((a, b) => {
      const x = a[sort.key];
      const y = b[sort.key];
      if (numeric) return ((Number.isNaN(num(x)) ? -Infinity : num(x)) - (Number.isNaN(num(y)) ? -Infinity : num(y))) * dir;
      return String(x ?? "").localeCompare(String(y ?? ""), "tr") * dir;
    });
  }, [data, requestKey, report, sort]);

  const summary = useMemo(() => report.summarize(rows), [report, rows]);

  function selectReport(k: ReportKey) {
    setReportKey(k);
    setSort(REPORTS.find((r) => r.key === k)!.defaultSort);
    window.history.replaceState(null, "", `/reports?r=${k}`); // bağlantı paylaşılabilsin
  }

  function toggleSort(key: string) {
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "desc" }));
  }

  const fileBase = `${report.key}_${new Date().toISOString().slice(0, 10)}`;

  function exportCsv() {
    download(`${fileBase}.csv`, toCsv(report.columns, rows), "text/csv;charset=utf-8");
  }

  function exportJson() {
    const payload = {
      report: report.key,
      title: meta?.title,
      filters: Object.fromEntries(new URLSearchParams(query)),
      generatedAt: new Date().toISOString(),
      rows,
    };
    download(`${fileBase}.json`, JSON.stringify(payload, null, 2), "application/json");
  }

  const presetBtn = (active: boolean) =>
    `rounded-md px-3 py-1.5 whitespace-nowrap transition ${active ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800"}`;

  return (
    <main className="min-h-dvh bg-slate-50">
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
        <header>
          <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">Analitik</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">Raporlar ve Dışa Aktarım</h1>
          <p className="mt-1 text-sm text-slate-500">
            Rapor seçin, filtreleyin, CSV veya JSON olarak indirin.
          </p>
        </header>

        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[15rem_1fr]">
          {/* Rapor seçimi: mobilde yatay kaydırmalı, masaüstünde dikey liste */}
          <nav aria-label="Raporlar" className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0 lg:overflow-visible">
            <ul className="flex w-max gap-2 sm:w-auto lg:sticky lg:top-20 lg:flex-col">
              {REPORTS.map((r) => {
                const active = r.key === reportKey;
                return (
                  <li key={r.key}>
                    <button
                      type="button"
                      onClick={() => selectReport(r.key)}
                      className={`flex w-full items-center gap-3 rounded-xl border px-3 py-2 text-left text-sm whitespace-nowrap transition lg:py-3 ${
                        active ? "border-slate-900 bg-slate-900 text-white shadow-sm" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      <Icon name="table" className={`hidden size-4 shrink-0 lg:block ${active ? "text-slate-300" : "text-slate-400"}`} />
                      <span className="font-medium">{r.short}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>

          <div className="min-w-0 space-y-6">
            {/* Filtreler */}
            {report.filters.length > 0 && (
              <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:flex-wrap sm:items-end sm:p-5">
                {report.filters.includes("days") && (
                  <div>
                    <span className="mb-1 block text-xs font-medium text-slate-600">Dönem</span>
                    <div className="inline-flex rounded-lg bg-slate-100 p-1 text-xs font-medium">
                      {[7, 30, 90].map((d) => (
                        <button key={d} type="button" onClick={() => setDays(d)} className={presetBtn(days === d)}>
                          Son {d} gün
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {report.filters.includes("weeks") && (
                  <div>
                    <span className="mb-1 block text-xs font-medium text-slate-600">Hafta sayısı</span>
                    <div className="inline-flex rounded-lg bg-slate-100 p-1 text-xs font-medium">
                      {[4, 8, 12].map((w) => (
                        <button key={w} type="button" onClick={() => setWeeks(w)} className={presetBtn(weeks === w)}>
                          {w} hafta
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {report.filters.includes("category") && (
                  <label className="block sm:w-48">
                    <span className="mb-1 block text-xs font-medium text-slate-600">Kategori</span>
                    <select value={category} onChange={(e) => setCategory(e.target.value)} className={inputCls}>
                      <option value="">Tümü</option>
                      {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
                    </select>
                  </label>
                )}
                {report.filters.includes("warehouse") && (
                  <label className="block sm:w-48">
                    <span className="mb-1 block text-xs font-medium text-slate-600">Depo</span>
                    <select value={warehouse} onChange={(e) => setWarehouse(e.target.value)} className={inputCls}>
                      <option value="">Tüm depolar</option>
                      {WAREHOUSES.map((w) => (
                        <option key={w.id} value={w.id}>{w.name}</option>
                      ))}
                    </select>
                  </label>
                )}
              </section>
            )}

            {/* Rapor */}
            <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="flex flex-col gap-4 border-b border-slate-100 p-4 sm:p-5 md:flex-row md:items-start md:justify-between">
                <div className="min-w-0">
                  <h2 className="text-lg font-semibold text-slate-900">{meta?.title ?? report.short}</h2>
                  <p className="mt-1 max-w-2xl text-sm text-slate-500">{meta?.description ?? ""}</p>
                  <p className="mt-2 text-xs text-slate-500">{loading ? "Yükleniyor…" : `${rows.length} satır`}</p>
                </div>
                <div className="grid shrink-0 grid-cols-2 gap-2 md:flex">
                  <button type="button" onClick={exportCsv} disabled={!rows.length} className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40">
                    <Icon name="download" /> CSV
                  </button>
                  <button type="button" onClick={exportJson} disabled={!rows.length} className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40">
                    <Icon name="download" /> JSON
                  </button>
                </div>
              </div>

              {/* Özet */}
              <dl className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-3 sm:p-5">
                {summary.map((s) => (
                  <div key={s.label} className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3 sm:block">
                    <dt className="text-xs text-slate-500">{s.label}</dt>
                    <dd className="text-base font-semibold text-slate-900 tabular-nums sm:mt-1 sm:text-xl">{s.value}</dd>
                  </div>
                ))}
              </dl>

              {error ? (
                <p className="mx-4 mb-6 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 sm:mx-5">{error}</p>
              ) : loading ? (
                <p className="px-4 pt-4 pb-12 text-center text-sm text-slate-500">Yükleniyor…</p>
              ) : rows.length === 0 ? (
                <p className="px-4 pt-4 pb-12 text-center text-sm text-slate-500">Bu filtrelerle rapora giren kayıt yok.</p>
              ) : (
                <>
                  {/* Mobil: kartlar */}
                  <div className="border-t border-slate-100 md:hidden">
                    <div className="flex items-center gap-2 px-4 py-2 text-xs text-slate-500">
                      <span>Sırala:</span>
                      <select
                        value={`${sort.key}:${sort.dir}`}
                        onChange={(e) => {
                          const [key, dir] = e.target.value.split(":");
                          setSort({ key, dir: dir as "asc" | "desc" });
                        }}
                        className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs"
                      >
                        {report.columns
                          .filter((c) => c.format !== "mono" && c.format !== "warehouses")
                          .flatMap((c) => [
                            <option key={`${c.key}:desc`} value={`${c.key}:desc`}>{c.label} ↓</option>,
                            <option key={`${c.key}:asc`} value={`${c.key}:asc`}>{c.label} ↑</option>,
                          ])}
                      </select>
                    </div>
                    <ul className="divide-y divide-slate-100">
                      {rows.map((r, i) => {
                        const [first, second, ...rest] = report.columns;
                        const twoLine = first.format === "mono";
                        const detailCols = twoLine ? rest : [second, ...rest];
                        const badgeCol = detailCols.find((c) => c.format === "badge");
                        return (
                          <li key={i} className="px-4 py-3">
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                {twoLine ? (
                                  <>
                                    <p className="truncate text-sm font-medium text-slate-900">{String(r[second.key])}</p>
                                    <p className="font-mono text-xs text-slate-500">{String(r[first.key])}</p>
                                  </>
                                ) : (
                                  <p className="text-sm font-medium text-slate-900">{formatCell(r[first.key], first.format)}</p>
                                )}
                              </div>
                              {badgeCol && formatCell(r[badgeCol.key], "badge")}
                            </div>
                            <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5">
                              {detailCols
                                .filter((c) => c.format !== "badge")
                                .map((c) => (
                                  <div key={c.key} className={c.format === "share" || c.format === "warehouses" ? "col-span-2" : "flex items-baseline justify-between gap-2"}>
                                    <dt className="text-[11px] text-slate-500">{c.label}</dt>
                                    <dd className="text-xs font-medium text-slate-800 tabular-nums">{formatCell(r[c.key], c.format)}</dd>
                                  </div>
                                ))}
                            </dl>
                          </li>
                        );
                      })}
                    </ul>
                  </div>

                  {/* Tablet/Masaüstü: tablo */}
                  <div className="hidden overflow-x-auto border-t border-slate-100 md:block">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-50 text-xs font-medium text-slate-500">
                        <tr>
                          {report.columns.map((c) => {
                            const active = sort.key === c.key;
                            return (
                              <th key={c.key} className={`px-4 py-3 first:pl-5 last:pr-5 ${c.align === "right" ? "text-right" : "text-left"} ${hideCls(c)}`}>
                                <button
                                  type="button"
                                  onClick={() => toggleSort(c.key)}
                                  className={`inline-flex items-center gap-1 whitespace-nowrap hover:text-slate-900 ${active ? "text-slate-900" : ""} ${c.align === "right" ? "flex-row-reverse" : ""}`}
                                >
                                  {c.label}
                                  <Icon name={active ? (sort.dir === "asc" ? "up" : "down") : "sort"} className={`size-3.5 ${active ? "" : "opacity-40"}`} />
                                </button>
                              </th>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {rows.map((r, i) => (
                          <tr key={i} className="hover:bg-slate-50">
                            {report.columns.map((c, ci) => (
                              <td
                                key={c.key}
                                className={`px-4 py-3 first:pl-5 last:pr-5 ${c.align === "right" ? "text-right tabular-nums" : ""} ${
                                  ci === 0 || (ci === 1 && report.columns[0].format === "mono") ? "font-medium text-slate-900" : "text-slate-600"
                                } ${c.format === "share" ? "w-48" : ""} ${hideCls(c)}`}
                              >
                                {formatCell(r[c.key], c.format)}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </section>
          </div>
        </div>
      </div>
    </main>
  );
}

