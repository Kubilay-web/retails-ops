// Raporlar (/reports?r=weekly-sales)
// Server component: URL'deki rapor anahtarını okur, etkileşimli kısmı ReportsClient'a bırakır.
import type { Metadata } from "next";
import ReportsClient, { type ReportKey } from "./ReportsClient";

export const metadata: Metadata = { title: "Raporlar" };

const KEYS: ReportKey[] = ["stock-on-hand", "critical-stock", "category-performance", "turnover", "weekly-sales", "triage-quality"];

export default async function ReportsPage(props: PageProps<"/reports">) {
  const { r } = await props.searchParams;
  const initialKey = KEYS.find((k) => k === r) ?? "turnover";
  return <ReportsClient key={initialKey} initialKey={initialKey} />;
}
