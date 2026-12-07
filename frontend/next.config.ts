import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // /api/* isteklerini sunucu tarafında backend'e ilet (API_URL tarayıcıya gönderilmez)
  async rewrites() {
    const apiUrl = process.env.API_URL;
    if (!apiUrl) throw new Error("API_URL tanımlı değil (frontend/.env veya Vercel ortam değişkenleri)");
    return [{ source: "/api/:path*", destination: `${apiUrl.replace(/\/$/, "")}/:path*` }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
