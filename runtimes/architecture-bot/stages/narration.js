/*
 * STEP 3B — interview narration is produced in analyze(); validate shape here.
 */
async function generateNarration(ctx) {
  const pack = ctx.package || {};
  const text = pack.interviewNarration || pack.summary || pack.architectureOverview;
  if (!text || !String(text).trim()) {
    throw new Error("interview narration missing from architecture package");
  }
  return String(text).trim();
}

module.exports = { generateNarration };
