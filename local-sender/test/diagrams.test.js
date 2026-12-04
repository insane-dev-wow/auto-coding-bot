const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const { startUiServer, stopUiServer } = require("../ui-server");

const TEST_PORT = 18791;

function request(port, method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : JSON.stringify(body);
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method,
        headers: payload
          ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }
          : {},
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let data = {};
          try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { raw: text }; }
          resolve({ status: res.statusCode, data });
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test("operator UI can preview PlantUML and get open-in-tool URLs", async () => {
  await stopUiServer();
  await startUiServer({ port: TEST_PORT });
  try {
    const sample = await request(TEST_PORT, "GET", "/api/diagrams/plantuml/sample");
    assert.equal(sample.status, 200);
    assert.equal(sample.data.implemented, true);
    assert.match(sample.data.svgUrl, /plantuml\/svg\//);
    assert.match(sample.data.editUrl, /plantuml\/uml\//);
    assert.match(sample.data.source, /@startuml/);

    const custom = await request(TEST_PORT, "POST", "/api/diagrams/plantuml", {
      source: "A -> B : hello",
    });
    assert.equal(custom.status, 200);
    assert.ok(custom.data.pngUrl.includes("/png/"));

    const prevKey = process.env.ARCHITECTURE_LLM_API_KEY;
    delete process.env.ARCHITECTURE_LLM_API_KEY;
    try {
      const cfg = await request(TEST_PORT, "GET", "/api/architecture/config");
      assert.equal(cfg.status, 200);
      assert.equal(cfg.data.configured, false);

      const missingKey = await request(TEST_PORT, "POST", "/api/architecture/run", {
        problem: "Design a URL shortener",
      });
      assert.equal(missingKey.status, 400);
      assert.match(missingKey.data.error, /ARCHITECTURE_LLM_API_KEY/);
    } finally {
      if (prevKey === undefined) delete process.env.ARCHITECTURE_LLM_API_KEY;
      else process.env.ARCHITECTURE_LLM_API_KEY = prevKey;
    }

    const excalidraw = await request(TEST_PORT, "GET", "/api/architecture/excalidraw");
    assert.equal(excalidraw.status, 200);
    assert.match(excalidraw.data.openUrl, /excalidraw\.com/);
  } finally {
    await stopUiServer();
  }
});
