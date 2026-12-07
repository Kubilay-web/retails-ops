"use client";

import { Toaster } from "react-hot-toast";

// Tüm sayfalardaki bildirimler (react-hot-toast)
export default function Providers() {
  return (
    <Toaster
      position="bottom-right"
      toastOptions={{
        duration: 4500,
        className: "!text-sm !text-slate-800 !rounded-xl !shadow-lg",
        success: { iconTheme: { primary: "#059669", secondary: "#fff" } },
      }}
    />
  );
}
