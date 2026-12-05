/*
 * Shared protocol surface for operator UI and friend runtimes.
 * Bot-specific payloads stay in each runtime; this file owns the envelope.
 */

const BOT_KINDS = Object.freeze({
  vscode: "vscode",
  chrome: "chrome",
  review: "review",
  architecture: "architecture",
});

const DEFAULT_BOT = BOT_KINDS.vscode;

/** Operator-planned job kinds (Phase 1 envelope). */
const KINDS = Object.freeze([
  "vscode-coding",
  "github-review",
  "architecture",
  "pad-live-coding",
  "pad-review",
]);

const DEFAULT_KIND = "vscode-coding";

/** Map each job kind to the runtime bot that executes it. */
const KIND_TO_BOT = Object.freeze({
  "vscode-coding": BOT_KINDS.vscode,
  "github-review": BOT_KINDS.review,
  architecture: BOT_KINDS.architecture,
  "pad-live-coding": BOT_KINDS.chrome,
  "pad-review": BOT_KINDS.review,
});

/** Kinds that require an operator `plan` (unless a runtime opts into self-planning). */
const PLAN_REQUIRED_KINDS = Object.freeze([
  "github-review",
  "pad-review",
  "pad-live-coding",
  "architecture",
]);

/**
 * Architecture package keys in deliverables.js order, plus whiteboardBoxes.
 * Kept here so @remote-typist/core does not import architecture-bot.
 */
const ARCHITECTURE_PLAN_KEYS = Object.freeze([
  "problemUnderstanding",
  "clarifications",
  "requirements",
  "capacity",
  "architectureOverview",
  "technology",
  "umlHighLevel",
  "umlSequence",
  "umlEr",
  "umlDeployment",
  "apiDesign",
  "databaseDesign",
  "interviewNarration",
  "scalability",
  "tradeoffs",
  "interviewQa",
  "summary",
  "whiteboardBoxes",
]);

const PORTS = Object.freeze({
  friendListener: 8787,
  operatorUi: 8790,
  mockFriend: 8788,
});

const CONTROL_ACTIONS = Object.freeze([
  "steer",
  "pause",
  "resume",
  "cancel",
  "ask",
  "options",
]);

/** Common job lifecycle / control event types every bot should honor. */
const COMMON_EVENT_TYPES = Object.freeze([
  "job.started",
  "job.paused",
  "job.resumed",
  "job.done",
  "prompt.steering",
  "options.updated",
  "options.ignored",
  "answer.done",
]);

function isBotKind(value) {
  return Object.prototype.hasOwnProperty.call(BOT_KINDS, value);
}

function isKind(value) {
  return KINDS.includes(value);
}

function promptFromJob(job = {}) {
  if (typeof job.prompt === "string") return job.prompt;
  if (typeof job.problem === "string") return job.problem;
  return "";
}

/**
 * Resolve kind from a raw job.
 * - Explicit unknown kind → { error: "unknown_kind", kind: null }
 * - Missing kind + problem/prompt only → vscode-coding (backward compatible)
 */
function resolveKind(job = {}) {
  if (job.kind != null && String(job.kind).trim() !== "") {
    const kind = String(job.kind).trim();
    if (!isKind(kind)) {
      return { kind: null, error: "unknown_kind", message: `Unknown kind: ${kind}` };
    }
    return { kind, error: null, message: null };
  }
  return { kind: DEFAULT_KIND, error: null, message: null };
}

/**
 * Normalize a job envelope for multi-bot dispatch.
 * Unknown bot kinds still fall back to vscode for legacy `bot` field.
 * Unknown `kind` is NOT silently remapped — check resolveKind / validateJob.
 */
function normalizeJob(job = {}) {
  const prompt = promptFromJob(job);
  const resolved = resolveKind(job);
  // Explicit kind always drives the runtime bot. Legacy jobs that only set
  // `bot` (no kind) keep that bot; missing both defaults to vscode-coding/vscode.
  const kindWasSet = job.kind != null && String(job.kind).trim() !== "";
  const bot = kindWasSet && resolved.kind
    ? KIND_TO_BOT[resolved.kind]
    : BOT_KINDS[job.bot] || (resolved.kind ? KIND_TO_BOT[resolved.kind] : DEFAULT_BOT);
  const hasPlan = job.plan != null && typeof job.plan === "object";
  const planSource =
    typeof job.planSource === "string" && job.planSource
      ? job.planSource
      : hasPlan
        ? "operator"
        : undefined;

  return {
    ...job,
    kind: resolved.kind,
    kindError: resolved.error,
    kindErrorMessage: resolved.message,
    bot,
    prompt,
    problem: prompt,
    planSource,
    plan: hasPlan ? job.plan : job.plan === null ? null : undefined,
    options: job.options && typeof job.options === "object" ? job.options : {},
  };
}

