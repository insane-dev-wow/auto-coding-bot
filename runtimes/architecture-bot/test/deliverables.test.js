const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DELIVERABLES,
  emptyPackage,
  deliverableKeys,
  OPERATING_RULE,
  DIAGRAM_KINDS,
  runPipeline,
} = require("../index");

test("deliverables are exactly the guide's 1–17 in order", () => {
  assert.equal(DELIVERABLES.length, 17);
  assert.equal(DELIVERABLES[0].key, "problemUnderstanding");
  assert.equal(DELIVERABLES[6].title, "High-Level Architecture UML");
  assert.equal(DELIVERABLES[12].key, "interviewNarration");
  assert.equal(DELIVERABLES[16].id, 17);
  assert.deepEqual(deliverableKeys().length, 17);
});

test("emptyPackage has null slots for every deliverable", () => {
  const pack = emptyPackage();
  for (const key of deliverableKeys()) {
    assert.equal(pack[key], null);
  }
});

test("diagram kinds and operating rule match the guide", () => {
  assert.deepEqual([...DIAGRAM_KINDS], ["high-level", "sequence", "er", "deployment"]);
  assert.match(OPERATING_RULE, /never contradict/);
});

test("runPipeline requires a problem and an apiKey", async () => {
  const missing = await runPipeline({ problem: "" });
  assert.match(missing.error, /problem required/);
  const noKey = await runPipeline({ problem: "Design a URL shortener" });
  assert.match(noKey.error, /apiKey required/);
  assert.equal(noKey.package, null);
});
