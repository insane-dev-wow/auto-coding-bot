/*
 * Review runtime bot — GitHub / pad review via Chrome extension + OS mouse.
 */
const { createExtensionBridge } = require("./extension-bridge");
const { runReviewPlan } = require("./runner");
const guidelines = require("./guidelines");

module.exports = {
  bot: "review",
  implemented: true,
  createExtensionBridge,
  runReviewPlan,
  guidelines,
};
