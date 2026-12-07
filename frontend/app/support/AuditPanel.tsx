"use client";

// LLM denetim kaydı (prompt_runs) ve otomasyon webhook olayları (webhook_events)
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

type Run = {
  id: number;
  ticket_id: number | null;
  subject: string | null;
  prompt_version: string;
  model_name: string;
  validation_status: "valid" | "retried_valid" | "failed";
  retry_count: number;
  latency_ms: number | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  raw_response: string;
  created_at: string;
};
type WebhookEvent = { id: number; direction: "in" | "out"; event_type: string; status: string; status_code: number | null; error: string | null; payload: unknown; created_at: string };

const STATUS_CLS: Record<string, string> = {
  valid: "bg-emerald-100 text-emerald-700",
  retried_valid: "bg-amber-100 text-amber-700",
  failed: "bg-red-100 text-red-700",
  delivered: "bg-emerald-100 text-emerald-700",
  accepted: "bg-emerald-100 text-emerald-700",
  skipped: "bg-slate-100 text-slate-600",
  rejected: "bg-red-100 text-red-700",
};
const fmt = (iso: string) => new Date(iso).toLocaleString("tr-TR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

export default function AuditPanel() {
  const [tab, setTab] = useState<"runs" | "webhooks">("runs");
  const [status, setStatus] = useState("");
  const [runs, setRuns] = useState<Run[]>([]);
  const [events, setEvents] = useState<WebhookEvent[]>([]);
  const [open, setOpen] = useState<number | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let ignore = false;
    const req =
      tab === "runs"
        ? api.get<Run[]>(`/prompt-runs?limit=50${status ? `&status=${status}` : ""}`).then((r) => !ignore && setRuns(r))
        : api.get<WebhookEvent[]>("/webhooks/events?limit=50").then((e) => !ignore && setEvents(e));
    req.catch(() => {});
    return () => {
      ignore = true;
    };
  }, [tab, status, version]);

  const btn = (active: boolean) => `rounded-md px-3 py-1.5 text-xs font-medium ${active ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800"}`;

  return (
    <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Denetim kaydı</h2>
          <p className="text-sm text-slate-500">Her LLM çağrısının ham yanıtı, doğrulama sonucu ve maliyeti; gelen/giden webhook&apos;lar</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg bg-slate-100 p-1">
            <button type="button" className={btn(tab === "runs")} onClick={() => setTab("runs")}>LLM çağrıları</button>
            <button type="button" className={btn(tab === "webhooks")} onClick={() => setTab("webhooks")}>Webhook olayları</button>
          </div>
          {tab === "runs" && (
            <select value={status} onChange={(e) => setStatus(e.target.value)} className="rounded-lg border border-slate-200 px-2 py-1.5 text-xs">
              <option value="">Tüm sonuçlar</option>
              <option value="valid">Geçerli</option>
              <option value="retried_valid">Tekrarla geçerli</option>
              <option value="failed">Başarısız</option>
            </select>
          )}
          <button type="button" onClick={() => setVersion((v) => v + 1)} className="rounded-lg border border-slate-200 px-2 py-1.5 text-xs text-slate-600 hover:bg-slate-50">
            Yenile
          </button>
        </div>
      </div>

      {tab === "runs" ? (
        <ul className="max-h-[32rem] divide-y divide-slate-100 overflow-y-auto">
          {runs.length === 0 && <li className="px-6 py-8 text-center text-sm text-slate-500">Kayıt yok.</li>}
          {runs.map((r) => (
            <li key={r.id} className="px-4 py-3 sm:px-6">
              <button type="button" onClick={() => setOpen(open === r.id ? null : r.id)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-left text-sm">
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_CLS[r.validation_status]}`}>{r.validation_status}</span>
                <span className="font-medium text-slate-900">TRJ-{r.ticket_id}</span>
                <span className="min-w-0 flex-1 truncate text-slate-500">{r.subject}</span>
                <span className="text-xs text-slate-500 tabular-nums">
                  {r.model_name} · {r.prompt_version} · {r.latency_ms ?? "—"} ms · {(r.prompt_tokens ?? 0) + (r.completion_tokens ?? 0)} token
                  {r.retry_count ? ` · ${r.retry_count} tekrar` : ""} · {fmt(r.created_at)}
                </span>
              </button>
              {open === r.id && (
                <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-slate-950 p-3 text-[11px] leading-relaxed text-slate-200">
                  {(() => {
                    try {
                      return JSON.stringify(JSON.parse(r.raw_response), null, 2);
                    } catch {
                      return r.raw_response;
                    }
                  })()}
                </pre>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <ul className="max-h-[32rem] divide-y divide-slate-100 overflow-y-auto">
          {events.length === 0 && <li className="px-6 py-8 text-center text-sm text-slate-500">Henüz webhook olayı yok.</li>}
          {events.map((e) => (
            <li key={e.id} className="px-4 py-3 sm:px-6">
              <button type="button" onClick={() => setOpen(open === -e.id ? null : -e.id)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-left text-sm">
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_CLS[e.status] ?? "bg-slate-100"}`}>{e.status}</span>
                <span className="font-medium text-slate-900">{e.direction === "in" ? "← gelen" : "→ giden"} · {e.event_type}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-slate-500">{e.error ?? ""}</span>
                <span className="text-xs text-slate-500">{fmt(e.created_at)}</span>
              </button>
              {open === -e.id && (
                <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-slate-950 p-3 text-[11px] text-slate-200">{JSON.stringify(e.payload, null, 2)}</pre>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
