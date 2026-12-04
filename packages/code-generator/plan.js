const { buildSystemPrompt, SOLUTION_PROMPT } = require("./prompts");
const { extractJson } = require("./json-plan");
const {
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  buildChatPayload,
  chatText,
} = require("./llm-client");

function buildRepoTree(files) {
  const paths = (files || []).map((f) => f.path).filter(Boolean).sort();
  if (!paths.length) return "(empty workspace — you will create the first files)";
  return paths.map((p) => `- ${p}`).join("\n");
}

function summarizeFilesForModel(files) {
  return (files || []).map((f) => {
    const content = String(f.content || "");
    const lines = content === "" ? 0 : content.split("\n").length;
    return {
      path: f.path,
      lines,
      empty: !content.trim(),
      stub: /TODO|implement/i.test(content) && lines <= 8,
      content: content.length > 24_000 ? `${content.slice(0, 24_000)}\n/* … truncated for planning … */` : content,
    };
  });
}

function clampPlanSteps(plan, files) {
  const byPath = new Map((files || []).map((f) => [f.path, f]));
  const steps = Array.isArray(plan.steps) ? plan.steps : [];
  plan.steps = steps.filter((step) => {
    if (!step || !step.file) return false;
    const existing = byPath.get(step.file);
    if (!existing) return true;
    const lineCount = String(existing.content || "").split("\n").length;
    const start = Number(step.startLine || 1);
    const end = Number(step.endLine == null ? start : step.endLine);
    const spansWhole = start <= 1 && end >= Math.max(1, lineCount);
    const nontrivial = String(existing.content || "").trim().length > 80 && lineCount > 8
      && !/TODO|implement/i.test(existing.content);
    if (spansWhole && nontrivial) {
      return false;
    }
    return true;
  });
  return plan;
}

/**
 * Ask the LLM for an edit plan. Shared by vscode-bot and chrome-bot.
 * Each runtime applies `plan.steps` through its own actuators.
 *
 * @param {object} args
 * @param {"vscode"|"chrome"} [args.surface="vscode"]
 */
async function generatePlan({
  problem,
  files,
  feedback,
  round,
  maxRounds,
  apiKey,
  baseUrl: baseUrlOverride,
  model: modelOverride,
  repoTree,
  verification,
  scriptedFailure,
  targetSolution,
  surface = "vscode",
}) {
  const baseUrl = String(baseUrlOverride || DEFAULT_BASE_URL).replace(/\/$/, "");
  const model = modelOverride || DEFAULT_MODEL;
  const systemPrompt = buildSystemPrompt(scriptedFailure !== false, { surface });
  const userPayload = JSON.stringify({
    problem,
    repoTree: repoTree || buildRepoTree(files),
    verification: verification || null,
    currentFiles: summarizeFilesForModel(files),
    targetSolution: targetSolution || null,
    previousRound: feedback || null,
    round,
    maxRounds,
    planningRules: [
      "Inspect repoTree and currentFiles before deciding edits.",
      "Prefer surgical patches over whole-file rewrites.",
      "Mention the files you surveyed in commentary.",
      "When targetSolution is set, the green code must match it.",
    ],
  });
  const payload = buildChatPayload(baseUrl, model, [
    { role: "system", content: systemPrompt },
    { role: "user", content: userPayload },
  ]);

  const once = async (messages) => (await chatText(baseUrl, apiKey, payload, messages)).text;

  let content = await once(payload.messages);
  let plan;
  try {
    plan = extractJson(content);
  } catch (err) {
    content = await once([
      { role: "system", content: systemPrompt },
      { role: "user", content: userPayload },
      { role: "assistant", content: String(content || "").slice(0, 6000) },
      {
        role: "user",
        content: `Your previous reply was not valid strict JSON (${err.message}). Reply again with ONLY one JSON object. Double quotes only. Escape newlines in "text" as \\n. Include a "steps" array.`,
      },
    ]);
    plan = extractJson(content);
  }
  if (!Array.isArray(plan.steps)) throw new Error("LLM plan has no steps array");
  return clampPlanSteps(plan, files);
}

/** @deprecated Prefer generatePlan — kept as alias for call sites migrating off askLLM. */
const askLLM = generatePlan;

/**
 * Draft a precise multi-file solution JSON (used before typing on vscode-bot).
 * Caller validates/normalizes paths for its sandbox.
 */
async function draftSolutionFiles({
  problem,
  files,
  apiKey,
  baseUrl: baseUrlOverride,
  model: modelOverride,
}) {
  const baseUrl = String(baseUrlOverride || DEFAULT_BASE_URL).replace(/\/$/, "");
  const model = modelOverride || DEFAULT_MODEL;
  const payload = buildChatPayload(baseUrl, model, [
    { role: "system", content: SOLUTION_PROMPT },
    {
      role: "user",
      content: JSON.stringify({
        problem,
        repoTree: buildRepoTree(files),
        currentFiles: summarizeFilesForModel(files),
      }),
    },
  ]);
  const { text: reply } = await chatText(baseUrl, apiKey, payload, payload.messages);
  return extractJson(reply);
}

module.exports = {
  buildRepoTree,
  summarizeFilesForModel,
  clampPlanSteps,
  generatePlan,
  askLLM,
  draftSolutionFiles,
};
