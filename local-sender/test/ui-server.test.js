const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const { startUiServer, stopUiServer, getUiServerState } = require("../ui-server");

const TEST_PORT = 18790;

test("startUiServer serves the shared UI and stopUiServer releases the port", async () => {
  await stopUiServer();
  const started = await startUiServer({ port: TEST_PORT });
  assert.equal(started.port, TEST_PORT);
  assert.equal(started.url, `http://127.0.0.1:${TEST_PORT}`);
  assert.ok(getUiServerState());

  const html = await new Promise((resolve, reject) => {
    http.get(started.url, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    }).on("error", reject);
  });
  assert.match(html, /Black Rabbit/);

  const again = await startUiServer({ port: TEST_PORT });
  assert.equal(again.port, started.port);

  await stopUiServer();
  assert.equal(getUiServerState(), null);
});

test("startUiServer rejects a second different port while running", async () => {
  await stopUiServer();
  await startUiServer({ port: TEST_PORT });
  await assert.rejects(
    () => startUiServer({ port: TEST_PORT + 1 }),
    /already running/
  );
  await stopUiServer();
});
