// Backend'e istek atmak için küçük yardımcı.
// İstekler aynı alan adındaki /api'ye gider; next.config.ts bunları sunucu tarafında API_URL'deki backend'e iletir.
// Böylece backend adresi tarayıcıya hiç gönderilmez.
//
// Kullanım:
//   const products = await api.get<Product[]>("/products");
//   await api.post("/stock-movements", { product_id: 1, movement_type: "in", quantity: 5 });
//
// CSRF: backend (csurf) POST/PATCH/DELETE isteklerinde X-CSRF-Token başlığı ister.
// Token GET /csrf-token'dan bir kez alınır ve saklanır; süresi dolmuşsa (403) yenilenip istek bir kez tekrarlanır.

// Sunucuda (server component) doğrudan API_URL, tarayıcıda proxy üzerinden /api.
const BASE_URL = typeof window === "undefined" ? process.env.API_URL : "/api";

export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: unknown) {
    super(message);
  }
}

let csrfToken: Promise<string> | null = null;

function getCsrfToken(refresh = false): Promise<string> {
  if (!csrfToken || refresh) {
    csrfToken = fetch(`${BASE_URL}/csrf-token`, { credentials: "include", cache: "no-store" })
      .then((r) => r.json())
      .then((b: { csrfToken: string }) => b.csrfToken)
      .catch((e) => {
        csrfToken = null; // bir dahaki istekte tekrar dene
        throw e;
      });
  }
  return csrfToken;
}

async function request<T>(path: string, init?: RequestInit, retried = false): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const needsCsrf = method !== "GET" && method !== "HEAD";
  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(needsCsrf ? { "X-CSRF-Token": await getCsrfToken() } : {}),
      ...init?.headers,
    },
    credentials: "include",
    cache: "no-store",
  });
  const body = await res.json().catch(() => null);
  if (res.status === 403 && body?.code === "EBADCSRFTOKEN" && !retried) {
    await getCsrfToken(true);
    return request<T>(path, init, true);
  }
  if (!res.ok) throw new ApiError(res.status, body?.error ?? res.statusText, body);
  return body as T;
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, data?: unknown) => request<T>(path, { method: "POST", body: JSON.stringify(data) }),
  patch: <T>(path: string, data?: unknown) => request<T>(path, { method: "PATCH", body: JSON.stringify(data) }),
  delete: <T>(path: string) => request<T>(path, { method: "DELETE" }),
};
