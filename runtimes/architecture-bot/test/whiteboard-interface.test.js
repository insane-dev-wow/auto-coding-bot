const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildWhiteboardScene,
  listWhiteboardRenderers,
  renderWhiteboard,
} = require("../renderers/interface");
const { runPipeline } = require("../pipeline");

test("neutral whiteboard scene has boxes and arrows", () => {
  const scene = buildWhiteboardScene({ whiteboardBoxes: ["API", "Cache", "DB"] });
  assert.equal(scene.boxes.length, 3);
  assert.equal(scene.arrows.length, 2);
  assert.equal(scene.labels[0].text, "API");
});

test("renderer registry lists excalidraw", () => {
  const list = listWhiteboardRenderers();
  assert.ok(list.some((r) => r.id === "excalidraw"));
});

test("operator plan skips apiKey and still renders whiteboard", async () => {
  const result = await runPipeline({
    prompt: "URL shortener",
    plan: {
      problemUnderstanding: "shorten urls",
      clarifications: "ok",
      requirements: "create/redirect",
      capacity: "1m/day",
      architectureOverview: "api+db",
      technology: "node",
      umlHighLevel: "@startuml\n@enduml",
      umlSequence: "@startuml\n@enduml",
      umlEr: "@startuml\n@enduml",
      umlDeployment: "@startuml\n@enduml",
      apiDesign: "POST /shorten",
      databaseDesign: "links",
      interviewNarration: "start with redirect",
      scalability: "cache",
      tradeoffs: "sql vs kv",
      interviewQa: [{ question: "q", answer: "a" }],
      summary: "done",
      whiteboardBoxes: ["Client", "API", "DB"],
    },
  });
  assert.equal(result.error, null);
  assert.equal(result.planSource, "operator");
  assert.ok(result.whiteboard);
});