function isCodingStep(step, { pad = false } = {}) {
  if (!step || typeof step !== "object") return "each step must be an object";
  const file = typeof step.file === "string" ? step.file.trim() : "";
  if (!file) return "step.file is required";
  if (pad && file !== "pad-editor") {
    return 'pad-live-coding steps must use file "pad-editor"';
  }
  const startLine = Number(step.startLine);
  const endLine = Number(step.endLine);
  if (!Number.isFinite(startLine) || startLine < 1) {
    return "step.startLine must be a 1-based number";
  }
  if (!Number.isFinite(endLine) || endLine < startLine) {
    return "step.endLine must be >= startLine";
  }
  if (typeof step.text !== "string") return "step.text must be a string";
  return null;
}

function validateCodingPlan(plan, { pad = false } = {}) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
    return { ok: false, error: "invalid_plan", message: "plan must be an object" };
  }
  if (pad) {
    if (plan.surface != null && plan.surface !== "pad-editor") {
      return {
        ok: false,
        error: "invalid_plan",
        message: 'pad-live-coding plan.surface must be "pad-editor"',
      };
    }
  }
  if (!Array.isArray(plan.steps)) {
    return { ok: false, error: "invalid_plan", message: "plan.steps must be an array" };
  }
  for (let i = 0; i < plan.steps.length; i++) {
    const err = isCodingStep(plan.steps[i], { pad });
    if (err) {
      return { ok: false, error: "invalid_plan", message: `plan.steps[${i}]: ${err}` };
    }
  }
  if (plan.highlights != null && !Array.isArray(plan.highlights)) {
    return { ok: false, error: "invalid_plan", message: "plan.highlights must be an array" };
  }
  if (plan.done != null && typeof plan.done !== "boolean") {
    return { ok: false, error: "invalid_plan", message: "plan.done must be a boolean" };
  }
  if (plan.finalMessage != null && typeof plan.finalMessage !== "string") {
    return { ok: false, error: "invalid_plan", message: "plan.finalMessage must be a string" };
  }
  if (plan.commentary != null && typeof plan.commentary !== "string") {
    return { ok: false, error: "invalid_plan", message: "plan.commentary must be a string" };
  }
  return { ok: true, error: null, message: null };
}

function validateExplanation(explanation, path) {
  if (!explanation || typeof explanation !== "object" || Array.isArray(explanation)) {
    return `${path} must be an object with ko/en/fr strings`;
  }
  for (const lang of ["ko", "en", "fr"]) {
    if (explanation[lang] != null && typeof explanation[lang] !== "string") {
      return `${path}.${lang} must be a string`;
    }
  }
  if (
    typeof explanation.ko !== "string" &&
    typeof explanation.en !== "string" &&
    typeof explanation.fr !== "string"
  ) {
    return `${path} needs at least one of ko, en, fr`;
  }
  return null;
}

function validateReviewPlan(plan, expectedSource) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
    return { ok: false, error: "invalid_plan", message: "plan must be an object" };
  }
  if (plan.source !== expectedSource) {
    return {
      ok: false,
      error: "invalid_plan",
      message: `plan.source must be "${expectedSource}"`,
    };
  }
  if (plan.adapter != null && plan.adapter !== "open-tab-host") {
    return {
      ok: false,
      error: "invalid_plan",
      message: 'plan.adapter must be "open-tab-host" when set',
    };
  }
  if (!Array.isArray(plan.selections)) {
    return { ok: false, error: "invalid_plan", message: "plan.selections must be an array" };
  }
  for (let i = 0; i < plan.selections.length; i++) {
    const sel = plan.selections[i];
    const path = `plan.selections[${i}]`;
    if (!sel || typeof sel !== "object") {
      return { ok: false, error: "invalid_plan", message: `${path} must be an object` };
    }
    if (typeof sel.id !== "string" || !sel.id.trim()) {
      return { ok: false, error: "invalid_plan", message: `${path}.id is required` };
    }
    if (typeof sel.file !== "string" || !sel.file.trim()) {
      return { ok: false, error: "invalid_plan", message: `${path}.file is required` };
    }
    const startLine = Number(sel.startLine);
    const endLine = Number(sel.endLine);
    if (!Number.isFinite(startLine) || startLine < 1) {
      return { ok: false, error: "invalid_plan", message: `${path}.startLine must be 1-based` };
    }
    if (!Number.isFinite(endLine) || endLine < startLine) {
      return { ok: false, error: "invalid_plan", message: `${path}.endLine must be >= startLine` };
    }
    const explErr = validateExplanation(sel.explanation, `${path}.explanation`);
    if (explErr) {
      return { ok: false, error: "invalid_plan", message: explErr };
    }
  }
  return { ok: true, error: null, message: null };
}

