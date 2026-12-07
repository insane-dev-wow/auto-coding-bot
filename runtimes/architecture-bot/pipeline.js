/*
 * System design interview pipeline:
 *   LLM package → PlantUML view links → Excalidraw scene → assemble
 */
const { STEPS, OPERATING_RULE } = require("./workflow");
const { assemblePackage } = require("./stages/package");
const { analyze } = require("./stages/analyze");
const { generateUml } = require("./stages/uml");
const { generateNarration } = require("./stages/narration");
const { toExcalidraw } = require("./renderers/excalidraw");
const {
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
} = require("@remote-typist/code-generator");

/**
 * @param {{
 *   problem: string,
 *   options?: object,
 *   apiKey?: string,
 *   baseUrl?: string,
 *   model?: string,
 * }} job
 */
async function runPipeline(job) {
  const problem = job && typeof job.problem === "string" ? job.problem.trim() : "";
  if (!problem) {
    return { step: STEPS.INPUT, package: null, error: "problem required" };
  }
  if (!job.apiKey) {
    return {
      step: STEPS.ANALYZE,
      package: null,
      error: "apiKey required",
    };
  }

  try {
    const pack = await analyze({
      problem,
      options: job.options || {},
      apiKey: job.apiKey,
      baseUrl: job.baseUrl || DEFAULT_BASE_URL,
      model: job.model || DEFAULT_MODEL,
    });

    const diagrams = await generateUml({ package: pack });
    const narration = await generateNarration({ package: pack });
    const whiteboard = await toExcalidraw(pack);
    const assembled = assemblePackage(pack);
    assembled.whiteboardBoxes = pack.whiteboardBoxes || [];
    assembled.narrationBeats = narration.beats || pack.narrationBeats || [];
    if (!assembled.interviewNarration && narration.script) {
      assembled.interviewNarration = narration.script;
    }

    return {
      step: STEPS.PACKAGE,
      operatingRule: OPERATING_RULE,
      package: assembled,
      diagrams,
      narration: narration.script,
      narrationBeats: narration.beats,
      whiteboard,
      error: null,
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
