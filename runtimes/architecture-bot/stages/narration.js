/*
 * STEP 3B — cue-card interview narration (beats), with legacy script fallback.
 */
const {
  ensureNarrationBeats,
  beatsToScript,
} = require("../narration-beats");

async function generateNarration(ctx) {
  const pack = ensureNarrationBeats(ctx.package || {});
  const beats = Array.isArray(pack.narrationBeats) ? pack.narrationBeats : [];
  if (!beats.length) {
    throw new Error("interview narration beats missing from architecture package");
  }
  // Keep package in sync for assemblePackage / UI.
  if (ctx.package && typeof ctx.package === "object") {
    ctx.package.narrationBeats = beats;
    if (!ctx.package.interviewNarration) {
      ctx.package.interviewNarration = beatsToScript(beats);
    }
  }
  return {
    beats,
    script: beatsToScript(beats),
  };
}

module.exports = { generateNarration };
