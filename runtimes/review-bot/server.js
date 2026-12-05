#!/usr/bin/env node
/*
 * Review-bot friend listener: github-review and pad-review jobs.
 * Default port 8789 (vscode-bot keeps 8787). Override with REVIEW_BOT_PORT.
 */
const http = require("http");
const path = require("path");
const fs = require("fs");
const { validateJob, PORTS } = require("@remote-typist/core");
const { createExtensionBridge } = require("./extension-bridge");
const { runReviewPlan } = require("./runner");
const {
  replaceGuidelines,
  appendGuidelines,
  loadGuidelines,
} = require("./guidelines");

const PORT = Number(process.env.REVIEW_BOT_PORT || 8789);
const TOKEN = process.env.REMOTE_TYPIST_TOKEN || process.env.TOKEN || "CHANGE-ME";
const DATA_DIR = process.env.REVIEW_BOT_DATA
  || path.join(require("os").homedir(), ".remote-typist");
const BRIDGE_PORT = Number(process.env.REVIEW_EXTENSION_WS_PORT || 8791);

const jobs = new Map();
const subscribers = new Map();
const cancelled = new Set();
const paused = new Set();
let activeJobId = null;
let dragInProgress = false;

const bridge = createExtensionBridge({ port: BRIDGE_PORT });

function tokenOk(req) {
  if (!TOKEN || TOKEN === "CHANGE-ME") return false;
  return (req.headers.authorization || "") === `Bearer ${TOKEN}`;
}

function json(res, code, value) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function publish(jobId, event) {
  const record = jobs.get(jobId);
  if (!record) return;
  const payload = Object.assign({ at: new Date().toISOString() }, event);
  record.events.push(payload);
  if (event.type === "job.done") {
    record.status = event.status || "done";
    if (activeJobId === jobId) activeJobId = null;
  }
  const line = `data: ${JSON.stringify(payload)}\n\n`;
  const set = subscribers.get(jobId);
  if (set) for (const res of set) res.write(line);
}

function isFinished(record) {
  return record && (record.status === "success" || record.status === "failed" || record.status === "cancelled");
}

