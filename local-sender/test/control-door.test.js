const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const http = require("http");
const { createControlDoor } = require("../control-door");
const { startUiServer, stopUiServer } = require("../ui-server");

const FIXTURES = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, "..", "..", "packages", "core", "test", "fixtures", "operator-plan-examples.json"),
    "utf8"
  )
);

const CONTROL_PORT = 18791;
const MOCK_PORT = 18788;

function startMockFriend() {
  const jobs = new Map();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${MOCK_PORT}`);
    const send = (code, value) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if ((req.headers.authorization || "") !== "Bearer test-token") {
      return send(401, { error: "unauthorized" });
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = raw ? JSON.parse(raw) : {};

    if (url.pathname === "/api/observe" && req.method === "POST") {
      return send(200, { kind: body.kind || "vscode-coding", tree: ["a.js"], files: { "a.js": "1\n" } });
    }
    if (url.pathname === "/api/job" && req.method === "POST") {
      if ([...jobs.values()].some((j) => j.running)) return send(409, { error: "busy" });
      const jobId = `job-${jobs.size + 1}`;
      jobs.set(jobId, { running: true, body });
      return send(202, { jobId, status: "queued", kind: body.kind });
    }
    const steer = url.pathname.match(/^\/api\/job\/([^/]+)\/steer$/);
    if (steer) return send(202, { jobId: steer[1], status: "steering", plan: Boolean(body.plan) });
    const action = url.pathname.match(/^\/api\/job\/([^/]+)\/(pause|resume|cancel|guideline)$/);
    if (action) return send(200, { jobId: action[1], action: action[2], body });
    return send(404, { error: "not found" });
  });
  return new Promise((resolve) => {
    server.listen(MOCK_PORT, "127.0.0.1", () => resolve(server));
  });
}

test("control door rejects unknown kind and missing plan", async () => {
  const door = createControlDoor({
    getFriend: () => ({ server: `http://127.0.0.1:${MOCK_PORT}`, token: "test-token", configured: true }),
  });
  const badKind = await door.start({ kind: "nope", prompt: "x", plan: {} });
  assert.equal(badKind.status, 400);
  assert.equal(badKind.data.error, "unknown_kind");

  const needPlan = await door.start({ kind: "github-review", prompt: "review it" });
  assert.equal(needPlan.status, 400);
  assert.equal(needPlan.data.error, "plan_required");
});

test("control door observe and start proxy to friend with env token", async () => {
  const mock = await startMockFriend();
  try {
    const door = createControlDoor({
      getFriend: () => ({
        server: `http://127.0.0.1:${MOCK_PORT}`,
        token: "test-token",
        configured: true,
      }),
    });

    const observed = await door.observe({ kind: "vscode-coding", paths: ["a.js"] });
    assert.equal(observed.status, 200);
    assert.deepEqual(observed.data.tree, ["a.js"]);

    const started = await door.start(FIXTURES["vscode-coding"]);
    assert.equal(started.status, 202);
    assert.equal(started.data.kind, "vscode-coding");
    assert.ok(started.data.jobId);

    const status = door.status();
    assert.equal(status.data.kind, "vscode-coding");
    assert.equal(status.data.jobId, started.data.jobId);

    const steered = await door.steer({
      jobId: started.data.jobId,
      prompt: "also add docs",
      plan: FIXTURES["vscode-coding"].plan,
    });
    assert.equal(steered.status, 202);
  } finally {
    await new Promise((resolve) => mock.close(resolve));
  }
});

test("control door runs architecture locally from operator plan", async () => {
  const door = createControlDoor({
    getFriend: () => ({ server: "http://127.0.0.1:9", token: "", configured: false }),
    runPipeline: async (job) => {
      assert.ok(job.plan);
      assert.equal(job.apiKey, undefined);
      return {
        package: { summary: job.plan.summary },
        diagrams: {},
        narration: {},
        whiteboard: { elements: [] },
        error: null,
      };
    },
  });

  const started = await door.start(FIXTURES.architecture);
  assert.equal(started.status, 200);
  assert.equal(started.data.kind, "architecture");
  assert.match(started.data.jobId, /^arch-/);
  assert.equal(started.data.package.summary, FIXTURES.architecture.plan.summary);
  assert.equal(door.status().data.local, true);
});

test("ui-server exposes /api/control/* family", async () => {
  await stopUiServer();
  const started = await startUiServer({ port: CONTROL_PORT });
  try {
    const statusRes = await fetch(`${started.url}/api/control/status`, {
      headers: { host: `127.0.0.1:${CONTROL_PORT}` },
    });
    assert.equal(statusRes.status, 200);
    const status = await statusRes.json();
    assert.equal(status.status, "idle");

    const bad = await fetch(`${started.url}/api/control/start`, {
      method: "POST",
      headers: {
        host: `127.0.0.1:${CONTROL_PORT}`,
        origin: `http://127.0.0.1:${CONTROL_PORT}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ kind: "github-review", prompt: "x" }),
    });
    assert.equal(bad.status, 400);
    const body = await bad.json();
    assert.equal(body.error, "plan_required");
  } finally {
    await stopUiServer();
  }
});
