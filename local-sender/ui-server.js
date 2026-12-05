#!/usr/bin/env node
/*
 * Local control UI for Remote Typist.
 *
 *   node ui-server.js
 *   open http://127.0.0.1:8790
 *
 * Proxies job start / events / pause / resume / cancel / steer / speed to the
 * friend machine and enriches the SSE stream with EN + FR first-person narration.
 *
 * Also usable as a library (Electron desktop shell):
 *   const { startUiServer, stopUiServer } = require("./ui-server");
 *   const { port, url } = await startUiServer();
 */

const http = require("http");
const fs = require("fs");
const path = require("path");
const { PORTS } = require("@remote-typist/core");
const {
  plantumlViewLinks,
  SAMPLE_HIGH_LEVEL,
  runPipeline,
  EXCALIDRAW_URL,
} = require("@remote-typist/architecture-bot");
const { narratePair } = require("./narration");
const { createControlDoor } = require("./control-door");

const controlDoor = createControlDoor();

const DEFAULT_PORT = Number(process.env.UI_PORT || PORTS.operatorUi);
const UI_DIR = path.join(__dirname, "ui");
const EXAMPLE_JOB = path.join(__dirname, "example-job.json");
const ENV_FILE = path.join(__dirname, ".env");
const MAX_BODY_BYTES = 12 * 1024 * 1024;

/** Load local-sender/.env into process.env (does not override existing vars). */
function loadLocalEnv(filePath = ENV_FILE) {
  if (!fs.existsSync(filePath)) return;
  const text = fs.readFileSync(filePath, "utf8");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (Object.prototype.hasOwnProperty.call(process.env, key)) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

loadLocalEnv();

function architectureLlmConfig() {
  const apiKey = String(process.env.ARCHITECTURE_LLM_API_KEY || "").trim();
  const baseUrl = String(process.env.ARCHITECTURE_LLM_BASE_URL || "").trim();
  const model = String(process.env.ARCHITECTURE_LLM_MODEL || "").trim();
  return {
    apiKey,
    baseUrl: baseUrl || undefined,
    model: model || undefined,
    configured: Boolean(apiKey),
  };
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

/** @type {{ server: import("http").Server, port: number, url: string } | null} */
let active = null;

function json(res, code, value) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw) return {};
  return JSON.parse(raw);
}

function allowlistsForPort(port) {
  return {
    hosts: new Set([`127.0.0.1:${port}`, `localhost:${port}`]),
    origins: new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]),
  };
}

/**
 * Reject requests that did not come from this UI. Another web page open in the
 * same browser could otherwise post to 127.0.0.1 and use the proxy.
 */
function rejectForeignRequest(req, res, allowed) {
  if (!allowed.hosts.has(String(req.headers.host || "").toLowerCase())) {
    json(res, 403, { error: "unexpected Host header" });
    return true;
  }
  const origin = req.headers.origin;
  if (origin && !allowed.origins.has(origin)) {
    json(res, 403, { error: "cross-origin requests are not allowed" });
    return true;
  }
  if (req.method === "POST" && !/^application\/json\b/i.test(String(req.headers["content-type"] || ""))) {
    json(res, 415, { error: "content-type must be application/json" });
    return true;
  }
  return false;
}

function serveStatic(req, res) {
  let rel = req.url === "/" ? "/index.html" : req.url.split("?")[0];
  rel = path.normalize(rel).replace(/^(\.\.[/\\])+/, "");
  const file = path.join(UI_DIR, rel);
  if (!file.startsWith(UI_DIR)) {
    res.writeHead(403);
    return res.end("forbidden");
  }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404);
    return res.end("not found");
  }
  const ext = path.extname(file);
  res.writeHead(200, { "content-type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
}

async function proxyJson(friendUrl, token, method, body) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const response = await fetch(friendUrl, { method, headers, body: payload });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch (_) {
    data = { raw: text };
  }
  return { status: response.status, data };
}

