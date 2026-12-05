/*
 * Execute a review plan: scroll → OS drag-select → confirm → stream explanation.
 */
const HumanInput = require("@remote-typist/human-input");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function chunkText(text, size = 48) {
  const s = String(text || "");
  if (!s) return [];
  const out = [];
  for (let i = 0; i < s.length; i += size) out.push(s.slice(i, i + size));
  return out;
}

function findLine(snapshot, line) {
  const lines = (snapshot && snapshot.lines) || [];
  return lines.find((entry) => Number(entry.line) === Number(line)) || null;
}

/**
 * @param {{
 *   plan: object,
 *   bus: (event: object) => void,
 *   bridge: object,
 *   humanInput?: import("@remote-typist/human-input"),
 *   chromeOffset?: { x: number, y: number },
 *   shouldStop?: () => boolean,
 * }} args
 */
async function runReviewPlan(args) {
  const {
    plan,
    bus,
    bridge,
    humanInput,
    chromeOffset = { x: 0, y: 88 },
    shouldStop = () => false,
  } = args;

  const input = humanInput || new HumanInput({ target: "browser" });
  let ownsInput = !humanInput;
  if (ownsInput) {
    const ready = await input.start();
    if (!ready) {
      const info = input.unavailable || HumanInput.describeInputUnavailable(process.platform, process.env);
      bus({
        type: "error",
        message: `OS input unavailable (${info.reason}). Review jobs cannot fall back to an API.`,
        reason: info.reason,
      });
      bus({ type: "job.done", status: "failed", summary: info.note });
      return { ok: false, reason: info.reason };
    }
  } else {
    input.setTarget("browser");
  }

  try {
    await input.focus();
    const selections = Array.isArray(plan.selections) ? plan.selections : [];

    for (const sel of selections) {
      if (shouldStop()) break;

      bus({
        type: "review.selection.start",
        selectionId: sel.id,
        file: sel.file,
        startLine: sel.startLine,
        endLine: sel.endLine,
      });

      let snapshot;
      try {
        snapshot = await bridge.readVisible();
      } catch (err) {
        bus({
          type: "error",
          message: `Could not read the open tab: ${err.message}`,
          selectionId: sel.id,
        });
        bus({ type: "job.done", status: "failed", summary: String(err.message || err) });
        return { ok: false };
      }

      const startMeta = findLine(snapshot, sel.startLine);
      const endMeta = findLine(snapshot, sel.endLine);
      if (!startMeta || startMeta.top == null) {
        bus({
          type: "error",
          message: `Could not locate line ${sel.startLine} in the open tab`,
          selectionId: sel.id,
          line: sel.startLine,
        });
        continue;
      }
      if (!endMeta || endMeta.top == null) {
        bus({
          type: "error",
          message: `Could not locate line ${sel.endLine} in the open tab`,
          selectionId: sel.id,
          line: sel.endLine,
        });
        continue;
      }

      try {
        await bridge.scrollLineIntoView(sel.startLine);
      } catch (_) { /* mouse wheel fallback below */ }

      const rect = await input.windowRect({ fresh: true });
      if (!rect) {
        bus({
          type: "error",
          message: "Browser window rect is empty (RECT 0 0 0 0); refusing to aim.",
          selectionId: sel.id,
        });
        continue;
      }

      const fromPage = {
        x: Number(startMeta.left != null ? startMeta.left : 80),
        y: Number(startMeta.top) + Number(startMeta.height || 16) / 2,
      };
      const toPage = {
        x: Number(endMeta.right != null ? endMeta.right : fromPage.x + 240),
        y: Number(endMeta.top) + Number(endMeta.height || 16) / 2,
      };
      const from = input.pageToScreen(fromPage, rect, chromeOffset);
      const to = input.pageToScreen(toPage, rect, chromeOffset);
      if (!from || !to) {
        bus({
          type: "error",
          message: `Could not map lines ${sel.startLine}-${sel.endLine} to screen coordinates`,
          selectionId: sel.id,
        });
        continue;
      }

      await input.dragSelect(from, to);
      await sleep(120);

      let selected = "";
      try {
        const selPayload = await bridge.readSelection();
        selected = String((selPayload && selPayload.text) || "");
      } catch (_) { /* confirmation is best-effort */ }

      const expectedSnippet = String(startMeta.text || "").trim();
      if (expectedSnippet && selected && !selected.includes(expectedSnippet.slice(0, Math.min(24, expectedSnippet.length)))) {
        bus({
          type: "error",
          message: `Selected text did not match line ${sel.startLine}`,
          selectionId: sel.id,
          selectedPreview: selected.slice(0, 120),
        });
        // Still stream the explanation — the planner already decided — but mark mismatch.
        bus({ type: "review.selection.mismatch", selectionId: sel.id });
      }

      const explanation = sel.explanation || {};
      const langs = ["ko", "en", "fr"].filter((lang) => typeof explanation[lang] === "string");
      const maxChunks = Math.max(1, ...langs.map((lang) => chunkText(explanation[lang]).length));
      for (let i = 0; i < maxChunks; i++) {
        if (shouldStop()) break;
        const text = {};
        for (const lang of langs) {
          const parts = chunkText(explanation[lang]);
          if (parts[i]) text[lang] = parts[i];
        }
        if (Object.keys(text).length) {
          bus({
            type: "review.explanation.delta",
            selectionId: sel.id,
            text,
          });
          await sleep(30);
        }
      }

      bus({ type: "review.selection.done", selectionId: sel.id });
    }

    bus({ type: "job.done", status: "success", summary: "Review walkthrough finished." });
    return { ok: true };
  } finally {
    if (ownsInput) input.stop();
  }
}

module.exports = {
  runReviewPlan,
  chunkText,
  findLine,
};
