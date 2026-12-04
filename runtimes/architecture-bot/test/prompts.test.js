const test = require("node:test");
const assert = require("node:assert/strict");
const { systemPromptFor, buildUserPrompt, SYSTEM_PROMPT_SIMPLE } = require("../prompts");

test("simple mode uses the short system prompt", () => {
  assert.equal(systemPromptFor({ mode: "simple" }), SYSTEM_PROMPT_SIMPLE);
  assert.match(systemPromptFor({ mode: "simple" }), /Be extremely brief/);
  assert.doesNotMatch(systemPromptFor({ mode: "simple" }), /interviewQa must have exactly 10/);
});

test("simple user prompt stays tiny", () => {
  const raw = buildUserPrompt("tiny url boxes", { mode: "simple" });
  const parsed = JSON.parse(raw);
  assert.equal(parsed.mode, "simple");
  assert.match(parsed.instruction, /minimal/i);
});
