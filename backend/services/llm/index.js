// LLM sağlayıcı seçimi: .env'deki LLM_PROVIDER (gemini | anthropic)
// Her sağlayıcı aynı arayüzü sunar:
//   model: string
//   ready(): string | null                         → hazır değilse hata mesajı
//   generate({ system, messages, jsonSchema })     → { text, inputTokens, outputTokens, stop }
//     messages: [{ role: "user" | "assistant", content: string }]
//     stop: "ok" | "refusal" | "max_tokens"
const PROVIDERS = {
  gemini: () => require("./gemini"),
  anthropic: () => require("./anthropic"),
};

const name = (process.env.LLM_PROVIDER || "gemini").toLowerCase();
if (!PROVIDERS[name]) throw new Error(`LLM_PROVIDER geçersiz: ${name} (gemini | anthropic)`);

module.exports = { name, ...PROVIDERS[name]() };
