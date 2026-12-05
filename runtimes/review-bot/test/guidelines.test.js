const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  replaceGuidelines,
  appendGuidelines,
  loadGuidelines,
} = require("../guidelines");

test("guideline replace moves active to history as superseded", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-guide-"));
  replaceGuidelines(dir, "job-1", "focus on null checks");
  const replaced = replaceGuidelines(dir, "job-1", "focus on auth");
  assert.equal(replaced.eventType, "guideline.replaced");
  assert.equal(replaced.ledger.active, "focus on auth");
  assert.equal(replaced.ledger.history.length, 1);
  assert.equal(replaced.ledger.history[0].superseded, true);
  assert.equal(loadGuidelines(dir, "job-1").active, "focus on auth");
});

test("guideline append and contradiction move only the old clause", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-guide-"));
  replaceGuidelines(dir, "job-2", "never mention timeouts");
  const appended = appendGuidelines(dir, "job-2", "mention timeouts when relevant");
  assert.equal(appended.eventType, "guideline.appended");
  assert.match(appended.ledger.active, /mention timeouts when relevant/);
  assert.ok(appended.ledger.history.some((h) => h.superseded && /never mention timeouts/.test(h.text)));
});

test("ambiguous append is labeled", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-guide-"));
  const result = appendGuidelines(dir, "job-3", "be careful with caching", { ambiguous: true });
  assert.match(result.ledger.active, /\[ambiguous append\]/);
});
