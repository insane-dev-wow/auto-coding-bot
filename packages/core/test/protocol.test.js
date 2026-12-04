const test = require("node:test");
const assert = require("node:assert/strict");
const {
  BOT_KINDS,
  DEFAULT_BOT,
  PORTS,
  normalizeJob,
  isBotKind,
  operatorUiUrl,
} = require("../protocol");

test("normalizeJob defaults bot to vscode", () => {
  const job = normalizeJob({ problem: "fix a bug" });
  assert.equal(job.bot, DEFAULT_BOT);
  assert.equal(job.bot, BOT_KINDS.vscode);
  assert.equal(job.problem, "fix a bug");
  assert.deepEqual(job.options, {});
});

test("normalizeJob keeps known bot kinds", () => {
  assert.equal(normalizeJob({ bot: "chrome", problem: "x" }).bot, BOT_KINDS.chrome);
  assert.equal(normalizeJob({ bot: "review", problem: "x" }).bot, BOT_KINDS.review);
  assert.equal(normalizeJob({ bot: "architecture", problem: "x" }).bot, BOT_KINDS.architecture);
});

test("normalizeJob rejects unknown bot with vscode fallback", () => {
  assert.equal(normalizeJob({ bot: "nope", problem: "x" }).bot, BOT_KINDS.vscode);
});

test("isBotKind and ports helpers", () => {
  assert.equal(isBotKind("vscode"), true);
  assert.equal(isBotKind("other"), false);
  assert.equal(PORTS.operatorUi, 8790);
  assert.equal(operatorUiUrl(), "http://127.0.0.1:8790");
});
