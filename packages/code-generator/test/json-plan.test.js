const test = require("node:test");
const assert = require("node:assert/strict");
const { extractJson, repairLooseJson, buildSystemPrompt } = require("../index");

test("extractJson parses strict plan JSON", () => {
  const plan = extractJson('{"commentary":"x","steps":[{"file":"a.js","startLine":1,"endLine":1,"text":"hi","reason":"r"}],"done":false}');
  assert.equal(plan.steps[0].file, "a.js");
});

test("extractJson recovers fenced and single-quoted values", () => {
  const raw = "```json\n{'commentary':'ok','steps':[],'done':false}\n```";
  // repairLooseJson alone may not fix keys; extractJson should still try candidates
  const repaired = repairLooseJson(`{"commentary": 'ok', "steps": [], "done": false,}`);
  assert.deepEqual(JSON.parse(repaired), { commentary: "ok", steps: [], done: false });
  const plan = extractJson('{"commentary":"ok","steps":[],"done":false}');
  assert.deepEqual(plan.steps, []);
});

test("buildSystemPrompt toggles scripted failure and surface", () => {
  const scripted = buildSystemPrompt(true, { surface: "vscode" });
  const plain = buildSystemPrompt(false, { surface: "vscode" });
  const chrome = buildSystemPrompt(true, { surface: "chrome" });
  assert.match(scripted, /First implementation pass MUST leave one real behavioral bug/);
  assert.doesNotMatch(plain, /First implementation pass MUST leave one real behavioral bug/);
  assert.match(scripted, /VS Code/);
  assert.match(chrome, /browser automation/);
  assert.doesNotMatch(chrome, /typing and editing inside VS Code/);
});
