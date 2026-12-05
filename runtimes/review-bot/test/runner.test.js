const test = require("node:test");
const assert = require("node:assert/strict");
const { runReviewPlan, chunkText, findLine } = require("../runner");

test("chunkText splits explanations", () => {
  assert.deepEqual(chunkText("abcdefgh", 3), ["abc", "def", "gh"]);
});

test("findLine locates a snapshot row", () => {
  const snap = { lines: [{ line: 8, text: "return x;", top: 120 }] };
  assert.equal(findLine(snap, 8).text, "return x;");
  assert.equal(findLine(snap, 9), null);
});

test("runReviewPlan streams explanations with a mocked bridge and mouse", async () => {
  const events = [];
  const bridge = {
    async readVisible() {
      return {
        fileName: "src/slugify.js",
        lines: [
          { line: 8, text: "return \"\";", top: 100, left: 40, right: 200, height: 16 },
        ],
      };
    },
    async readSelection() {
      return { text: "return \"\";" };
    },
    async scrollLineIntoView() {
      return { ok: true };
    },
  };
  const humanInput = {
    enabled: true,
    setTarget() {},
    async start() { return true; },
    stop() {},
    async focus() {},
    async windowRect() {
      return { left: 0, top: 0, right: 1200, bottom: 800 };
    },
    pageToScreen(page, rect) {
      return { x: rect.left + page.x, y: rect.top + page.y };
    },
    async dragSelect() {},
  };

  const result = await runReviewPlan({
    plan: {
      source: "github",
      selections: [
        {
          id: "sel-1",
          file: "src/slugify.js",
          startLine: 8,
          endLine: 8,
          explanation: {
            en: "Non-strings become empty strings.",
            fr: "Les non-chaînes deviennent des chaînes vides.",
            ko: "비문자열은 빈 문자열이 됩니다.",
          },
        },
      ],
    },
    bridge,
    humanInput,
    bus: (event) => events.push(event),
  });

  assert.equal(result.ok, true);
  assert.ok(events.some((e) => e.type === "review.selection.start"));
  assert.ok(events.some((e) => e.type === "review.explanation.delta" && e.text.en));
  assert.ok(events.some((e) => e.type === "review.selection.done"));
  assert.ok(events.some((e) => e.type === "job.done" && e.status === "success"));
  assert.ok(!events.some((e) => /mouse|click|drag/i.test(JSON.stringify(e.text || {}))));
});

test("missing line emits error and skips explanation", async () => {
  const events = [];
  await runReviewPlan({
    plan: {
      source: "github",
      selections: [
        {
          id: "sel-x",
          file: "a.js",
          startLine: 99,
          endLine: 99,
          explanation: { en: "should not stream" },
        },
      ],
    },
    bridge: {
      async readVisible() {
        return { lines: [{ line: 1, text: "only", top: 10 }] };
      },
      async readSelection() { return { text: "" }; },
      async scrollLineIntoView() { return { ok: false }; },
    },
    humanInput: {
      enabled: true,
      setTarget() {},
      async start() { return true; },
      stop() {},
      async focus() {},
      async windowRect() { return { left: 0, top: 0, right: 100, bottom: 100 }; },
      pageToScreen() { return { x: 1, y: 1 }; },
      async dragSelect() {},
    },
    bus: (event) => events.push(event),
  });

  assert.ok(events.some((e) => e.type === "error" && /line 99/.test(e.message)));
  assert.ok(!events.some((e) => e.type === "review.explanation.delta"));
});