function validateArchitecturePlan(plan) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
    return { ok: false, error: "invalid_plan", message: "plan must be an object" };
  }
  for (const key of ARCHITECTURE_PLAN_KEYS) {
    if (key === "whiteboardBoxes") {
      if (plan.whiteboardBoxes != null && !Array.isArray(plan.whiteboardBoxes)) {
        return {
          ok: false,
          error: "invalid_plan",
          message: "plan.whiteboardBoxes must be an array",
        };
      }
      continue;
    }
    if (key === "interviewQa") {
      if (plan.interviewQa != null && !Array.isArray(plan.interviewQa)) {
        return {
          ok: false,
          error: "invalid_plan",
          message: "plan.interviewQa must be an array",
        };
      }
      if (Array.isArray(plan.interviewQa)) {
        for (let i = 0; i < plan.interviewQa.length; i++) {
          const item = plan.interviewQa[i];
          if (!item || typeof item !== "object") {
            return {
              ok: false,
              error: "invalid_plan",
              message: `plan.interviewQa[${i}] must be an object`,
            };
          }
          const q = item.question || item.q;
          const a = item.answer || item.a;
          if (typeof q !== "string" || !q.trim() || typeof a !== "string" || !a.trim()) {
            return {
              ok: false,
              error: "invalid_plan",
              message: `plan.interviewQa[${i}] needs question and answer`,
            };
          }
        }
      }
      continue;
    }
    if (!(key in plan)) {
      return {
        ok: false,
        error: "invalid_plan",
        message: `plan missing architecture key: ${key}`,
      };
    }
    const v = plan[key];
    if (v != null && typeof v !== "string") {
      return {
        ok: false,
        error: "invalid_plan",
        message: `plan.${key} must be a string or null`,
      };
    }
  }
  return { ok: true, error: null, message: null };
}

/**
 * Validate plan shape for a kind. Returns { ok, error, message }.
 */
function validatePlan(kind, plan) {
  if (!isKind(kind)) {
    return { ok: false, error: "unknown_kind", message: `Unknown kind: ${kind}` };
  }
  switch (kind) {
    case "vscode-coding":
      return validateCodingPlan(plan, { pad: false });
    case "pad-live-coding":
      return validateCodingPlan(plan, { pad: true });
    case "github-review":
      return validateReviewPlan(plan, "github");
    case "pad-review":
      return validateReviewPlan(plan, "pad");
    case "architecture":
      return validateArchitecturePlan(plan);
    default:
      return { ok: false, error: "unknown_kind", message: `Unknown kind: ${kind}` };
  }
}

/**
 * Full envelope check for operator start / friend POST /api/job.
 * @param {object} job
 * @param {{ requirePlanForArchitecture?: boolean }} [options]
 *   requirePlanForArchitecture defaults true for the control door;
 *   set false when the System design tab starts architecture without an envelope.
 */
function validateJob(job = {}, options = {}) {
  const requirePlanForArchitecture = options.requirePlanForArchitecture !== false;
  const resolved = resolveKind(job);
  if (resolved.error) {
    return {
      ok: false,
      error: resolved.error,
      message: resolved.message,
      job: null,
    };
  }
  const normalized = normalizeJob({ ...job, kind: resolved.kind });
  const hasPlan = normalized.plan != null && typeof normalized.plan === "object";

  if (hasPlan) {
    const planCheck = validatePlan(resolved.kind, normalized.plan);
    if (!planCheck.ok) {
      return { ok: false, error: planCheck.error, message: planCheck.message, job: null };
    }
  } else if (PLAN_REQUIRED_KINDS.includes(resolved.kind)) {
    if (resolved.kind === "architecture" && !requirePlanForArchitecture) {
      // System design tab self-planning path.
    } else {
      return {
        ok: false,
        error: "plan_required",
        message: `kind ${resolved.kind} requires a plan`,
        job: null,
      };
    }
  }

  return { ok: true, error: null, message: null, job: normalized };
}

function operatorUiUrl(port = PORTS.operatorUi) {
  return `http://127.0.0.1:${port}`;
}

function friendListenerUrl(port = PORTS.friendListener) {
  return `http://127.0.0.1:${port}`;
}

module.exports = {
  BOT_KINDS,
  DEFAULT_BOT,
  KINDS,
  DEFAULT_KIND,
  KIND_TO_BOT,
  PLAN_REQUIRED_KINDS,
  ARCHITECTURE_PLAN_KEYS,
  PORTS,
  CONTROL_ACTIONS,
  COMMON_EVENT_TYPES,
  normalizeJob,
  resolveKind,
  validatePlan,
  validateJob,
  isBotKind,
  isKind,
  promptFromJob,
  operatorUiUrl,
  friendListenerUrl,
};
