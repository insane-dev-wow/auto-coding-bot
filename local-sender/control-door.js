/*
 * Operator control door: observe / start / steer / pause / resume / cancel /
 * guideline / status. Routes architecture locally; other kinds to the friend
 * using REMOTE_TYPIST_* from local-sender/.env (never from chat).
 */

const { validateJob, KIND_TO_BOT, DEFAULT_KIND } = require("@remote-typist/core");
const {
  runPipeline,
  EXCALIDRAW_URL,
} = require("@remote-typist/architecture-bot");

function friendConfigFromEnv(env = process.env) {
  const server = String(env.REMOTE_TYPIST_SERVER || "http://127.0.0.1:8787").replace(/\/$/, "");
  const token = String(env.REMOTE_TYPIST_TOKEN || "").trim();
  return { server, token, configured: Boolean(token) };
}

function architectureLlmFromEnv(env = process.env) {
  const apiKey = String(env.ARCHITECTURE_LLM_API_KEY || "").trim();
  const baseUrl = String(env.ARCHITECTURE_LLM_BASE_URL || "").trim();
  const model = String(env.ARCHITECTURE_LLM_MODEL || "").trim();
  return {
    apiKey,
    baseUrl: baseUrl || undefined,
    model: model || undefined,
    configured: Boolean(apiKey),
  };
}

/**
 * In-memory ledger for the active operator-controlled session.
 */
