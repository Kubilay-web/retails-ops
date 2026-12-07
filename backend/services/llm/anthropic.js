// Anthropic Claude (@anthropic-ai/sdk). Kredi gerekir: platform.claude.com → Billing
const Anthropic = require("@anthropic-ai/sdk");

const model = process.env.LLM_MODEL || "claude-opus-5-5";
const client = process.env.ANTHROPIC_API_KEY ? new Anthropic() : null; // anahtarı ANTHROPIC_API_KEY'den okur

function ready() {
  return client ? null : "ANTHROPIC_API_KEY tanımlı değil (backend/.env)";
}

async function generate({ system, messages, jsonSchema }) {
  const res = await client.beta.messages.create({
    model,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default", // güvenlik gerekçesiyle reddedilirse API başka modelle tekrar dener
    output_config: { effort: "low", format: { type: "json_schema", schema: jsonSchema } },
    system,
    messages,
  });
  return {
    text: res.content.filter((b) => b.type === "text").map((b) => b.text).join(""),
    inputTokens: res.usage.input_tokens,
    outputTokens: res.usage.output_tokens,
    stop: res.stop_reason === "refusal" ? "refusal" : res.stop_reason === "max_tokens" ? "max_tokens" : "ok",
  };
}

function describeError(err) {
  if (!(err instanceof Anthropic.APIError)) return null;
  if (err instanceof Anthropic.AuthenticationError) return "ANTHROPIC_API_KEY geçersiz";
  if (err instanceof Anthropic.RateLimitError) return "Hız sınırı aşıldı, biraz sonra tekrar deneyin";
  if (/credit balance/i.test(err.message)) return "Anthropic hesabında kredi yok (platform.claude.com → Billing)";
  return `Claude hatası (${err.status ?? "bağlantı"}): ${err.message.slice(0, 200)}`;
}

module.exports = { model, ready, generate, describeError };