async function waitIfPaused(jobId) {
  while (paused.has(jobId) && !cancelled.has(jobId)) {
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function handleRequest(req, res) {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

  if (url.pathname === "/health" && req.method === "GET") {
    return json(res, 200, {
      ok: true,
      bot: "review",
      extensionConnected: bridge.connected(),
      busy: Boolean(activeJobId),
    });
  }

  if (!tokenOk(req)) {
    return json(res, 401, {
      error: TOKEN === "CHANGE-ME"
        ? "REMOTE_TYPIST_TOKEN is unset or still CHANGE-ME"
        : "invalid bearer token",
    });
  }

  if (url.pathname === "/api/observe" && req.method === "POST") {
    try {
      const snapshot = await bridge.readVisible();
      return json(res, 200, {
        kind: "github-review",
        surface: "browser",
        ...snapshot,
      });
    } catch (err) {
      return json(res, 503, { error: "extension_unavailable", message: String(err.message || err) });
    }
  }

  if (url.pathname === "/api/job" && req.method === "POST") {
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch (err) {
      return json(res, 400, { error: `invalid JSON: ${err.message}` });
    }
    const check = validateJob(body);
    if (!check.ok) return json(res, 400, { error: check.error, message: check.message });
    const job = check.job;
    if (job.kind !== "github-review" && job.kind !== "pad-review") {
      return json(res, 400, {
        error: "wrong_runtime",
        message: `review-bot handles github-review and pad-review only (got ${job.kind})`,
      });
    }
    if (activeJobId && jobs.has(activeJobId) && !isFinished(jobs.get(activeJobId))) {
      return json(res, 409, { error: "another job is already running", jobId: activeJobId });
    }

    const jobId = `review-${Date.now().toString(36)}`;
    jobs.set(jobId, {
      status: "queued",
      events: [],
      kind: job.kind,
      problem: job.prompt,
      plan: job.plan,
    });
    activeJobId = jobId;
    json(res, 202, { jobId, status: "queued", kind: job.kind });

    (async () => {
      const record = jobs.get(jobId);
      record.status = "running";
      publish(jobId, { type: "job.started", jobId, kind: job.kind });
      await waitIfPaused(jobId);
      if (cancelled.has(jobId)) {
        publish(jobId, { type: "job.done", status: "failed", summary: "Cancelled." });
        return;
      }
      await runReviewPlan({
        plan: job.plan,
        bridge,
        bus: (event) => publish(jobId, event),
        shouldStop: () => cancelled.has(jobId),
      });
    })().catch((err) => {
      publish(jobId, { type: "error", message: String(err.message || err) });
      publish(jobId, { type: "job.done", status: "failed", summary: String(err.message || err) });
    });
    return;
  }

  const eventsMatch = url.pathname.match(/^\/api\/job\/([^/]+)\/events$/);
  if (eventsMatch && req.method === "GET") {
    const jobId = eventsMatch[1];
    const record = jobs.get(jobId);
    if (!record) return json(res, 404, { error: "unknown job" });
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    const since = Math.max(0, Math.floor(Number(url.searchParams.get("since")) || 0));
    for (const event of record.events.slice(since)) {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    }
    const set = subscribers.get(jobId) || new Set();
    set.add(res);
    subscribers.set(jobId, set);
    req.on("close", () => set.delete(res));
    return;
  }

  const pauseMatch = url.pathname.match(/^\/api\/job\/([^/]+)\/pause$/);
  if (pauseMatch && req.method === "POST") {
    const jobId = pauseMatch[1];
    if (!jobs.has(jobId) || isFinished(jobs.get(jobId))) return json(res, 409, { error: "not controllable" });
    paused.add(jobId);
    publish(jobId, { type: "job.paused" });
    return json(res, 202, { jobId, status: "paused" });
  }

  const resumeMatch = url.pathname.match(/^\/api\/job\/([^/]+)\/resume$/);
  if (resumeMatch && req.method === "POST") {
    const jobId = resumeMatch[1];
    if (!jobs.has(jobId) || isFinished(jobs.get(jobId))) return json(res, 409, { error: "not controllable" });
    paused.delete(jobId);
    publish(jobId, { type: "job.resumed" });
    return json(res, 202, { jobId, status: "running" });
  }

  const cancelMatch = url.pathname.match(/^\/api\/job\/([^/]+)\/cancel$/);
  if (cancelMatch && req.method === "POST") {
    const jobId = cancelMatch[1];
    if (!jobs.has(jobId) || isFinished(jobs.get(jobId))) return json(res, 409, { error: "not controllable" });
    cancelled.add(jobId);
    paused.delete(jobId);
    publish(jobId, { type: "job.done", status: "failed", summary: "Cancelled." });
    return json(res, 202, { jobId, status: "cancelled" });
  }

  const guidelineMatch = url.pathname.match(/^\/api\/job\/([^/]+)\/guideline$/);
  if (guidelineMatch && req.method === "POST") {
    const jobId = guidelineMatch[1];
    const record = jobs.get(jobId);
    if (!record) return json(res, 404, { error: "unknown job" });
    let body;
    try {
      body = JSON.parse(await readBody(req) || "{}");
    } catch (err) {
      return json(res, 400, { error: `invalid JSON: ${err.message}` });
    }
    const apply = () => {
      const mode = body.mode === "replace" ? "replace" : "append";
      const result = mode === "replace"
        ? replaceGuidelines(DATA_DIR, jobId, body.text || "")
        : appendGuidelines(DATA_DIR, jobId, body.text || "", { ambiguous: Boolean(body.ambiguous) });
      publish(jobId, { type: result.eventType });
      return json(res, 200, { jobId, guidelines: result.ledger });
    };
    if (dragInProgress) {
      // Wait briefly for the current drag to end (guideline replace rule).
      const started = Date.now();
      while (dragInProgress && Date.now() - started < 8000) {
        await new Promise((r) => setTimeout(r, 50));
      }
    }
    return apply();
  }

  json(res, 404, { error: "not found" });
}

async function main() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  await bridge.start();
  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      if (!res.headersSent) json(res, 500, { error: String(err.message || err) });
    });
  });
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`review-bot listening on http://127.0.0.1:${PORT}`);
    console.log(`chrome extension WebSocket ws://127.0.0.1:${BRIDGE_PORT}`);
  });
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = {
  handleRequest,
  jobs,
  bridge,
  DATA_DIR,
  setDragInProgress(value) {
    dragInProgress = Boolean(value);
  },
};