function createControlState() {
  return {
    jobId: null,
    kind: null,
    bot: null,
    status: "idle",
    step: null,
    lastEvent: null,
    events: [],
    local: false,
    planSource: null,
    startedAt: null,
  };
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

function pushLocalEvent(state, event) {
  const payload = Object.assign({ at: new Date().toISOString() }, event);
  state.events.push(payload);
  state.lastEvent = payload;
  if (event.type === "job.done") {
    state.status = event.status || "done";
  } else if (event.type === "job.started") {
    state.status = "running";
  } else if (event.type === "job.paused") {
    state.status = "paused";
  } else if (event.type === "job.resumed") {
    state.status = "running";
  }
  if (event.step) state.step = event.step;
  return payload;
}

function createControlDoor(deps = {}) {
  const state = createControlState();
  const getFriend = deps.getFriend || (() => friendConfigFromEnv());
  const getArchLlm = deps.getArchLlm || (() => architectureLlmFromEnv());
  const runArch = deps.runPipeline || runPipeline;
  const proxy = deps.proxyJson || proxyJson;

  function snapshot() {
    return {
      jobId: state.jobId,
      kind: state.kind,
      bot: state.bot,
      status: state.status,
      step: state.step,
      lastEvent: state.lastEvent,
      planSource: state.planSource,
      local: state.local,
      startedAt: state.startedAt,
      eventCount: state.events.length,
    };
  }

  async function observe(body = {}) {
    const kind = typeof body.kind === "string" && body.kind.trim()
      ? body.kind.trim()
      : DEFAULT_KIND;
    const paths = Array.isArray(body.paths) ? body.paths.map(String) : [];

    if (kind === "architecture") {
      return {
        status: 200,
        data: {
          kind,
          surface: "operator",
          note: "Architecture runs on the operator PC; no friend observe payload.",
        },
      };
    }

    const friend = getFriend();
    if (!friend.configured) {
      return {
        status: 400,
        data: {
          error: "friend_token_missing",
          message: "Set REMOTE_TYPIST_TOKEN in local-sender/.env",
        },
      };
    }

    const proxied = await proxy(
      `${friend.server}/api/observe`,
      friend.token,
      "POST",
      { kind, paths, options: body.options || {} }
    );
    return proxied;
  }

  async function start(body = {}) {
    const envelope = {
      kind: body.kind,
      prompt: body.prompt || body.problem,
      problem: body.problem || body.prompt,
      plan: body.plan,
      planSource: body.planSource || (body.plan ? "operator" : undefined),
      options: body.options && typeof body.options === "object" ? body.options : {},
      setup: body.setup,
      build: body.build,
      test: body.test,
      files: body.files,
      repo: body.repo,
    };

    // Control-door start requires a plan for architecture; System design tab
    // keeps using /api/architecture/run without an envelope.
    const check = validateJob(envelope);
    if (!check.ok) {
      return { status: 400, data: { error: check.error, message: check.message } };
    }
    const job = check.job;

    if (job.kind === "architecture") {
      if (state.status === "running" && state.local && state.kind === "architecture") {
        return { status: 409, data: { error: "architecture_busy" } };
      }
      const jobId = `arch-${Date.now().toString(36)}`;
      state.jobId = jobId;
      state.kind = "architecture";
      state.bot = KIND_TO_BOT.architecture;
      state.local = true;
      state.planSource = job.planSource || "operator";
      state.startedAt = new Date().toISOString();
      state.events = [];
      state.step = "package";
      pushLocalEvent(state, { type: "job.started", jobId, kind: "architecture" });

      const result = await runArch({
        problem: job.prompt,
        prompt: job.prompt,
        plan: job.plan,
        apiKey: undefined,
        options: job.options,
      });

      if (result.error) {
        pushLocalEvent(state, {
          type: "job.done",
          status: "failed",
          summary: result.error,
        });
        return { status: 502, data: { jobId, error: result.error, ...result } };
      }

      pushLocalEvent(state, {
        type: "architecture.package",
        step: "package",
      });
      pushLocalEvent(state, {
        type: "job.done",
        status: "success",
        summary: "Architecture package ready.",
      });
      return {
        status: 200,
        data: {
          jobId,
          kind: "architecture",
          ...result,
          excalidrawOpenUrl: EXCALIDRAW_URL,
          status: snapshot(),
        },
      };
    }

    const friend = getFriend();
    if (!friend.configured) {
      return {
        status: 400,
        data: {
          error: "friend_token_missing",
          message: "Set REMOTE_TYPIST_TOKEN in local-sender/.env",
        },
      };
    }

    const proxied = await proxy(`${friend.server}/api/job`, friend.token, "POST", job);
    if (proxied.status >= 200 && proxied.status < 300) {
      state.jobId = proxied.data.jobId || null;
      state.kind = job.kind;
      state.bot = job.bot;
      state.local = false;
      state.planSource = job.planSource || null;
      state.status = "running";
      state.step = null;
      state.startedAt = new Date().toISOString();
      state.events = [];
      state.lastEvent = { type: "job.started", jobId: state.jobId, at: state.startedAt };
    }
    return {
      status: proxied.status,
      data: { ...proxied.data, kind: job.kind, status: snapshot() },
    };
  }

  async function controlAction(action, body = {}) {
    const jobId = body.jobId || state.jobId;
    if (!jobId) return { status: 400, data: { error: "jobId required" } };

    if (state.local && state.jobId === jobId) {
      if (action === "cancel") {
        pushLocalEvent(state, { type: "job.done", status: "failed", summary: "Cancelled." });
        return { status: 200, data: { ok: true, status: snapshot() } };
      }
      if (action === "pause") {
        pushLocalEvent(state, { type: "job.paused" });
        return { status: 200, data: { ok: true, status: snapshot() } };
      }
      if (action === "resume") {
        pushLocalEvent(state, { type: "job.resumed" });
        return { status: 200, data: { ok: true, status: snapshot() } };
      }
      if (action === "steer") {
        return {
          status: 400,
          data: { error: "steer_unsupported", message: "Local architecture jobs do not support steer" },
        };
      }
      if (action === "guideline") {
        return {
          status: 400,
          data: { error: "guideline_unsupported", message: "Guidelines apply to review jobs on the friend PC" },
        };
      }
    }

    const friend = getFriend();
    if (!friend.configured) {
      return {
        status: 400,
        data: {
          error: "friend_token_missing",
          message: "Set REMOTE_TYPIST_TOKEN in local-sender/.env",
        },
      };
    }

    let payload;
    if (action === "steer") {
      payload = {
        problem: body.prompt || body.problem || body.steer,
        prompt: body.prompt || body.problem || body.steer,
        plan: body.plan,
      };
    } else if (action === "guideline") {
      payload = {
        mode: body.mode === "replace" ? "replace" : "append",
        text: typeof body.text === "string" ? body.text : "",
      };
    }

    const pathAction = action === "guideline" ? "guideline" : action;
    const proxied = await proxy(
      `${friend.server}/api/job/${encodeURIComponent(jobId)}/${pathAction}`,
      friend.token,
      "POST",
      payload
    );
    if (proxied.status >= 200 && proxied.status < 300) {
      if (action === "pause") state.status = "paused";
      if (action === "resume") state.status = "running";
      if (action === "cancel") state.status = "cancelled";
      state.lastEvent = {
        type: action === "guideline" ? `guideline.${payload.mode === "replace" ? "replaced" : "appended"}` : `job.${action === "steer" ? "steering" : action}`,
        at: new Date().toISOString(),
      };
    }
    return { status: proxied.status, data: { ...proxied.data, status: snapshot() } };
  }

  return {
    state,
    snapshot,
    observe,
    start,
    steer: (body) => controlAction("steer", body),
    pause: (body) => controlAction("pause", body),
    resume: (body) => controlAction("resume", body),
    cancel: (body) => controlAction("cancel", body),
    guideline: (body) => controlAction("guideline", body),
    status: () => ({ status: 200, data: snapshot() }),
    friendConfigFromEnv,
    architectureLlmFromEnv,
    getFriend,
    getArchLlm,
  };
}

module.exports = {
  createControlDoor,
  friendConfigFromEnv,
  architectureLlmFromEnv,
  createControlState,
};
