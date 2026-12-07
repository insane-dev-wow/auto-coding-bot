/*
 * Interview narration as cue-card beats (not one wall of text).
 * One beat ≈ 12–25s of speech: one logic / one box / one question.
 */

const PHASES = Object.freeze([
  "clarify",
  "requirements",
  "capacity",
  "high-level",
  "sequence",
  "data",
  "api",
  "scale",
  "tradeoffs",
  "qa",
  "summary",
]);

const DIAGRAM_ALIASES = Object.freeze({
  "high-level": "high-level",
  highlevel: "high-level",
  hl: "high-level",
  architecture: "high-level",
  sequence: "sequence",
  seq: "sequence",
  flow: "sequence",
  er: "er",
  entity: "er",
  database: "er",
  db: "er",
  deployment: "deployment",
  deploy: "deployment",
});

function normalizePhase(value) {
  const raw = String(value || "").trim().toLowerCase();
  if (!raw) return "high-level";
  if (PHASES.includes(raw)) return raw;
  if (raw.includes("clarif")) return "clarify";
  if (raw.includes("require")) return "requirements";
  if (raw.includes("capac") || raw.includes("estimat")) return "capacity";
  if (raw.includes("sequen") || raw.includes("flow")) return "sequence";
  if (raw.includes("data") || raw.includes("er") || raw.includes("schema")) return "data";
  if (raw.includes("api")) return "api";
  if (raw.includes("scale") || raw.includes("reliab")) return "scale";
  if (raw.includes("trade")) return "tradeoffs";
  if (raw.includes("qa") || raw.includes("question")) return "qa";
  if (raw.includes("summar")) return "summary";
  if (raw.includes("high") || raw.includes("overview") || raw.includes("arch")) return "high-level";
  return "high-level";
}

function normalizeDiagram(value) {
  if (value == null || value === "") return null;
  const key = String(value).trim().toLowerCase().replace(/\s+/g, "-");
  return DIAGRAM_ALIASES[key] || DIAGRAM_ALIASES[key.replace(/_/g, "-")] || null;
}

function slugId(prefix, index, speak) {
  const base = String(speak || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 28);
  return `${prefix || "beat"}-${index + 1}${base ? `-${base}` : ""}`;
}

/**
 * @param {unknown} value
 * @returns {Array<{
 *   id: string,
 *   phase: string,
 *   section: string,
 *   speak: string,
 *   ask: string|null,
 *   pointTo: string|null,
 *   diagram: string|null,
 *   seconds: number,
 * }>}
 */
function normalizeBeats(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  value.forEach((item, index) => {
    if (!item || typeof item !== "object") return;
    const speak = String(item.speak || item.text || item.line || "").trim();
    if (!speak) return;
    const askRaw = item.ask != null ? String(item.ask).trim() : "";
    const pointRaw = item.pointTo != null
      ? String(item.pointTo).trim()
      : item.point != null
        ? String(item.point).trim()
        : "";
    let seconds = Number(item.seconds);
    if (!Number.isFinite(seconds) || seconds <= 0) seconds = 18;
    seconds = Math.max(8, Math.min(45, Math.round(seconds)));
    const phase = normalizePhase(item.phase || item.section);
    const section = String(item.section || phase).trim() || phase;
    const id = String(item.id || "").trim() || slugId(phase, index, speak);
    out.push({
      id,
      phase,
      section,
      speak,
      ask: askRaw || null,
      pointTo: pointRaw || null,
      diagram: normalizeDiagram(item.diagram),
      seconds,
    });
  });
  return out.slice(0, 48);
}

/** Join beats into a single script (legacy deliverable 13 / copy). */
function beatsToScript(beats) {
  if (!Array.isArray(beats) || !beats.length) return "";
  return beats
    .map((b) => {
      const bits = [b.speak];
      if (b.ask) bits.push(`(Ask: ${b.ask})`);
      if (b.pointTo) bits.push(`[Point to: ${b.pointTo}${b.diagram ? ` on ${b.diagram}` : ""}]`);
      return bits.join(" ");
    })
    .join("\n\n");
}

/**
 * If the model only returned a long interviewNarration string, split into rough beats.
 */
function synthesizeBeatsFromScript(script) {
  const text = String(script || "").trim();
  if (!text) return [];
  const chunks = text
    .split(/\n{2,}|(?<=[.!?])\s+(?=[A-Z\[])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 12);
  const source = chunks.length ? chunks : [text];
  return normalizeBeats(
    source.slice(0, 24).map((speak, index) => {
      const pointMatch = speak.match(/\[Point to:\s*([^\]]+)\]/i);
      let pointTo = null;
      let diagram = null;
      let cleaned = speak;
      if (pointMatch) {
        const inner = pointMatch[1].trim();
        const onMatch = inner.match(/^(.+?)\s+on\s+(.+)$/i);
        if (onMatch) {
          pointTo = onMatch[1].trim();
          diagram = onMatch[2].trim();
        } else {
          pointTo = inner;
        }
        cleaned = speak.replace(pointMatch[0], "").trim();
      }
      const askMatch = cleaned.match(/\((?:Ask|Question):\s*([^)]+)\)/i);
      let ask = null;
      if (askMatch) {
        ask = askMatch[1].trim();
        cleaned = cleaned.replace(askMatch[0], "").trim();
      }
      return {
        id: `synth-${index + 1}`,
        phase: index < 2 ? "clarify" : index < 5 ? "high-level" : "sequence",
        section: index < 2 ? "Clarifications" : "Walkthrough",
        speak: cleaned || speak,
        ask,
        pointTo,
        diagram,
        seconds: 18,
      };
    })
  );
}

/**
 * Ensure package has narrationBeats and a joined interviewNarration string.
 */
function ensureNarrationBeats(pack) {
  const next = pack && typeof pack === "object" ? pack : {};
  let beats = normalizeBeats(next.narrationBeats);
  if (!beats.length) {
    beats = synthesizeBeatsFromScript(next.interviewNarration || next.summary || "");
  }
  next.narrationBeats = beats;
  if (beats.length) {
    const joined = beatsToScript(beats);
    if (!next.interviewNarration || !String(next.interviewNarration).trim()) {
      next.interviewNarration = joined;
    }
  }
  return next;
}

module.exports = {
  PHASES,
  normalizeBeats,
  normalizePhase,
  normalizeDiagram,
  beatsToScript,
  synthesizeBeatsFromScript,
  ensureNarrationBeats,
};
