/*
 * Architecture runtime bot — system design interview package generator.
 *
 * Three-window interview workflow (guide):
 *   1) LLM thinking partner (this pipeline)
 *   2) PlantUML renderer (view links / Open in PlantUML)
 *   3) Excalidraw whiteboard (open + .excalidraw download)
 *
 * Design: docs/architecture-bot.md
 */
const { BOT_KINDS } = require("@remote-typist/core");
const { STEPS, DIAGRAM_KINDS, PRACTICE_PROBLEMS, OPERATING_RULE } = require("./workflow");
const { DELIVERABLES, emptyPackage, deliverableKeys } = require("./deliverables");
const { runPipeline, assemblePackage } = require("./pipeline");
const {
  renderPlantuml,
  plantumlViewLinks,
  encodePlantuml,
  SAMPLE_HIGH_LEVEL,
} = require("./renderers/plantuml");
const { toExcalidraw, EXCALIDRAW_URL } = require("./renderers/excalidraw");
const {
  listWhiteboardRenderers,
  getWhiteboardRenderer,
  renderWhiteboard,
  buildWhiteboardScene,
} = require("./renderers/interface");
const { extractArchitectureJson, coercePackage } = require("./parse-package");

module.exports = {
  bot: BOT_KINDS.architecture,
  /** Pipeline runs when apiKey is supplied (operator interview-assist). */
  implemented: true,
  diagramViewing: true,
  STEPS,
  DIAGRAM_KINDS,
  PRACTICE_PROBLEMS,
  OPERATING_RULE,
  DELIVERABLES,
  emptyPackage,
  deliverableKeys,
  runPipeline,
  assemblePackage,
  renderPlantuml,
  plantumlViewLinks,
  encodePlantuml,
  SAMPLE_HIGH_LEVEL,
  toExcalidraw,
  EXCALIDRAW_URL,
  listWhiteboardRenderers,
  getWhiteboardRenderer,
  renderWhiteboard,
  buildWhiteboardScene,
  extractArchitectureJson,
  coercePackage,
};
