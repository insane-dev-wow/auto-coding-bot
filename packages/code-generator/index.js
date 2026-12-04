/*
 * Shared code generator for actuation bots (vscode, chrome).
 *
 *   generatePlan(...)  → JSON edit plan
 *   Runtime applies plan.steps via its own actuators (VS Code typing vs Chrome DOM).
 */
const prompts = require("./prompts");
const jsonPlan = require("./json-plan");
const llmClient = require("./llm-client");
const plan = require("./plan");

module.exports = {
  ...prompts,
  ...jsonPlan,
  ...llmClient,
  ...plan,
};
