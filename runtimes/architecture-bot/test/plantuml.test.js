const test = require("node:test");
const assert = require("node:assert/strict");
const {
  encodePlantuml,
  plantumlViewLinks,
  renderPlantuml,
  SAMPLE_HIGH_LEVEL,
} = require("../renderers/plantuml");

test("encodePlantuml produces a stable non-empty plantuml token", () => {
  const a = encodePlantuml("@startuml\nA -> B\n@enduml");
  const b = encodePlantuml("A -> B");
  assert.ok(a.length > 8);
  assert.match(a, /^[0-9A-Za-z\-_]+$/);
  assert.equal(a, b, "normalize wraps bare snippets the same way");
});

test("plantumlViewLinks expose svg/png/uml URLs a human can open", () => {
  const links = plantumlViewLinks(SAMPLE_HIGH_LEVEL);
  assert.equal(links.implemented, true);
  assert.match(links.svgUrl, /^https:\/\/www\.plantuml\.com\/plantuml\/svg\//);
  assert.match(links.pngUrl, /\/png\//);
  assert.match(links.umlUrl, /\/uml\//);
  assert.ok(links.source.includes("@startuml"));
});

test("renderPlantuml marks viewing as implemented", async () => {
  const out = await renderPlantuml("Alice -> Bob : hello");
  assert.equal(out.implemented, true);
  assert.equal(out.format, "svg");
  assert.ok(out.url.includes("/svg/"));
});
