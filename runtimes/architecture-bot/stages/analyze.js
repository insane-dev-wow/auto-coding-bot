/*
 * STEP 2–3: LLM package.
 * options.mode === "simple" → tiny prompt / one diagram (token-saving test).
 */
const {
  buildChatPayload,
  chatText,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
} = require("@remote-typist/code-generator");
const { buildUserPrompt, systemPromptFor } = require("../prompts");
const { extractArchitectureJson, coercePackage } = require("../parse-package");

async function analyze(ctx) {
  const {
    problem,
    options = {},
    apiKey,
    baseUrl = DEFAULT_BASE_URL,
    model = DEFAULT_MODEL,
  } = ctx;
  if (!apiKey) throw new Error("LLM API key is required for architecture analysis");

  const simple = options.mode === "simple";
  const systemPrompt = systemPromptFor(options);
  const url = String(baseUrl).replace(/\/$/, "");
  const payload = buildChatPayload(url, model, [
    { role: "system", content: systemPrompt },
    { role: "user", content: buildUserPrompt(problem, options) },
  ]);
  if (simple) {
    // Keep the reply small for smoke tests.
    payload.max_tokens = Math.min(Number(payload.max_tokens) || 2048, 2048);
  }

  const once = async (messages) => (await chatText(url, apiKey, payload, messages)).text;
  let content = await once(payload.messages);
  let raw;
  try {
    raw = extractArchitectureJson(content);
  } catch (err) {
    content = await once([
      { role: "system", content: systemPrompt },
      { role: "user", content: buildUserPrompt(problem, options) },
      { role: "assistant", content: String(content || "").slice(0, simple ? 3000 : 8000) },
      {
        role: "user",
        content: `Your previous reply was not valid strict JSON (${err.message}). Reply again with ONLY one JSON object matching the required shape. Double quotes only.`,
      },
    ]);
    raw = extractArchitectureJson(content);
  }

  const pack = coercePackage(raw);
  if (simple && !pack.interviewNarration && pack.summary) {
    pack.interviewNarration = pack.summary;
  }
  return pack;
}

module.exports = { analyze };
