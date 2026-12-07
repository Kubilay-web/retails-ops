// Google Gemini (@google/genai). Ücretsiz katman: aistudio.google.com
const { GoogleGenAI, ApiError } = require("@google/genai");

const model = process.env.LLM_MODEL || "gemini-3.5-flash-lite";
const ai = process.env.GEMINI_API_KEY ? new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }) : null;

function ready() {
  return ai ? null : "GEMINI_API_KEY tanımlı değil (backend/.env)";
}

// Geçici hatalar (yoğunluk 503, hız sınırı 429, sunucu 500): artan beklemeyle tekrar dene.
// Bu, JSON doğrulama tekrarından ayrıdır: burada istek hiç cevap alamamıştır.
const TRANSIENT = new Set([429, 500, 503]);
async function withBackoff(fn, delays = [1000, 3000, 7000]) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof ApiError) || !TRANSIENT.has(err.status) || i >= delays.length) throw err;
      await new Promise((r) => setTimeout(r, delays[i]));
    }
  }
}

async function generate({ system, messages, jsonSchema }) {
  const res = await withBackoff(() => ai.models.generateContent({
    model,
    // Gemini'de asistan rolünün adı "model"
    contents: messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
    config: {
      systemInstruction: system,
      responseMimeType: "application/json",
      responseJsonSchema: jsonSchema, // yanıt bu şemaya uygun JSON olur
      maxOutputTokens: 8192,
    },
  }));
  const reason = res.candidates?.[0]?.finishReason;
  const u = res.usageMetadata ?? {};
  return {
    text: res.text ?? "",
    inputTokens: u.promptTokenCount ?? 0,
    outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
    stop: reason === "MAX_TOKENS" ? "max_tokens" : reason === "SAFETY" || res.promptFeedback?.blockReason ? "refusal" : "ok",
  };
}

// Kontrolcü hatayı kullanıcıya anlaşılır bir mesaja çevirmek için kullanır
function describeError(err) {
  if (!(err instanceof ApiError)) return null;
  if (err.status === 429) return "Gemini ücretsiz katman sınırı aşıldı, biraz sonra tekrar deneyin";
  if (err.status === 503) return "Gemini şu an yoğun, biraz sonra tekrar deneyin";
  if (err.status === 400 && /API key/i.test(err.message)) return "GEMINI_API_KEY geçersiz";
  return `Gemini hatası (${err.status}): ${err.message.slice(0, 200)}`;
}

module.exports = { model, ready, generate, describeError };
