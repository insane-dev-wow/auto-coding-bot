const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const {
  BOT_KINDS,
  DEFAULT_BOT,
  DEFAULT_KIND,
  KINDS,
  KIND_TO_BOT,
  PORTS,
  normalizeJob,
  resolveKind,
  validatePlan,
  validateJob,
  isBotKind,
  isKind,
  operatorUiUrl,
} = require("../protocol");

const FIXTURES = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures", "operator-plan-examples.json"), "utf8")
);

test("normalizeJob defaults bot to vscode", () => {
  const job = normalizeJob({ problem: "fix a bug" });
  assert.equal(job.bot, DEFAULT_BOT);
  assert.equal(job.bot, BOT_KINDS.vscode);
  assert.equal(job.problem, "fix a bug");
  assert.equal(job.prompt, "fix a bug");
  assert.equal(job.kind, DEFAULT_KIND);
  assert.deepEqual(job.options, {});
});

test("normalizeJob keeps known bot kinds when kind absent", () => {
  assert.equal(normalizeJob({ bot: "chrome", problem: "x" }).bot, BOT_KINDS.chrome);
  assert.equal(normalizeJob({ bot: "review", problem: "x" }).bot, BOT_KINDS.review);
  assert.equal(normalizeJob({ bot: "architecture", problem: "x" }).bot, BOT_KINDS.architecture);
});

test("normalizeJob rejects unknown bot with vscode fallback", () => {
  assert.equal(normalizeJob({ bot: "nope", problem: "x" }).bot, BOT_KINDS.vscode);
});

test("problem-only job is vscode-coding backward compatible", () => {
  const job = normalizeJob({ problem: "only problem" });
  assert.equal(job.kind, "vscode-coding");
  assert.equal(job.bot, BOT_KINDS.vscode);
  assert.equal(job.prompt, "only problem");
  const check = validateJob({ problem: "only problem" });
  assert.equal(check.ok, true);
  assert.equal(check.job.kind, "vscode-coding");
});

test("prompt aliases problem", () => {
  const job = normalizeJob({ prompt: "from prompt", kind: "vscode-coding" });
  assert.equal(job.prompt, "from prompt");
  assert.equal(job.problem, "from prompt");
});

test("unknown kind is rejected", () => {
  const resolved = resolveKind({ kind: "nope" });
  assert.equal(resolved.error, "unknown_kind");
  const check = validateJob({ kind: "nope", prompt: "x", plan: {} });
  assert.equal(check.ok, false);
  assert.equal(check.error, "unknown_kind");
  assert.equal(isKind("nope"), false);
});

test("KIND_TO_BOT maps every kind", () => {
  assert.equal(KINDS.length, 5);
  assert.equal(KIND_TO_BOT["vscode-coding"], BOT_KINDS.vscode);
  assert.equal(KIND_TO_BOT["github-review"], BOT_KINDS.review);
  assert.equal(KIND_TO_BOT.architecture, BOT_KINDS.architecture);
  assert.equal(KIND_TO_BOT["pad-live-coding"], BOT_KINDS.chrome);
  assert.equal(KIND_TO_BOT["pad-review"], BOT_KINDS.review);
});

test("validatePlan accepts every fixture kind", () => {
  for (const kind of KINDS) {
    const envelope = FIXTURES[kind];
    assert.ok(envelope, `missing fixture for ${kind}`);
    const result = validatePlan(kind, envelope.plan);
    assert.equal(result.ok, true, `${kind}: ${result.message}`);
    const jobCheck = validateJob(envelope);
    assert.equal(jobCheck.ok, true, `${kind} job: ${jobCheck.message}`);
    assert.equal(jobCheck.job.bot, KIND_TO_BOT[kind]);
    assert.equal(jobCheck.job.planSource, "operator");
  }
});

test("plan_required when plan missing for non-coding kinds", () => {
  for (const kind of ["github-review", "pad-review", "pad-live-coding", "architecture"]) {
    const check = validateJob({ kind, prompt: "x" });
    assert.equal(check.ok, false, kind);
    assert.equal(check.error, "plan_required", kind);
  }
});

test("architecture may omit plan when requirePlanForArchitecture is false", () => {
  const check = validateJob(
    { kind: "architecture", prompt: "design a cache" },
    { requirePlanForArchitecture: false }
  );
  assert.equal(check.ok, true);
  assert.equal(check.job.kind, "architecture");
});

test("vscode-coding may omit plan for friend-side planning", () => {
  const check = validateJob({ kind: "vscode-coding", prompt: "fix it" });
  assert.equal(check.ok, true);
  assert.equal(check.job.plan, undefined);
});

test("invalid review plan fails validation", () => {
  const result = validatePlan("github-review", {
    source: "pad",
    selections: [],
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, "invalid_plan");
});

test("pad-live-coding requires pad-editor file label", () => {
  const result = validatePlan("pad-live-coding", {
    surface: "pad-editor",
    steps: [
      {
        file: "src/x.js",
        startLine: 1,
        endLine: 1,
        text: "x",
      },
    ],
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /pad-editor/);
});

test("review selections have no count cap", () => {
  const selections = Array.from({ length: 12 }, (_, i) => ({
    id: `sel-${i + 1}`,
    file: "a.js",
    startLine: i + 1,
    endLine: i + 1,
    explanation: { en: `note ${i + 1}` },
  }));
  const result = validatePlan("github-review", {
    source: "github",
    selections,
  });
  assert.equal(result.ok, true);
  assert.equal(selections.length, 12);
});

test("isBotKind and ports helpers", () => {
  assert.equal(isBotKind("vscode"), true);
  assert.equal(isBotKind("other"), false);
  assert.equal(PORTS.operatorUi, 8790);
  assert.equal(operatorUiUrl(), "http://127.0.0.1:8790");
});
