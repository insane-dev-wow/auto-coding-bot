const test = require("node:test");
const assert = require("node:assert/strict");
const { runPadLiveCoding } = require("../pad-live");

test("pad-live-coding types plan steps into the focused editor", async () => {
  const events = [];
  const typed = [];
  const result = await runPadLiveCoding({
    plan: {
      surface: "pad-editor",
      commentary: "Typing slugify into the pad.",
      steps: [
        {
          file: "pad-editor",
          startLine: 1,
          endLine: 1,
          text: "ab",
          reason: "tiny",
        },
      ],
      done: true,
      finalMessage: "ok",
    },
    bridge: {
      async readVisible() {
        return {
          adapter: "monaco",
          lines: [{ line: 1, text: "", top: 100, left: 40, height: 16 }],
        };
      },
    },
    humanInput: {
      setTarget() {},
      async start() { return true; },
      stop() {},
      async focus() {},
      async windowRect() { return { left: 0, top: 0, right: 800, bottom: 600 }; },
      pageToScreen(p, r) { return { x: r.left + p.x, y: r.top + p.y }; },
      async moveTo() {},
      async click() {},
      async typeChar(ch) { typed.push(ch); },
    },
    bus: (e) => events.push(e),
  });

  assert.equal(result.ok, true);
  assert.deepEqual(typed, ["a", "b"]);
  assert.ok(events.some((e) => e.type === "job.done" && e.status === "success"));
});

test("unknown pad host without editor adapters fails cleanly", async () => {
  const events = [];
  const result = await runPadLiveCoding({
    plan: { surface: "pad-editor", steps: [{ file: "pad-editor", startLine: 1, endLine: 1, text: "x" }] },
    bridge: {
      async readVisible() {
        return { error: "no_editor_adapter", lines: [] };
      },
    },
    humanInput: {
      setTarget() {},
      async start() { return true; },
      stop() {},
      async focus() {},
    },
    bus: (e) => events.push(e),
  });
  assert.equal(result.ok, false);
  assert.ok(events.some((e) => e.type === "error"));
});
