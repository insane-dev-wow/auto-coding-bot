/*
 * Shared protocol surface for operator UI and friend runtimes.
 * Bot-specific payloads stay in each runtime; this file owns the envelope.
 */

const BOT_KINDS = Object.freeze({
  vscode: "vscode",
  chrome: "chrome",
  review: "review",
  architecture: "architecture",
});

const DEFAULT_BOT = BOT_KINDS.vscode;

const PORTS = Object.freeze({
  friendListener: 8787,
  operatorUi: 8790,
  mockFriend: 8788,
});

const CONTROL_ACTIONS = Object.freeze([
  "steer",
  "pause",
  "resume",
  "cancel",
  "ask",
  "options",
]);

/** Common job lifecycle / control event types every bot should honor. */
const COMMON_EVENT_TYPES = Object.freeze([
  "job.started",
  "job.paused",
  "job.resumed",
  "job.done",
  "prompt.steering",
  "options.updated",
  "options.ignored",
  "answer.done",
]);

/**
 * Normalize a job envelope for multi-bot dispatch.
 * Unknown bot kinds fall back to vscode (current product default).
 */
function normalizeJob(job = {}) {
  const bot = BOT_KINDS[job.bot] || DEFAULT_BOT;
  return {
    ...job,
    bot,
    problem: typeof job.problem === "string" ? job.problem : "",
    options: job.options && typeof job.options === "object" ? job.options : {},
  };
}

function isBotKind(value) {
  return Object.prototype.hasOwnProperty.call(BOT_KINDS, value);
}

function operatorUiUrl(port = PORTS.operatorUi) {
  return `http://127.0.0.1:${port}`;
}

function friendListenerUrl(port = PORTS.friendListener) {
  return `http://127.0.0.1:${port}`;
}

module.exports = {
  BOT_KINDS,
  DEFAULT_BOT,
  PORTS,
  CONTROL_ACTIONS,
  COMMON_EVENT_TYPES,
  normalizeJob,
  isBotKind,
  operatorUiUrl,
  friendListenerUrl,
};
