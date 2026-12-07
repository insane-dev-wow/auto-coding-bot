const { stripCodeFences, extractBalancedObjects, parseJsonCandidate } = require("@remote-typist/code-generator");
const { DELIVERABLES, emptyPackage } = require("./deliverables");
const { ensureNarrationBeats, normalizeBeats } = require("./narration-beats");

function extractArchitectureJson(text) {
  const trimmed = stripCodeFences(text);
  try {
    return parseJsonCandidate(trimmed);
  } catch (_) { /* fall through */ }

  const candidates = extractBalancedObjects(trimmed);
  let lastErr = null;
  for (const raw of candidates) {
    try {
      const parsed = parseJsonCandidate(raw);
      if (parsed && typeof parsed === "object" && (parsed.umlHighLevel || parsed.architectureOverview)) {
        return parsed;
      }
    } catch (err) {
      lastErr = err;
    }
  }
  for (const raw of candidates.slice().reverse()) {
    try {
      return parseJsonCandidate(raw);
    } catch (err) {
      lastErr = err;
    }
  }
  const preview = trimmed.slice(0, 240).replace(/\s+/g, " ");
  throw new Error(`Architecture LLM did not return JSON${lastErr ? ` (${lastErr.message})` : ""}: ${preview}`);
}

function normalizeQa(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const question = String(item.question || item.q || "").trim();
      const answer = String(item.answer || item.a || "").trim();
      if (!question || !answer) return null;
      return { question, answer };
    })
    .filter(Boolean)
    .slice(0, 10);
}

function normalizeWhiteboard(value) {
  if (!Array.isArray(value)) return [];
  return value.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 16);
}

function coercePackage(raw) {
  const pack = emptyPackage();
  const src = raw && typeof raw === "object" ? raw : {};
  for (const item of DELIVERABLES) {
    if (item.key === "interviewQa") {
      pack.interviewQa = normalizeQa(src.interviewQa);
      continue;
    }
    const v = src[item.key];
    pack[item.key] = typeof v === "string" ? v.trim() : v == null ? null : String(v);
  }
  pack.whiteboardBoxes = normalizeWhiteboard(src.whiteboardBoxes);
  pack.narrationBeats = normalizeBeats(src.narrationBeats);
  return ensureNarrationBeats(pack);
}

module.exports = {
  extractArchitectureJson,
  coercePackage,
  normalizeQa,
  normalizeWhiteboard,
};
