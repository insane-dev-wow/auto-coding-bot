/*
 * System design interview pipeline:
 *   LLM package → PlantUML view links → Excalidraw scene → assemble
 */
const { STEPS, OPERATING_RULE } = require("./workflow");
const { assemblePackage } = require("./stages/package");
const { analyze } = require("./stages/analyze");
const { generateUml } = require("./stages/uml");
const { generateNarration } = require("./stages/narration");
const { coercePackage } = require("./parse-package");
const { renderWhiteboard } = require("./renderers/interface");
const {
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
} = require("@remote-typist/code-generator");

/**
 * @param {{
 *   problem?: string,
 *   prompt?: string,
 *   plan?: object,
 *   options?: object,
 *   apiKey?: string,
 *   baseUrl?: string,
 *   model?: string,
 * }} job
 */
async function runPipeline(job) {
  const problem = String(
    (job && (job.problem || job.prompt)) || ""
  ).trim();
  const hasOperatorPlan = job && job.plan && typeof job.plan === "object";

  if (!problem && !hasOperatorPlan) {
    return { step: STEPS.INPUT, package: null, error: "problem required" };
  }
  if (!hasOperatorPlan && !job.apiKey) {
    return {
      step: STEPS.ANALYZE,
      package: null,
      error: "apiKey required",
    };
  }

  try {
    const pack = hasOperatorPlan
      ? coercePackage(job.plan)
      : await analyze({
        problem,
        options: job.options || {},
        apiKey: job.apiKey,
        baseUrl: job.baseUrl || DEFAULT_BASE_URL,
        model: job.model || DEFAULT_MODEL,
      });

    const diagrams = await generateUml({ package: pack });
    const narration = await generateNarration({ package: pack });
    const whiteboard = await renderWhiteboard(pack, (job.options && job.options.whiteboardRenderer) || "excalidraw");
    const assembled = assemblePackage(pack);
    assembled.whiteboardBoxes = pack.whiteboardBoxes || [];

    return {
      step: STEPS.PACKAGE,
      operatingRule: OPERATING_RULE,
      package: assembled,
      diagrams,
      narration,
      whiteboard,
      error: null,
      planSource: hasOperatorPlan ? "operator" : "llm",
    };
  } catch (err) {
    return {
      step: STEPS.ANALYZE,
      package: null,
      error: String(err && err.message ? err.message : err),
    };
  }
}

module.exports = {
  runPipeline,
  assemblePackage,
};
