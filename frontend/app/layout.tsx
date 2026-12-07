import type { Metadata } from "next";
import Nav from "@/components/Nav";
import Providers from "@/components/Providers";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Retail Ops · Stok, Sipariş ve LLM Triyaj", template: "%s · Retail Ops" },
  description: "PostgreSQL + Node.js + Next.js ile perakende stok/sipariş yönetimi, SQL raporları ve LLM destekli destek triyajı.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="tr">
      <body className="bg-slate-50 antialiased">
        <Nav />
        {children}
        <Providers />
      </body>
    </html>
  );
}
