/*
 * Chrome / pad runtime — shared browser connection for pad-live-coding.
 * Review stays in review-bot; this module types into the open pad editor.
 */
const CodeGen = require("@remote-typist/code-generator");
const { runPadLiveCoding } = require("./pad-live");

module.exports = {
  bot: "chrome",
  implemented: true,
  codeGenerator: CodeGen,
  async generatePlan(args) {
    return CodeGen.generatePlan({ ...args, surface: "chrome" });
  },
  runPadLiveCoding,
};