function createRequestHandler(port) {
  const allowed = allowlistsForPort(port);
  return async function handleRequest(req, res) {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);

    try {
      if (rejectForeignRequest(req, res, allowed)) return;

      if (url.pathname === "/api/example-job" && req.method === "GET") {
        return json(res, 200, JSON.parse(fs.readFileSync(EXAMPLE_JOB, "utf8")));
      }

      // Architecture diagrams: encode PlantUML so the operator can view/open in tools.
      if (url.pathname === "/api/diagrams/plantuml/sample" && req.method === "GET") {
        return json(res, 200, plantumlViewLinks(SAMPLE_HIGH_LEVEL));
      }
      if (url.pathname === "/api/diagrams/plantuml" && req.method === "POST") {
        const body = await readJson(req);
        const source = typeof body.source === "string" ? body.source : "";
        if (!source.trim()) return json(res, 400, { error: "source required" });
        try {
          return json(res, 200, plantumlViewLinks(source, { server: body.server }));
        } catch (err) {
          return json(res, 400, { error: String(err.message || err) });
        }
      }

      // System design interview assist (LLM → PlantUML views → Excalidraw).
      // LLM credentials come from local-sender/.env (ARCHITECTURE_LLM_*), not the browser.
      if (url.pathname === "/api/architecture/config" && req.method === "GET") {
        const cfg = architectureLlmConfig();
        return json(res, 200, {
          configured: cfg.configured,
          baseUrl: cfg.baseUrl || "https://api.anthropic.com/v1",
          model: cfg.model || "claude-opus-5-5",
          envFile: "local-sender/.env",
        });
      }
      if (url.pathname === "/api/architecture/run" && req.method === "POST") {
        const body = await readJson(req);
        const problem = typeof body.problem === "string" ? body.problem.trim() : "";
        if (!problem) return json(res, 400, { error: "problem required" });
        const cfg = architectureLlmConfig();
        if (!cfg.apiKey) {
          return json(res, 400, {
            error: "ARCHITECTURE_LLM_API_KEY missing — set it in local-sender/.env (see .env.example)",
          });
        }
        const result = await runPipeline({
          problem,
          apiKey: cfg.apiKey,
          baseUrl: (typeof body.baseUrl === "string" && body.baseUrl.trim()) || cfg.baseUrl,
          model: (typeof body.model === "string" && body.model.trim()) || cfg.model,
          options: body.options && typeof body.options === "object" ? body.options : {},
        });
        if (result.error) return json(res, 502, result);
        return json(res, 200, { ...result, excalidrawOpenUrl: EXCALIDRAW_URL });
      }
      if (url.pathname === "/api/architecture/excalidraw" && req.method === "GET") {
        return json(res, 200, { openUrl: EXCALIDRAW_URL });
      }

      if (url.pathname === "/api/proxy/health" && req.method === "POST") {
        const { server: friend, token } = await readJson(req);
        if (!friend) return json(res, 400, { error: "server required" });
        // With the token the friend PC also reports its repo root and model.
        const proxied = await proxyJson(`${String(friend).replace(/\/$/, "")}/health`, token, "GET");
        return json(res, proxied.status, proxied.data);
      }

      if (url.pathname === "/api/proxy/job" && req.method === "POST") {
        const body = await readJson(req);
        const friend = String(body.server || "").replace(/\/$/, "");
        if (!friend || !body.token) return json(res, 400, { error: "server and token required" });
        const job = body.job || {};
        const prompt = typeof job.prompt === "string" ? job.prompt : job.problem;
        if (!job || (typeof prompt !== "string" || !prompt)) {
          return json(res, 400, { error: "job.problem or job.prompt required" });
        }
        const proxied = await proxyJson(`${friend}/api/job`, body.token, "POST", job);
        return json(res, proxied.status, proxied.data);
      }

      // Operator control door (planner + UI). Token comes from local-sender/.env.
      if (url.pathname === "/api/control/observe" && req.method === "POST") {
        const body = await readJson(req);
        const result = await controlDoor.observe(body);
        return json(res, result.status, result.data);
      }
      if (url.pathname === "/api/control/start" && req.method === "POST") {
        const body = await readJson(req);
        const result = await controlDoor.start(body);
        return json(res, result.status, result.data);
      }
      if (url.pathname === "/api/control/steer" && req.method === "POST") {
        const body = await readJson(req);
        const result = await controlDoor.steer(body);
        return json(res, result.status, result.data);
      }
      if (url.pathname === "/api/control/pause" && req.method === "POST") {
        const body = await readJson(req);
        const result = await controlDoor.pause(body);
        return json(res, result.status, result.data);
      }
      if (url.pathname === "/api/control/resume" && req.method === "POST") {
        const body = await readJson(req);
        const result = await controlDoor.resume(body);
        return json(res, result.status, result.data);
      }
      if (url.pathname === "/api/control/cancel" && req.method === "POST") {
        const body = await readJson(req);
        const result = await controlDoor.cancel(body);
        return json(res, result.status, result.data);
      }
      if (url.pathname === "/api/control/guideline" && req.method === "POST") {
        const body = await readJson(req);
        const result = await controlDoor.guideline(body);
        return json(res, result.status, result.data);
      }
      if (url.pathname === "/api/control/status" && req.method === "GET") {
        const result = controlDoor.status();
        return json(res, result.status, result.data);
      }

      const problemProxy = url.pathname.match(/^\/api\/proxy\/job\/([^/]+)\/problem$/);
      if (problemProxy && req.method === "POST") {
        const jobId = encodeURIComponent(decodeURIComponent(problemProxy[1]));
        const body = await readJson(req);
        const friend = String(body.server || "").replace(/\/$/, "");
        if (!friend || !body.token) return json(res, 400, { error: "server and token required" });
        if (!body.problem || typeof body.problem !== "string") {
          return json(res, 400, { error: "problem required" });
        }
        const proxied = await proxyJson(
          `${friend}/api/job/${jobId}/problem`,
          body.token,
          "POST",
          { problem: body.problem }
        );
        return json(res, proxied.status, proxied.data);
      }

      const steerProxy = url.pathname.match(/^\/api\/proxy\/job\/([^/]+)\/steer$/);
      if (steerProxy && req.method === "POST") {
        const jobId = encodeURIComponent(decodeURIComponent(steerProxy[1]));
        const body = await readJson(req);
        const friend = String(body.server || "").replace(/\/$/, "");
        if (!friend || !body.token) return json(res, 400, { error: "server and token required" });
        const proxied = await proxyJson(
          `${friend}/api/job/${jobId}/steer`,
          body.token,
          "POST",
          { problem: body.problem, prompt: body.prompt }
        );
        return json(res, proxied.status, proxied.data);
      }

      // A question about the project: answered as narration, with the code highlighted on the friend PC.
      const askProxy = url.pathname.match(/^\/api\/proxy\/job\/([^/]+)\/ask$/);
      if (askProxy && req.method === "POST") {
        const jobId = encodeURIComponent(decodeURIComponent(askProxy[1]));
        const body = await readJson(req);
        const friend = String(body.server || "").replace(/\/$/, "");
        if (!friend || !body.token) return json(res, 400, { error: "server and token required" });
        if (!body.question || typeof body.question !== "string") return json(res, 400, { error: "question required" });
        const proxied = await proxyJson(`${friend}/api/job/${jobId}/ask`, body.token, "POST", { question: body.question });
        return json(res, proxied.status, proxied.data);
      }

      // Live speed control: forwarded as-is; the friend PC validates and clamps.
      const optionsProxy = url.pathname.match(/^\/api\/proxy\/job\/([^/]+)\/options$/);
      if (optionsProxy && req.method === "POST") {
        const jobId = encodeURIComponent(decodeURIComponent(optionsProxy[1]));
        const body = await readJson(req);
        const friend = String(body.server || "").replace(/\/$/, "");
        if (!friend || !body.token) return json(res, 400, { error: "server and token required" });
        const proxied = await proxyJson(
          `${friend}/api/job/${jobId}/options`,
          body.token,
          "POST",
          { typingDelayMs: body.typingDelayMs, chunkChars: body.chunkChars }
        );
        return json(res, proxied.status, proxied.data);
      }

      const actionMatch = url.pathname.match(/^\/api\/proxy\/job\/([^/]+)\/(pause|resume|cancel)$/);
      if (actionMatch && req.method === "POST") {
        const jobId = encodeURIComponent(decodeURIComponent(actionMatch[1]));
        const action = actionMatch[2];
        const body = await readJson(req);
        const friend = String(body.server || "").replace(/\/$/, "");
        if (!friend || !body.token) return json(res, 400, { error: "server and token required" });
        const proxied = await proxyJson(`${friend}/api/job/${jobId}/${action}`, body.token, "POST");
        return json(res, proxied.status, proxied.data);
      }

      const eventsMatch = url.pathname.match(/^\/api\/proxy\/job\/([^/]+)\/events$/);
      if (eventsMatch && req.method === "POST") {
        const jobId = encodeURIComponent(decodeURIComponent(eventsMatch[1]));
        const body = await readJson(req);
        const friend = String(body.server || "").replace(/\/$/, "");
        if (!friend || !body.token) return json(res, 400, { error: "server and token required" });

        // Stop reading from the friend PC as soon as the browser goes away.
        const upstreamAbort = new AbortController();
        res.on("close", () => upstreamAbort.abort());

        // `since` skips events the page already has (used to read just an answer after a job has ended).
        const since = Math.max(0, Math.floor(Number(body.since) || 0));
        const upstream = await fetch(`${friend}/api/job/${jobId}/events${since ? `?since=${since}` : ""}`, {
          headers: { authorization: `Bearer ${body.token}` },
          signal: upstreamAbort.signal,
        });
        if (!upstream.ok || !upstream.body) {
          return json(res, upstream.status, { error: `upstream events failed: ${upstream.status}` });
        }

        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });

        const reader = upstream.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const blocks = buffer.split("\n\n");
            buffer = blocks.pop() || "";
            for (const block of blocks) {
              const line = block.split("\n").find((l) => l.startsWith("data: "));
              if (!line) continue;
              let event;
              try {
                event = JSON.parse(line.slice(6));
              } catch (_) {
                continue;
              }
              event.narration = narratePair(event);
              res.write(`data: ${JSON.stringify(event)}\n\n`);
            }
          }
        } catch (err) {
          if (!upstreamAbort.signal.aborted) throw err;
        }
        return res.end();
      }

      if (req.method === "GET") return serveStatic(req, res);
      json(res, 404, { error: "not found" });
    } catch (err) {
      if (!res.headersSent) json(res, 500, { error: String(err.message || err) });
      else res.end();
    }
  };
}

