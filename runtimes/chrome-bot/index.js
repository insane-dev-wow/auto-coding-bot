/*
 * Chrome runtime bot — stub.
 *
 * Shares @remote-typist/code-generator with vscode-bot for LLM plans.
 * Realization (tabs / DOM / forms) is NOT implemented yet.
 * See docs/runtimes.md and docs/code-generator.md.
 */
const CodeGen = require("@remote-typist/code-generator");

module.exports = {
  bot: "chrome",
  implemented: false,
  /** Same planner vscode-bot uses; pass surface: "chrome" when calling. */
  codeGenerator: CodeGen,
  async generatePlan(args) {
    return CodeGen.generatePlan({ ...args, surface: "chrome" });
  },
};
