/*
 * Guideline ledger for review sessions (friend PC, outside the reviewed repo).
 */
const fs = require("fs");
const path = require("path");

function sessionDir(baseDir, jobId) {
  return path.join(baseDir, "review-sessions", String(jobId));
}

function guidelinesPath(baseDir, jobId) {
  return path.join(sessionDir(baseDir, jobId), "guidelines.json");
}

function emptyLedger() {
  return { active: "", history: [] };
}

function loadGuidelines(baseDir, jobId) {
  const file = guidelinesPath(baseDir, jobId);
  if (!fs.existsSync(file)) return emptyLedger();
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return {
      active: typeof raw.active === "string" ? raw.active : "",
      history: Array.isArray(raw.history) ? raw.history : [],
    };
  } catch (_) {
    return emptyLedger();
  }
}

function saveGuidelines(baseDir, jobId, ledger) {
  const dir = sessionDir(baseDir, jobId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(guidelinesPath(baseDir, jobId), JSON.stringify(ledger, null, 2), "utf8");
}

/**
 * Replace active guidelines. Returns { ledger, eventType }.
 */
function replaceGuidelines(baseDir, jobId, text) {
  const ledger = loadGuidelines(baseDir, jobId);
  if (ledger.active) {
    ledger.history.push({
      text: ledger.active,
      at: new Date().toISOString(),
      superseded: true,
    });
  }
  ledger.active = String(text || "");
  saveGuidelines(baseDir, jobId, ledger);
  return { ledger, eventType: "guideline.replaced" };
}

/**
 * Append a clause. Ambiguous updates are treated as append.
 * If the new clause contradicts an earlier clause (simple negation heuristic),
 * move only that earlier clause to history.
 */
function appendGuidelines(baseDir, jobId, text, { ambiguous = false } = {}) {
  const ledger = loadGuidelines(baseDir, jobId);
  const clause = String(text || "").trim();
  if (!clause) {
    return { ledger, eventType: "guideline.appended" };
  }

  const labeled = ambiguous ? `[ambiguous append] ${clause}` : clause;
  const activeParts = ledger.active
    ? ledger.active.split(/\n+/).map((s) => s.trim()).filter(Boolean)
    : [];

  const contradiction = activeParts.find((part) => looksLikeContradiction(part, clause));
  if (contradiction) {
    ledger.history.push({
      text: contradiction,
      at: new Date().toISOString(),
      superseded: true,
      reason: "contradicted by append",
    });
    const remaining = activeParts.filter((part) => part !== contradiction);
    remaining.push(labeled);
    ledger.active = remaining.join("\n");
  } else {
    activeParts.push(labeled);
    ledger.active = activeParts.join("\n");
  }

  ledger.history.push({
    text: labeled,
    at: new Date().toISOString(),
    append: true,
    ambiguous: Boolean(ambiguous),
  });
  saveGuidelines(baseDir, jobId, ledger);
  return { ledger, eventType: "guideline.appended" };
}

function looksLikeContradiction(earlier, newer) {
  const a = earlier.toLowerCase();
  const b = newer.toLowerCase();
  if (a === b) return false;
  const neg = /^(do not|don't|never|avoid)\b/;
  if (neg.test(a) && !neg.test(b) && b.includes(a.replace(neg, "").trim().slice(0, 24))) return true;
  if (neg.test(b) && !neg.test(a) && a.includes(b.replace(neg, "").trim().slice(0, 24))) return true;
  return false;
}

module.exports = {
  sessionDir,
  guidelinesPath,
  loadGuidelines,
  saveGuidelines,
  replaceGuidelines,
  appendGuidelines,
  emptyLedger,
};