/**
 * Create an HTTP server for the operator UI without listening yet.
 * @param {{ port?: number }} [options]
 */
function createUiServer(options = {}) {
  const port = Number(options.port || DEFAULT_PORT);
  const server = http.createServer(createRequestHandler(port));
  return { server, port };
}

/**
 * Start the operator UI on loopback. Reuses an already-running instance.
 * @param {{ port?: number }} [options]
 * @returns {Promise<{ server: import("http").Server, port: number, url: string }>}
 */
function startUiServer(options = {}) {
  const wantedPort = Number(options.port || DEFAULT_PORT);
  if (active) {
    if (active.port !== wantedPort) {
      return Promise.reject(new Error(`UI server already running on port ${active.port}`));
    }
    return Promise.resolve(active);
  }

  const { server, port } = createUiServer({ port: wantedPort });
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      const url = `http://127.0.0.1:${port}`;
      active = { server, port, url };
      resolve(active);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "127.0.0.1");
  });
}

/**
 * Stop the operator UI started via startUiServer().
 * @returns {Promise<void>}
 */
function stopUiServer() {
  if (!active) return Promise.resolve();
  const { server } = active;
  active = null;
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

function getUiServerState() {
  return active;
}

if (require.main === module) {
  startUiServer()
    .then(({ url }) => {
      const cfg = architectureLlmConfig();
      console.log(`Remote Typist UI  →  ${url}`);
      console.log(`Open that URL to start, pause, resume, cancel, and change speed.`);
      console.log(
        cfg.configured
          ? "Architecture LLM key: loaded from local-sender/.env"
          : "Architecture LLM key: missing — set ARCHITECTURE_LLM_API_KEY in local-sender/.env"
      );
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

module.exports = {
  createUiServer,
  startUiServer,
  stopUiServer,
  getUiServerState,
  DEFAULT_PORT,
  // Backward-compatible aliases for older callers/tests.
  get server() {
    return active ? active.server : null;
  },
  get PORT() {
    return active ? active.port : DEFAULT_PORT;
  },
};
