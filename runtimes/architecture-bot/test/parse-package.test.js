const test = require("node:test");
const assert = require("node:assert/strict");
const { extractArchitectureJson, coercePackage } = require("../parse-package");
const { toExcalidraw } = require("../renderers/excalidraw");

test("extractArchitectureJson accepts a fenced package object", () => {
  const raw = "```json\n{\"architectureOverview\":\"x\",\"umlHighLevel\":\"@startuml\\nA -> B\\n@enduml\",\"interviewQa\":[]}\n```";
  const parsed = extractArchitectureJson(raw);
  assert.equal(parsed.architectureOverview, "x");
});

test("coercePackage fills deliverables and whiteboard boxes", () => {
  const pack = coercePackage({
    problemUnderstanding: "url shortener",
    interviewQa: [
      { question: "Q1", answer: "A1" },
      { q: "bad" },
    ],
    whiteboardBoxes: ["Client", "API", "", "DB"],
  });
  assert.equal(pack.problemUnderstanding, "url shortener");
  assert.equal(pack.interviewQa.length, 1);
  assert.deepEqual(pack.whiteboardBoxes, ["Client", "API", "DB"]);
});

test("toExcalidraw builds a downloadable scene and open URL", async () => {
  const board = await toExcalidraw({ whiteboardBoxes: ["Client", "Gateway", "DB"] });
  assert.equal(board.implemented, true);
  assert.equal(board.openUrl, "https://excalidraw.com/");
  assert.equal(board.scene.type, "excalidraw");
  assert.ok(board.scene.elements.length >= 6);
});
