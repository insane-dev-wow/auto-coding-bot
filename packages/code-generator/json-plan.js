function stripCodeFences(text) {
  let s = String(text || "").trim();
  const fenced = s.match(/```(?:json|JSON)?\s*([\s\S]*?)```/);
  if (fenced) s = fenced[1].trim();
  return s;
}

function extractBalancedObjects(text) {
  const out = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escape = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === "\"") inString = false;
      continue;
    }
    if (ch === "\"") {
      inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        out.push(text.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return out;
}

function repairLooseJson(raw) {
  let s = String(raw || "");
  s = s.replace(/:\s*'((?:\\'|[^'])*)'/g, (_, inner) => `: ${JSON.stringify(inner.replace(/\\'/g, "'"))}`);
  s = s.replace(/,\s*([}\]])/g, "$1");
  return s;
}

function parseJsonCandidate(raw) {
  const attempts = [String(raw || ""), repairLooseJson(raw)];
  let lastErr = null;
  for (const attempt of attempts) {
    try {
      return JSON.parse(attempt);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("JSON parse failed");
}

function extractJson(text) {
  const trimmed = stripCodeFences(text);
  try {
    return parseJsonCandidate(trimmed);
  } catch (_) { /* try balanced objects below */ }

  const candidates = extractBalancedObjects(trimmed);
  let lastErr = null;
  for (const raw of candidates) {
    try {
      const parsed = parseJsonCandidate(raw);
      if (parsed && typeof parsed === "object" && Array.isArray(parsed.steps)) return parsed;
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
  throw new Error(`LLM did not return JSON${lastErr ? ` (${lastErr.message})` : ""}: ${preview}`);
}

module.exports = {
  stripCodeFences,
  extractBalancedObjects,
  repairLooseJson,
  parseJsonCandidate,
  extractJson,
};
