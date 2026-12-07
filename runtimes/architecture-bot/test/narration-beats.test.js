const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeBeats,
  beatsToScript,
  synthesizeBeatsFromScript,
  ensureNarrationBeats,
} = require("../narration-beats");
const { coercePackage } = require("../parse-package");
const { generateNarration } = require("../stages/narration");

test("normalizeBeats keeps short cue cards and drops empties", () => {
  const beats = normalizeBeats([
    {
      id: "c1",
      phase: "Clarifications",
      section: "Scope",
      speak: "I'd clarify TTL and read ratio first.",
      ask: "What is the read:write ratio?",
      pointTo: null,
      diagram: null,
      seconds: 20,
    },
    { speak: "" },
    {
      phase: "high-level",
      speak: "API gateway fronts shorten and redirect.",
      pointTo: "API Gateway",
      diagram: "High Level",
      seconds: 99,
    },
  ]);
  assert.equal(beats.length, 2);
  assert.equal(beats[0].phase, "clarify");
  assert.equal(beats[0].ask, "What is the read:write ratio?");
  assert.equal(beats[1].diagram, "high-level");
  assert.equal(beats[1].seconds, 45);
});

test("synthesizeBeatsFromScript splits a legacy monologue", () => {
  const beats = synthesizeBeatsFromScript(
    "First I clarify scale. [Point to: Client on high-level]\n\nThen I show the API gateway. (Ask: Do we need multi-region?)"
  );
  assert.ok(beats.length >= 2);
  assert.ok(beats.some((b) => b.pointTo));
  assert.ok(beats.some((b) => b.ask));
});

test("coercePackage fills narrationBeats and joined script", () => {
  const pack = coercePackage({
    architectureOverview: "url shortener",
    narrationBeats: [
      {
        phase: "summary",
        speak: "We keep hot codes in Redis and durable links in Postgres.",
        diagram: "er",
        pointTo: "Cache",
      },
    ],
  });
  assert.equal(pack.narrationBeats.length, 1);
  assert.match(pack.interviewNarration, /Redis/);
  assert.equal(pack.narrationBeats[0].diagram, "er");
});

test("ensureNarrationBeats synthesizes from interviewNarration when needed", () => {
  const pack = ensureNarrationBeats({
    interviewNarration: "I start with clarifications. Then I walk the high-level boxes.",
  });
  assert.ok(pack.narrationBeats.length >= 1);
  assert.match(beatsToScript(pack.narrationBeats), /clarifications/i);
});

test("generateNarration returns beats plus script", async () => {
  const pack = {
    narrationBeats: [
      { phase: "high-level", speak: "Client to API to DB.", pointTo: "API", diagram: "high-level" },
    ],
  };
  const out = await generateNarration({ package: pack });
  assert.equal(out.beats.length, 1);
  assert.match(out.script, /Client to API/);
});
