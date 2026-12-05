const test = require("node:test");
const assert = require("node:assert/strict");
const HumanInput = require("../index.js");

test("pageToScreen adds window rect and chrome offset", () => {
  const input = new HumanInput({ target: "browser" });
  const screen = input.pageToScreen(
    { x: 40, y: 120 },
    { left: 100, top: 50, right: 1400, bottom: 900 },
    { x: 8, y: 88 }
  );
  assert.deepEqual(screen, { x: 148, y: 258 });
});

test("pageToScreen refuses a zero RECT", () => {
  const input = new HumanInput();
  assert.equal(
    input.pageToScreen({ x: 1, y: 1 }, { left: 0, top: 0, right: 0, bottom: 0 }),
    null
  );
});

test("setTarget switches between code and browser", () => {
  const input = new HumanInput();
  assert.equal(input.target, "code");
  input.setTarget("browser");
  assert.equal(input.target, "browser");
});
