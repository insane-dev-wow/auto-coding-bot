/*
 * Remote Typist — VS Code extension (friend's computer)
 *
 * DEMO MODE: every edit, cursor move and keystroke below is synthetic and is
 * produced by an LLM agent. No human is at the keyboard. The observer has
 * consented and is told via the status bar, activation notice and demo.notice
 * event. The scripted typo / first failed check are demo content, not evidence
 * of a human at work; do not present them as such.
 *
 * Responsibilities (ALL of these run on the friend's machine):
 *   1. Listen for an authenticated job from your computer.
 *   2. Write the supplied context files into the local repository.
 *   3. Ask an LLM (key stays on this machine) for a sequence of SMALL edits.
 *   4. Apply each edit by actually typing into VS Code:
 *      - drag across a range (or select it when there is no pointer), delete it visibly,
 *      - type the replacement character by character with delays,
 *      - occasionally backspace and retype,
 *      - save, and silently reconcile with the exact intended text.
 *   5. Run build and test commands in a real VS Code terminal, capture output.
 *   6. Stream every step back to your computer as events.
 */

const vscode = require("vscode");
const http = require("http");
const crypto = require("crypto");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const HumanInput = require("./human-input");
const toolchains = require("./toolchains");
const { TypingRhythm, adjacentKey, planTypingSlips, planSyntaxFaults } = require("./typing-rhythm");
const { planOutline } = require("./typing-plan");
// Prefer the workspace package; friend installs get packages/code-generator under ./vendor.
function loadCodeGenerator() {
  try {
    return require("@remote-typist/code-generator");
  } catch (_) {
    return require("./vendor/code-generator");
  }
}
const CodeGen = loadCodeGenerator();
const {
  buildSystemPrompt,
  buildChatPayload,
  chatOnce,
  chatText,
  extractJson,
  buildRepoTree,
  summarizeFilesForModel,
  generatePlan,
  draftSolutionFiles,
  clampPlanSteps,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
} = CodeGen;

function loadCore() {
  try {
    return require("@remote-typist/core");
  } catch (_) {
    return require("./vendor/core");
  }
}
const { validateJob, validatePlan, DEFAULT_KIND } = loadCore();

const SECRET_KEY = "remoteTypist.llmApiKey";
const SUDO_SECRET = "remoteTypist.sudoPassword";
const MAX_BODY_BYTES = 12 * 1024 * 1024;
const MAX_FINISHED_JOBS = 20; // finished job records kept for late event readers
// Tokens that ship as documentation placeholders never authenticate.
const PLACEHOLDER_TOKENS = new Set(["", "CHANGE-ME"]);

let context;
let server;
let statusBar;
let activeJobId = null; // one job at a time: there is only one editor and one mouse
const jobs = new Map(); // jobId -> { status, events: [], problem, opts, liveOptions }
const subscribers = new Map(); // jobId -> Set<res>
const cancelled = new Set(); // jobId values that should stop at the next safe point
const paused = new Set(); // jobId values waiting for resume
const interrupted = new Set(); // jobId values that must drop current work and re-plan now
let humanInput; // real OS mouse/keyboard helper, created on activation
let cachedRect = null; // VS Code window rectangle on the friend's desktop

/** Block at a safe point until the local sender resumes (or cancels / steers). */
async function waitIfPaused(jobId) {
  while (paused.has(jobId) && !cancelled.has(jobId) && !interrupted.has(jobId)) {
    await sleep(120);
  }
}

function shouldStopWork(jobId) {
  return cancelled.has(jobId) || interrupted.has(jobId);
}

function consumeSteer(jobId) {
  const record = jobs.get(jobId);
  if (!record || !record.pendingSteer) return null;
  const steer = record.pendingSteer;
  record.pendingSteer = null;
  interrupted.delete(jobId);
  return steer;
}

/* ------------------------------------------------------------------ */
/* configuration helpers                                              */
/* ------------------------------------------------------------------ */

function cfg() {
  return vscode.workspace.getConfiguration("remoteTypist");
}

function repoRoot() {
  const configured = cfg().get("repoRoot", "");
  if (configured) return path.resolve(configured);
  const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
  return folder ? folder.uri.fsPath : process.cwd();
}

// An administrator-configured repoRoot always wins; a job may only propose a
// root when the extension has not pinned one.
function effectiveRoot(requested) {
  const configured = cfg().get("repoRoot", "");
  if (configured) return path.resolve(configured);
  if (!requested) return repoRoot();
  // Without a pinned root, a job may only pick a folder inside the open workspace.
  const wanted = path.resolve(requested);
  const folders = (vscode.workspace.workspaceFolders || []).map((folder) => folder.uri.fsPath);
  const inside = folders.some((folder) => {
    const rel = path.relative(folder, wanted);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  });
  if (!inside) {
    throw new Error(
      `Job repo "${requested}" is outside the open workspace. Open that folder in VS Code or set remoteTypist.repoRoot on the friend PC.`
    );
  }
  return wanted;
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function isFinished(record) {
  return !!record && (record.status === "success" || record.status === "failed");
}

/** Drop the oldest finished jobs so event history does not grow without bound. */
function pruneJobs() {
  const finished = [...jobs.entries()].filter(([, record]) => isFinished(record));
  while (finished.length > MAX_FINISHED_JOBS) {
    const [id] = finished.shift();
    const set = subscribers.get(id);
    if (set) {
      for (const res of set) {
        try { res.end(); } catch (_) { /* already closed */ }
      }
    }
    subscribers.delete(id);
    jobs.delete(id);
  }
}

/**
 * Apply a speed change sent from the operator's machine. Takes effect on the
 * next keystroke because the typing loop re-reads these values every time.
 */
function applyLiveOptions(record, patch) {
  const applied = {};
  if (patch && patch.typingDelayMs !== undefined) {
    const value = clampNumber(patch.typingDelayMs, 1, 2000, NaN);
    if (Number.isFinite(value)) applied.typingDelayMs = Math.round(value);
  }
  if (patch && patch.chunkChars !== undefined) {
    const value = clampNumber(patch.chunkChars, 1, 500, NaN);
    if (Number.isFinite(value)) applied.chunkChars = Math.floor(value);
  }
  record.liveOptions = Object.assign(record.liveOptions || {}, applied);
  if (record.opts) Object.assign(record.opts, applied);
  return applied;
}

function jitter(base) {
  return Math.max(1, Math.round(base * (0.55 + Math.random() * 0.9)));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// The typing rhythm model lives in typing-rhythm.js (pure, unit-tested).

/** Cursor speed multiplier from settings (1 = default pace). */
function mouseSpeed() {
  return clampNumber(cfg().get("mouse.speed", 1), 0.2, 5, 1);
}

function normalize(s) {
  return String(s).replace(/\r\n/g, "\n");
}

function safeRelative(filePath, root) {
  const base = path.resolve(root);
  const absolute = path.resolve(base, filePath);
  const rel = path.relative(base, absolute);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path outside repository is not allowed: ${filePath}`);
  }
  return rel.split(path.sep).join("/");
}

/* ------------------------------------------------------------------ */
/* real mouse movement / scrolling                                    */
/* ------------------------------------------------------------------ */

function editorPoint() {
  if (!cachedRect) return null;
  return {
    x: cachedRect.left + cfg().get("mouse.editorOffsetX", 360),
    y: cachedRect.top + cfg().get("mouse.editorOffsetY", 220),
  };
}

function terminalPoint() {
  if (!cachedRect) return null;
  const ratio = cfg().get("mouse.terminalRatio", 0.72);
  return {
    x: cachedRect.left + (cachedRect.right - cachedRect.left) * 0.5,
    y: cachedRect.top + (cachedRect.bottom - cachedRect.top) * ratio,
  };
}

// Used only when the editor does not report a font size. A 14px monospace glyph is ~8.4px wide.
const FALLBACK_CHAR_WIDTH = 8.4;
const FALLBACK_GUTTER = 28;

/**
 * Glyph size for aiming at a column. `fontSize` gives the character width
 * (about 0.6em for a monospace face). `lineHeight` is used as reported; when
 * it is missing or 0, the line is about 1.35 times the font size. The gutter
 * is the line-number digits plus one character of padding. The constants
 * above remain only when the font size cannot be read.
 */
function readGlyphMetrics(editor) {
  const options = editor && editor.options;
  const fontSize = options ? Number(options.fontSize) : NaN;
  const reportedLine = options ? Number(options.lineHeight) : NaN;
  const haveFont = Number.isFinite(fontSize) && fontSize > 0;
  const haveLine = Number.isFinite(reportedLine) && reportedLine > 0;
  const charWidth = haveFont ? fontSize * 0.6 : FALLBACK_CHAR_WIDTH;
  const lineHeight = haveLine ? reportedLine : (haveFont ? fontSize * 1.35 : null);
  let gutter = FALLBACK_GUTTER;
  if (haveFont) {
    const lineCount = editor && editor.document ? Number(editor.document.lineCount) : NaN;
    const digits = String(Math.max(1, Number.isFinite(lineCount) && lineCount > 0 ? Math.floor(lineCount) : 1)).length;
    gutter = Math.round((digits + 1) * charWidth);
  }
  return { charWidth, lineHeight, gutter };
}

/**
 * Approximate screen point for a 0-based document line inside the editor pane.
 * Uses the window rectangle, configured editor offsets, and the visible range
 * (when known) so a left-drag can aim near the real lines. Pass `rect` / `rng`
 * in tests; live calls use the cached window rect.
 *
 * `along` is 0..1 across the text area (0 ≈ after the gutter, 1 ≈ far right).
 * A numeric `column` aims at that glyph using the editor font metrics.
 */
function estimateEditorLinePoint(editor, line0, options = {}) {
  const rect = options.rect || cachedRect;
  if (!rect || !(rect.right > rect.left && rect.bottom > rect.top)) return null;
  const rng = options.rng || Math.random;
  const editorLeft = rect.left + cfg().get("mouse.editorOffsetX", 360);
  const editorTop = rect.top + cfg().get("mouse.editorOffsetY", 220);
  const terminalRatio = cfg().get("mouse.terminalRatio", 0.72);
  const editorBottom = rect.top + (rect.bottom - rect.top) * terminalRatio - 36;
  const editorRight = rect.right - 48;
  const height = Math.max(80, editorBottom - editorTop);
  const width = Math.max(120, editorRight - editorLeft);
  const metrics = readGlyphMetrics(editor);

  const visible = editor && editor.visibleRanges && editor.visibleRanges[0];
  let visStart;
  let lineHeight = metrics.lineHeight;
  if (visible) {
    visStart = visible.start.line;
    if (lineHeight == null) {
      const visEnd = Math.max(visible.end.line, visStart);
      const rows = Math.max(1, visEnd - visStart + 1);
      lineHeight = Math.max(14, Math.min(36, height / rows));
    }
  } else {
    if (lineHeight == null) lineHeight = clampNumber(cfg().get("mouse.lineHeightPx", 22), 14, 36, 22);
    visStart = Math.max(0, line0 - Math.floor((height / lineHeight) * 0.4));
  }

  // A column is a glyph on that line. Selection and typo fixes aim there with no jitter,
  // so the press starts on the letters themselves instead of snapping onto them later.
  const column = options.column == null ? null : Number(options.column);
  const exact = options.exact === true || (column != null && Number.isFinite(column));
  let x;
  if (exact && column != null && Number.isFinite(column)) {
    x = Math.round(editorLeft + metrics.gutter + Math.max(0, column) * metrics.charWidth);
  } else {
    const along = options.along == null ? 0.12 + rng() * 0.18 : Number(options.along);
    x = Math.round(editorLeft + 24 + along * (width - 40) + (rng() - 0.5) * 10);
  }
  const y = Math.round(editorTop + (line0 - visStart + 0.45) * lineHeight + (exact ? 0 : (rng() - 0.5) * 4));
  return {
    x: Math.min(Math.max(x, rect.left + 8), rect.right - 8),
    y: Math.min(Math.max(y, rect.top + 8), rect.bottom - 8),
  };
}

/**
 * Plan the two ends of a human press-and-drag that selects startLine0..endLine0.
 * Single-line ranges drag mostly horizontally; multi-line ranges go down the gutter side.
 */
function planHighlightDrag(editor, startLine0, endLine0, options = {}) {
  const same = startLine0 === endLine0;
  const precise = options.startCharacter != null || options.endCharacter != null;
  const startChar = precise ? Math.max(0, Math.floor(Number(options.startCharacter) || 0)) : null;
  let endChar = precise ? Math.floor(Number(options.endCharacter)) : null;
  if (precise && !(endChar > startChar)) endChar = startChar + 1;
  const start = estimateEditorLinePoint(editor, startLine0, precise
    ? { ...options, column: startChar, exact: true }
    : {
      ...options,
      along: same ? 0.08 : 0.1 + (options.rng || Math.random)() * 0.12,
    });
  const end = estimateEditorLinePoint(editor, endLine0, precise
    ? { ...options, column: endChar, exact: true }
    : {
      ...options,
      along: same ? 0.55 + (options.rng || Math.random)() * 0.25 : 0.35 + (options.rng || Math.random)() * 0.3,
    });
  if (!start || !end) return null;
  // Never aim both ends at the same pixel — a zero-length drag selects nothing.
  if (start.x === end.x && start.y === end.y) {
    end.x += same ? 48 : 12;
    end.y += same ? 0 : Math.max(18, Math.round((endLine0 - startLine0) * 8));
  }
  return { start, end };
}

/** Entry names in a folder, exactly as stored (a missing folder is empty). */
function listNames(dirAbs) {
  try {
    return fs.readdirSync(dirAbs);
  } catch (_) {
    return [];
  }
}

/**
 * Wait until `dirAbs` contains an entry called exactly `name`. The listing is
 * compared rather than asking "does this path exist", so a name that differs
 * only in capitals never counts — also on file systems that ignore case.
 */
async function waitForName(dirAbs, name, timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (listNames(dirAbs).includes(name)) return true;
    await sleep(120);
  }
  return listNames(dirAbs).includes(name);
}

/**
 * Remove an entry this extension has just created by mistake (wrong name).
 * Only ever an empty file or an empty folder: anything with content is left alone.
 */
async function removeEmptyStray(abs) {
  try {
    const open = vscode.window.activeTextEditor && vscode.window.activeTextEditor.document;
    if (open && open.uri && open.uri.fsPath === abs) {
      await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    }
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) {
      if (fs.readdirSync(abs).length === 0) fs.rmdirSync(abs);
    } else if (stat.size === 0) {
      fs.unlinkSync(abs);
    }
  } catch (_) { /* already gone, or not ours to touch */ }
}

/**
 * Create `rel` the way it is done by hand in the Explorer: for each folder
 * that does not exist yet, New Folder → type its name → Enter; then New File
 * → type the name → Enter.
 *
 * The name is typed with real OS key presses (humanInput.typeChar), because
 * the editor's "type" command never reaches the Explorer's name box. That
 * needs the OS input backend and VS Code in front; without it, or if the entry
 * does not appear, this returns false and the caller creates the file through
 * the filesystem API instead.
 *
 * Returns true when the file now exists and was created through the Explorer,
 * or "stopped" when the job was cancelled or steered mid-way.
 */
async function createThroughExplorer(posixRel, root, opts, bus) {
  if (!humanInput || !humanInput.enabled) return false;
  if (cfg().get("explorerFileCreation", true) === false) return false;

  const segments = posixRel.split("/");
  const rhythm = new TypingRhythm(opts.typingDelayMs || cfg().get("typingDelayMs", 96), opts.humanize);
  // If the keys ever land in an open document instead of the name box, it can be put back.
  const active = vscode.window.activeTextEditor && vscode.window.activeTextEditor.document;
  const versionBefore = active ? active.version : 0;
  let capsToggled = false; // Caps Lock was on and has been switched off for the typing

  try {
    await humanInput.focus(); // OS key presses go to the focused window: make that VS Code
    await vscode.commands.executeCommand("workbench.view.explorer");

    // With Caps Lock on, a typed "main.py" arrives as "MAIN.PY". Switch it off first; it is restored at the end.
    if ((await humanInput.capsLock()) === true) {
      await humanInput.toggleCapsLock();
      capsToggled = true;
    }

    for (let depth = 0; depth < segments.length; depth++) {
      const isFile = depth === segments.length - 1;
      const name = segments[depth];
      const targetAbs = path.join(root, ...segments.slice(0, depth + 1));
      const targetRel = segments.slice(0, depth + 1).join("/");
      const parentAbs = path.dirname(targetAbs);
      if (listNames(parentAbs).includes(name)) continue; // folder already there

      let created = false;
      for (let attempt = 0; attempt < 2 && !created; attempt++) {
        if (opts.jobId) {
          await waitIfPaused(opts.jobId);
          if (shouldStopWork(opts.jobId)) return "stopped";
        }
        const namesBefore = new Set(listNames(parentAbs));

        // Select where the new entry goes: the parent folder, or nothing at all for the project root.
        await vscode.commands.executeCommand("workbench.files.action.focusFilesExplorer");
        if (depth === 0) {
          await vscode.commands.executeCommand("list.clear");
        } else {
          await vscode.commands.executeCommand("revealInExplorer", vscode.Uri.file(parentAbs));
        }
        await sleep(240 + Math.round(Math.random() * 200));
        const parentRel = path.posix.dirname(targetRel);
        await mouseToExplorer(bus, isFile ? `new file ${name}` : `new folder ${name}`, {
          root,
          rel: parentRel === "." ? "" : parentRel,
        });
        // Right-click the row. The context menu has no readable item coordinates,
        // so if the name box does not open the New File command below is the fallback.
        if (typeof humanInput.clickRight === "function") {
          await humanInput.clickRight();
          bus({ type: "mouse.click", area: "explorer", button: "right", path: targetRel });
          await sleep(160);
          if (typeof humanInput.key === "function") await humanInput.key("Escape");
        }

        // New File / New Folder opens the name box in the tree.
        await vscode.commands.executeCommand(isFile ? "explorer.newFile" : "explorer.newFolder");
        await sleep(380 + Math.round(Math.random() * 240));
        bus({ type: isFile ? "file.create.naming" : "folder.create.naming", path: targetRel, name, via: "explorer" });

        for (let i = 0; i < name.length; i++) {
          if (opts.jobId && shouldStopWork(opts.jobId)) {
            await humanInput.key("Escape");
            return "stopped";
          }
          await humanInput.typeChar(name[i]);
          await sleep(rhythm.delayFor(name[i], name[i + 1]));
        }
        await sleep(220 + Math.round(Math.random() * 260));
        await humanInput.key("Return"); // confirm the name

        // Check what actually appeared: the name must match exactly, capitals included.
        created = await waitForName(parentAbs, name, 2500);
        if (created) break;

        // Something else was created instead (wrong capitals, a partial name). It must not be
        // left behind next to the real file, so it is removed before trying again.
        await humanInput.key("Escape");
        const strays = listNames(parentAbs).filter((entry) => !namesBefore.has(entry));
        for (const stray of strays) await removeEmptyStray(path.join(parentAbs, stray));
        const wrongCase = strays.find((entry) => entry.toLowerCase() === name.toLowerCase());
        bus({ type: "file.create.retry", path: targetRel, name, typedAs: wrongCase || strays[0] || "" });
        if (attempt === 0 && wrongCase) {
          // The keyboard is producing the other case: flip Caps Lock and type the name again.
          await humanInput.toggleCapsLock();
          capsToggled = !capsToggled;
        }
      }
      if (!created) throw new Error(`the Explorer did not create ${targetRel}`);
      if (!isFile) bus({ type: "folder.create.done", path: targetRel });
      await sleep(200 + Math.round(Math.random() * 200));
    }
    return true;
  } catch (err) {
    // Stray key presses in a document are undone by going back to what is on disk
    // (every step saves, so nothing of value is unsaved at this point).
    try {
      if (active && active.version !== versionBefore) {
        await vscode.window.showTextDocument(active);
        await vscode.commands.executeCommand("workbench.action.files.revert");
      }
    } catch (_) { /* best effort */ }
    bus({ type: "file.create.fallback", path: posixRel, note: String(err && err.message ? err.message : err) });
    return false;
  } finally {
    // Leave the keyboard as it was found.
    if (capsToggled) {
      try { await humanInput.toggleCapsLock(); } catch (_) { /* best effort */ }
    }
  }
}

/**
 * Make sure `rel` exists before it is opened for typing.
 *
 * With the OS input backend available the file (and any missing folders) is
 * created by hand in the Explorer — see createThroughExplorer. Otherwise, or
 * if that does not work, it is created through the workspace filesystem API
 * and revealed in the Explorer tree.
 */
async function createFileVisibly(rel, root, opts, bus) {
  const posixRel = rel.split(path.sep).join("/");
  const abs = path.join(root, posixRel.split("/").join(path.sep));
  const uri = vscode.Uri.file(abs);
  try {
    await vscode.workspace.fs.stat(uri);
    return { created: false };
  } catch (_) { /* missing — create it */ }

  const baseName = path.posix.basename(posixRel);
  bus({ type: "file.create.start", path: posixRel, name: baseName });

  try {
    if (opts.jobId) {
      await waitIfPaused(opts.jobId);
      if (shouldStopWork(opts.jobId)) return { created: false, cancelled: true };
    }

    const viaExplorer = await createThroughExplorer(posixRel, root, opts, bus);
    if (viaExplorer === "stopped") return { created: false, cancelled: true };
    if (viaExplorer === true) {
      bus({ type: "file.create.done", path: posixRel, via: "explorer" });
      return { created: true, via: "explorer" };
    }

    // Bring the Explorer forward so the new file is visible where a person would look.
    try {
      await vscode.commands.executeCommand("workbench.view.explorer");
      await sleep(180 + Math.round(Math.random() * 160));
    } catch (_) { /* view command unavailable: still create the file below */ }
    // The cursor goes to the file tree, where the new file is about to appear.
    const parentRel = path.posix.dirname(posixRel);
    await mouseToExplorer(bus, `new file ${baseName}`, {
      root,
      rel: parentRel === "." ? "" : parentRel,
    });

    // writeFile creates any missing parent folders, then the empty file.
    await vscode.workspace.fs.writeFile(uri, Buffer.from("", "utf8"));
    bus({ type: "file.create.naming", path: posixRel, name: baseName });

    try {
      await vscode.commands.executeCommand("revealInExplorer", uri);
      await sleep(260 + Math.round(Math.random() * 220));
    } catch (_) { /* reveal is cosmetic; the file already exists */ }

    bus({ type: "file.create.done", path: posixRel });
    return { created: true };
  } catch (err) {
    // Last resort: make sure the parent exists and the file is on disk so the job can continue.
    try {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      await vscode.workspace.fs.writeFile(uri, Buffer.from("", "utf8"));
    } catch (_) { /* surfaced below */ }
    bus({ type: "file.create.fallback", path: posixRel, note: String(err && err.message ? err.message : err) });
    return { created: true, fallback: true };
  }
}

function explorerPoint() {
  if (!cachedRect) return null;
  return {
    x: cachedRect.left + cfg().get("mouse.explorerOffsetX", 120),
    y: cachedRect.top + cfg().get("mouse.explorerOffsetY", 220),
  };
}

/**
 * Screen point for a folder or file row in the Explorer, when the entry is a
 * direct child we can list. Returns null when the row cannot be placed, so
 * the caller keeps the fixed hover and never clicks a guessed coordinate.
 */
function explorerRowPoint(root, rel, rect) {
  const bounds = rect || cachedRect;
  if (!bounds || !root || !rel) return null;
  const posix = String(rel).split(path.sep).join("/");
  const parentRel = path.posix.dirname(posix);
  const name = path.posix.basename(posix);
  if (!name || name === "." || name === "..") return null;
  const parentAbs = !parentRel || parentRel === "."
    ? root
    : path.join(root, ...parentRel.split("/"));
  let names;
  try {
    names = fs.readdirSync(parentAbs).filter((entry) => entry !== ".git" && !entry.startsWith("."));
  } catch (_) {
    return null;
  }
  names.sort((a, b) => a.localeCompare(b, "en"));
  const index = names.indexOf(name);
  if (index < 0) return null;
  const rowHeight = 22;
  const x = bounds.left + cfg().get("mouse.explorerOffsetX", 120);
  const listTop = bounds.top + 88;
  const y = Math.round(listTop + index * rowHeight + rowHeight / 2);
  if (y < bounds.top + 8 || y > bounds.bottom - 8) return null;
  return { x: Math.round(x), y };
}

/**
 * Move the cursor over the Explorer tree. It only hovers: a click at a fixed
 * offset could open whatever file happens to be under it. When `hint` names
 * a folder whose row can be counted, the cursor goes to that row.
 */
async function mouseToExplorer(bus, reason, hint) {
  if (!humanInput || !humanInput.enabled) return;
  await decisionPause(bus, reason || "look at the explorer");
  await refreshRect();
  const row = hint && hint.root && hint.rel ? explorerRowPoint(hint.root, hint.rel) : null;
  const point = row || explorerPoint();
  if (!point) return;
  const jitterX = row ? Math.round((Math.random() - 0.5) * 12) : Math.round((Math.random() - 0.5) * 40);
  const jitterY = row ? Math.round((Math.random() - 0.5) * 4) : Math.round((Math.random() - 0.5) * 120);
  await humanInput.moveTo(point.x + jitterX, point.y + jitterY, { speed: mouseSpeed() });
  bus({
    type: "mouse.move",
    area: "explorer",
    reason: reason || "",
    path: hint && hint.rel ? hint.rel : "",
    row: Boolean(row),
  });
}

/** After a failed command: go to the terminal, scroll back through the output, return to the prompt. */
async function readTerminalOutput(bus, kind) {
  if (!humanInput || !humanInput.enabled) return;
  await mouseToTerminal(bus, `read the ${kind} output`);
  const ticks = 2 + Math.floor(Math.random() * 4);
  await humanInput.scroll(-ticks);
  bus({ type: "mouse.scroll", area: "terminal", clicks: -ticks, reason: `read the ${kind} output` });
  await sleep(700 + Math.round(Math.random() * 1400));
  await humanInput.scroll(ticks);
  bus({ type: "mouse.scroll", area: "terminal", clicks: ticks, reason: "back to the prompt" });
}

/**
 * While something slow runs (a build, an install, the model thinking), the
 * cursor does not sit frozen: every few seconds it shifts a little around
 * `pointFn()`. Returns a function that stops the drift and waits for any move
 * in flight, so the next deliberate action never overlaps with it.
 */
function startIdleDrift(bus, pointFn, area) {
  if (!humanInput || !humanInput.enabled) return async () => {};
  let stopped = false;
  let timer = null;
  let inFlight = Promise.resolve();
  const schedule = () => {
    timer = setTimeout(() => {
      if (stopped) return;
      inFlight = (async () => {
        try {
          const point = pointFn();
          if (!point) return;
          await humanInput.moveTo(
            point.x + Math.round((Math.random() - 0.5) * 140),
            point.y + Math.round((Math.random() - 0.5) * 70),
            { speed: mouseSpeed() * 0.8 }
          );
          bus({ type: "mouse.idle", area });
        } catch (_) { /* cosmetic only */ }
      })().then(() => {
        if (!stopped) schedule();
      });
    }, 3500 + Math.round(Math.random() * 6000));
  };
  schedule();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await inFlight;
  };
}

async function refreshRect() {
  if (!humanInput || !humanInput.enabled) return null;
  // Always re-measure: the window may have been moved or resized since last time.
  try {
    cachedRect = await humanInput.windowRect({ fresh: true });
  } catch (_) {
    cachedRect = null; // no usable rectangle: mouse helpers skip rather than click blind
  }
  return cachedRect;
}

async function mouseToEditor(bus, reason, filePath) {
  if (!humanInput || !humanInput.enabled) return;
  await decisionPause(bus, reason || "move to editor");
  await refreshRect();
  const point = editorPoint();
  if (!point) return;
  const x = point.x + Math.round((Math.random() - 0.5) * 60);
  const y = point.y + Math.round((Math.random() - 0.5) * 40);
  await humanInput.moveTo(x, y, { speed: mouseSpeed() });
  bus({ type: "mouse.move", area: "editor", reason: reason || "", path: filePath || "" });
}

async function mouseClick(bus, area) {
  if (!humanInput || !humanInput.enabled) return;
  await humanInput.click();
  bus({ type: "mouse.click", area });
}

async function mouseToTerminal(bus, reason) {
  if (!humanInput || !humanInput.enabled) return;
  await decisionPause(bus, reason || "move to terminal");
  await refreshRect();
  const point = terminalPoint();
  if (!point) return;
  await humanInput.moveTo(
    point.x + Math.round((Math.random() - 0.5) * 90),
    point.y + Math.round((Math.random() - 0.5) * 30),
    { speed: mouseSpeed() }
  );
  bus({ type: "mouse.move", area: "terminal", reason: reason || "" });
}

async function scrollToLine(editor, line, bus, filePath, options = {}) {
  if (!humanInput || !humanInput.enabled || !editor.visibleRanges || !editor.visibleRanges.length) return;
  const visible = editor.visibleRanges[0];
  if (line >= visible.start.line && line <= visible.end.line) return;
  const delta = line - visible.start.line;
  const clicks = Math.sign(delta) * Math.max(1, Math.min(14, Math.round(Math.abs(delta) / 3)));
  // Aim near the target row before the wheel — never park at a random editor
  // centre first (that looks like a teleport when Ask then drags the real line).
  if (!options.alreadyAimed) {
    await refreshRect();
    const aimLine = Math.min(Math.max(line, visible.start.line), visible.end.line);
    const aim = estimateEditorLinePoint(editor, aimLine, { along: 0.2 }) || editorPoint();
    if (aim) {
      await humanInput.moveTo(aim.x, aim.y, { speed: mouseSpeed() });
      bus({ type: "mouse.move", area: "editor", reason: "aim before scroll", path: filePath || "" });
    } else {
      await mouseToEditor(bus, "scroll to target line", filePath);
    }
  }
  await humanInput.scroll(clicks);
  bus({ type: "mouse.scroll", path: filePath, clicks, delta });
}

/**
 * Select lines the way a person does: bring them into view, glide once to the
 * first line, left-button press-and-drag to the last line, release. Never park
 * the cursor at a generic editor offset first — that caused a visible jump.
 * The editor selection is then set exactly so a near-miss drag still highlights
 * the right range. Falls back to API selection when OS input is off.
 */
async function selectLinesWithMouse(editor, startLine0, endLine0, bus, filePath) {
  const doc = editor.document;
  const from = new vscode.Position(startLine0, 0);
  const to = doc.lineAt(endLine0).range.end;

  // No OS pointer: the editor selection is the whole gesture, and it is the right range at once.
  if (!humanInput || !humanInput.enabled) {
    editor.selection = new vscode.Selection(from, to);
    revealSelection(editor);
    return { via: "api" };
  }

  // Wheel the lines into view first, then measure. revealRange before the pointer
  // arrives makes the right lines pop into place and a later assignment snaps
  // the highlight onto them halfway through the gesture.
  await scrollToLine(editor, startLine0, bus, filePath);
  if (endLine0 !== startLine0) {
    await scrollToLine(editor, endLine0, bus, filePath, { alreadyAimed: true });
  }
  await sleep(80 + Math.round(Math.random() * 80));
  await refreshRect();

  const endCharacter = doc.lineAt(endLine0).text.length;
  const drag = planHighlightDrag(editor, startLine0, endLine0, {
    startCharacter: 0,
    endCharacter,
  });
  if (!drag) {
    editor.selection = new vscode.Selection(from, to);
    revealSelection(editor);
    return { via: "click-api" };
  }

  await decisionPause(bus, "choose the lines to point at");
  await humanInput.moveTo(drag.start.x, drag.start.y, { speed: mouseSpeed() * 0.85 });
  bus({ type: "mouse.move", area: "editor", reason: "anchor selection", path: filePath || "" });
  await sleep(70 + Math.round(Math.random() * 90));

  await humanInput.dragTo(drag.end.x, drag.end.y, {
    speed: 0.42 + Math.random() * 0.22,
    holdMs: 50 + Math.round(Math.random() * 70),
    releaseMs: 55 + Math.round(Math.random() * 90),
  });
  bus({
    type: "mouse.drag",
    area: "editor",
    reason: "select lines",
    path: filePath || "",
    startLine: startLine0 + 1,
    endLine: endLine0 + 1,
  });
  // The drag is the selection. Assigning the range afterwards is what made the
  // highlight jump onto the right lines in the middle of the gesture.
  return { via: "drag", start: drag.start, end: drag.end };
}

function emit(bus, event) {
  if (typeof bus === "function") bus(event);
}

function pointerReady() {
  return !!(humanInput && humanInput.enabled);
}

function lineIsVisible(editor, line) {
  const ranges = editor && editor.visibleRanges;
  if (!ranges || !ranges.length) return false;
  return ranges.some((range) => line >= range.start.line && line <= range.end.line);
}

function samePosition(a, b) {
  return !!(a && b && a.line === b.line && a.character === b.character);
}

/** True when `ch` showed up at the caret. An unchanged buffer is a missed key. */
function charLanded(before, after, offset, ch) {
  if (ch === "\b") return after !== before && after.length < before.length;
  if (after === before) return false;
  const at = Math.max(0, Math.min(offset, before.length));
  const head = before.slice(0, at);
  if (!after.startsWith(head)) return true; // the buffer moved; do not type the character a second time
  const tail = before.slice(at);
  if (after.endsWith(tail)) {
    const inserted = after.slice(head.length, after.length - tail.length);
    if (ch === "\n") return inserted.includes("\n");
    return inserted.includes(ch);
  }
  if (ch === "\n") return after.split("\n").length > before.split("\n").length;
  return false;
}

/**
 * The OS key is delivered before VS Code tells the extension host. Reading the
 * document in that gap and typing the character again is what paints two
 * glyphs for one key. Yield until the key shows up, and only then give up.
 */
async function osCharLanded(editor, before, offset, ch) {
  for (let attempt = 0; attempt < 12; attempt++) {
    if (charLanded(before, editor.document.getText(), offset, ch)) return true;
    await sleep(16);
  }
  return charLanded(before, editor.document.getText(), offset, ch);
}

/**
 * One editor character. With a pointer this is an OS key. If that key does not
 * land, this backspaces nothing extra and types just that character through
 * the editor command, then reports typing.key.missed. Without a pointer, or
 * without the OS method, the editor command is the whole gesture.
 */
async function pressEditorChar(editor, ch, bus, rel) {
  const api = async () => {
    if (ch === "\b") await vscode.commands.executeCommand("deleteLeft");
    else await vscode.commands.executeCommand("type", { text: ch });
  };
  const os = pointerReady() && editor && editor.document && (
    (ch === "\n" || ch === "\t" || ch === "\b")
      ? typeof humanInput.key === "function"
      : typeof humanInput.typeChar === "function"
  );
  if (!os) {
    await api();
    return;
  }
  const before = editor.document.getText();
  let offset = before.length;
  try { offset = editor.document.offsetAt(editor.selection.active); } catch (_) { /* end of the buffer */ }
  if (ch === "\n") await humanInput.key("Return");
  else if (ch === "\t") await humanInput.key("Tab");
  else if (ch === "\b") await humanInput.key("BackSpace");
  else await humanInput.typeChar(ch);
  if (await osCharLanded(editor, before, offset, ch)) return;
  await api();
  emit(bus, {
    type: "typing.key.missed",
    path: rel || "",
    char: ch === "\n" ? "\\n" : ch === "\b" ? "\\b" : ch === "\t" ? "\\t" : ch,
  });
}

/**
 * Put the caret on `pos`. A pointer click that already landed is left alone,
 * and a line already on screen is not revealed. One or two columns off on the
 * same line are corrected with the arrow keys. Anything further is a miss:
 * the selection is assigned only then.
 */
async function placeCaret(editor, pos, pointer, context) {
  const bus = context && context.bus;
  const rel = (context && context.rel) || "";
  const visible = lineIsVisible(editor, pos.line);
  if (pointer && humanInput) {
    await refreshRect();
    const point = estimateEditorLinePoint(editor, pos.line, { column: pos.character, exact: true });
    if (point) {
      if (typeof humanInput.focus === "function") {
        try { await humanInput.focus(); } catch (_) { /* the click still aims */ }
      }
      await humanInput.moveTo(point.x, point.y, { speed: mouseSpeed() * 0.8 });
      emit(bus, { type: "mouse.move", area: "editor", reason: (context && context.reasonMove) || "place the caret", path: rel });
      await humanInput.click();
      emit(bus, { type: "mouse.click", area: "editor" });
    }
    if (samePosition(editor.selection.active, pos)) {
      if (!visible) revealSelection(editor);
      return;
    }
    const active = editor.selection.active;
    if (active && active.line === pos.line && typeof humanInput.key === "function") {
      const delta = active.character - pos.character;
      if (delta !== 0 && Math.abs(delta) <= 2) {
        const name = delta > 0 ? "Left" : "Right";
        for (let n = 0; n < Math.abs(delta); n++) await humanInput.key(name);
        if (samePosition(editor.selection.active, pos)) {
          if (!visible) revealSelection(editor);
          return;
        }
      }
    }
    emit(bus, {
      type: "mouse.miss",
      area: "editor",
      path: rel,
      line: pos.line + 1,
      character: pos.character,
    });
  }
  editor.selection = new vscode.Selection(pos, pos);
  if (!visible) revealSelection(editor);
}

/**
 * Select `from`..`to` for a delete. With a pointer this is a left-button drag
 * from the first glyph to the last, and the editor selection is NOT assigned
 * afterwards — the drag is the selection. Without a pointer, the API selection
 * is the whole gesture.
 * Returns true when a non-empty selection is in place.
 */
async function selectSpan(editor, from, to, pointer, context) {
  const bus = context && context.bus;
  const rel = (context && context.rel) || "";
  if (!pointer) {
    editor.selection = new vscode.Selection(from, to);
    revealSelection(editor);
    return !editor.selection.isEmpty;
  }
  if (editor.visibleRanges && editor.visibleRanges.length && bus) {
    await scrollToLine(editor, from.line, bus, rel);
    if (to.line !== from.line) await scrollToLine(editor, to.line, bus, rel, { alreadyAimed: true });
  }
  await refreshRect();
  const drag = planHighlightDrag(editor, from.line, to.line, {
    startCharacter: from.character,
    endCharacter: to.character,
  });
  if (!drag || !humanInput) return false;
  await humanInput.moveTo(drag.start.x, drag.start.y, { speed: mouseSpeed() * 0.85 });
  emit(bus, {
    type: "mouse.move",
    area: "editor",
    reason: (context && context.reasonMove) || "point at the text",
    path: rel,
  });
  await sleep(jitter((((context && context.opts) || {}).typingDelayMs || 48) * 2));
  await humanInput.dragTo(drag.end.x, drag.end.y, {
    speed: 0.34 + Math.random() * 0.16,
    holdMs: 45,
    releaseMs: 55,
  });
  emit(bus, {
    type: "mouse.drag",
    area: "editor",
    reason: (context && context.reasonDrag) || "select the text",
    path: rel,
    startLine: from.line + 1,
    endLine: to.line + 1,
  });
  await sleep(jitter((((context && context.opts) || {}).typingDelayMs || 48) * 2));
  // The drag is the selection. Assigning editor.selection here is the snap
  // that puts a highlight on letters the pointer never touched.
  return !editor.selection.isEmpty;
}

async function nudgeMouse(bus, filePath) {
  if (!humanInput || !humanInput.enabled) return;
  const point = editorPoint();
  if (!point) return;
  await humanInput.moveTo(
    point.x + Math.round((Math.random() - 0.5) * 90),
    point.y + Math.round((Math.random() - 0.5) * 55),
    { speed: mouseSpeed() * 1.4 } // a small idle drift, a little brisker than a deliberate move
  );
  bus({ type: "mouse.move", area: "editor", reason: "micro-nudge", path: filePath });
}

// The short hesitation before a person decides to move the mouse.
async function decisionPause(bus, reason) {
  if (!humanInput || !humanInput.enabled) return;
  const min = cfg().get("mouse.decisionMinMs", 560);
  const max = cfg().get("mouse.decisionMaxMs", 1800);
  let waitMs = min + Math.random() * Math.max(0, max - min);
  if (Math.random() < 0.12) waitMs += 400 + Math.random() * 800; // thinking
  waitMs = Math.round(waitMs);
  await sleep(waitMs);
  bus({ type: "mouse.decision", reason, waitMs });
}

/* ------------------------------------------------------------------ */
/* event bus                                                          */
/* ------------------------------------------------------------------ */

function publish(jobId, event) {
  const record = jobs.get(jobId);
  const payload = Object.assign({ at: new Date().toISOString() }, event);
  if (record) {
    record.events.push(payload);
    payload.seq = record.events.length;
    record.status = event.type === "job.done" ? event.status : record.status;
  }
  const line = `data: ${JSON.stringify(payload)}\n\n`;
  const set = subscribers.get(jobId);
  if (set) for (const res of set) res.write(line);
}

let lastOwnNoticeAt = 0;

/** Show one of this extension's own notices and remember when, so the toast sweep leaves it alone. */
function ownNotice(message) {
  lastOwnNoticeAt = Date.now();
  return vscode.window.showInformationMessage(message);
}

/**
 * Close pop-up notifications that would sit over the work (update prompts,
 * "install recommended extension", and the like), at points between actions.
 *
 * What this cannot do: the extension API gives no way to read another
 * extension's notification or even to know one is showing, so a notification
 * cannot be judged relevant or answered from here. The toasts are hidden, not
 * discarded — each one stays listed under the bell icon for the PC's owner.
 * This extension's own "automated agent" notice is never swept: nothing is
 * hidden for 30 seconds after one is shown, and the status-bar marker is
 * not a notification at all.
 */
async function dismissStrayToasts() {
  if (cfg().get("dismissNotifications", true) === false) return;
  if (Date.now() - lastOwnNoticeAt < 30_000) return;
  try {
    await vscode.commands.executeCommand("notifications.hideToasts");
  } catch (_) { /* command unavailable: nothing to do */ }
}

/** First-person senior narration streamed to the local sender. */
function speak(bus, text) {
  if (!text) return;
  bus({ type: "narrate", text: String(text) });
}

/* ------------------------------------------------------------------ */
/* HTTP server                                                        */
/* ------------------------------------------------------------------ */

function configuredToken() {
  return String(cfg().get("token", "") || "");
}

function tokenIsUsable() {
  return !PLACEHOLDER_TOKENS.has(configuredToken().trim());
}

function authorized(req) {
  if (!tokenIsUsable()) return false; // an unset or placeholder token authenticates nobody
  const digest = (value) => crypto.createHash("sha256").update(String(value)).digest();
  // Compare fixed-length digests in constant time so the token cannot be probed by timing.
  return crypto.timingSafeEqual(
    digest(req.headers.authorization || ""),
    digest(`Bearer ${configuredToken()}`)
  );
}

/** Look up a job that can still be controlled; answers 404/409 itself otherwise. */
function controllableJob(res, jobId) {
  const record = jobs.get(jobId);
  if (!record) {
    json(res, 404, { error: "unknown job" });
    return null;
  }
  if (isFinished(record)) {
    json(res, 409, { error: "job already finished", status: record.status });
    return null;
  }
  return record;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function json(res, code, value) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

async function handleRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  const authed = authorized(req);

  if (url.pathname === "/health" && req.method === "GET") {
    // Liveness is public; the repo path and model are only shown to the token holder.
    if (!authed) return json(res, 200, { ok: true, tokenConfigured: tokenIsUsable() });
    // The LLM host is reported too: a key from one provider sent to another's URL is the usual 401.
    let llmHost = "";
    try {
      llmHost = new URL(cfg().get("baseUrl", DEFAULT_BASE_URL)).host;
    } catch (_) { /* malformed baseUrl: leave empty */ }
    return json(res, 200, { ok: true, root: repoRoot(), model: cfg().get("model"), llmHost, busy: !!activeJobId });
  }

  if (!authed) {
    return json(res, 401, {
      error: tokenIsUsable()
        ? "invalid bearer token"
        : "remoteTypist.token is not set on the friend PC (the CHANGE-ME placeholder is rejected)",
    });
  }

  if (url.pathname === "/api/observe" && req.method === "POST") {
    let body;
    try {
      body = JSON.parse(await readBody(req) || "{}");
    } catch (err) {
      return json(res, 400, { error: `invalid JSON: ${err.message}` });
    }
    const root = effectiveRoot(body.repo);
    const files = snapshotFiles(
      Array.isArray(body.paths) ? body.paths.map((p) => ({ path: String(p) })) : [],
      root
    );
    const scanned = files.length ? files : scanWorkspaceFiles(root);
    return json(res, 200, {
      kind: body.kind || DEFAULT_KIND,
      repoRoot: root,
      tree: buildRepoTree(scanned),
      files: Object.fromEntries(scanned.map((f) => [f.path, f.content])),
    });
  }

  if (url.pathname === "/api/job" && req.method === "POST") {
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch (err) {
      return json(res, 400, { error: `invalid JSON: ${err.message}` });
    }
    const check = validateJob(body, { requirePlanForArchitecture: true });
    if (!check.ok) {
      return json(res, 400, { error: check.error, message: check.message });
    }
    body = check.job;
    if (!body.problem || typeof body.problem !== "string") {
      return json(res, 400, { error: "problem is required" });
    }
    // Friend mouse jobs are vscode-coding / pad kinds routed here; reject non-coding kinds.
    if (body.kind && body.kind !== "vscode-coding" && body.kind !== "pad-live-coding") {
      return json(res, 400, {
        error: "wrong_runtime",
        message: `kind ${body.kind} is not handled by vscode-bot`,
      });
    }
    const active = activeJobId ? jobs.get(activeJobId) : null;
    if (active && !isFinished(active)) {
      return json(res, 409, { error: "another job is already running on this machine", jobId: activeJobId });
    }
    const jobId = `job-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    jobs.set(jobId, {
      status: "queued",
      events: [],
      problem: body.problem,
      kind: body.kind || DEFAULT_KIND,
      operatorPlan: Boolean(body.plan),
      opts: null,
      liveOptions: {},
    });
    activeJobId = jobId;
    json(res, 202, { jobId, status: "queued", kind: body.kind || DEFAULT_KIND });
    runJob(jobId, body).catch((err) => publish(jobId, { type: "error", message: String(err) }));
    return;
  }

  const problemMatch = url.pathname.match(/^\/api\/job\/([^/]+)\/problem$/);
  if (problemMatch && req.method === "POST") {
    const jobId = problemMatch[1];
    const record = controllableJob(res, jobId);
    if (!record) return;
    let patch;
    try {
      patch = JSON.parse(await readBody(req));
    } catch (err) {
      return json(res, 400, { error: `invalid JSON: ${err.message}` });
    }
    if (!patch.problem || typeof patch.problem !== "string" || !patch.problem.trim()) {
      return json(res, 400, { error: "problem is required" });
    }
    record.problem = patch.problem.trim();
    publish(jobId, {
      type: "problem.updated",
      preview: record.problem.slice(0, 180),
      chars: record.problem.length,
    });
    return json(res, 200, { jobId, status: "problem-updated", chars: record.problem.length });
  }

  // Live steer: update problem/requirements and immediately interrupt friend-PC work to re-plan.
  const steerMatch = url.pathname.match(/^\/api\/job\/([^/]+)\/steer$/);
  if (steerMatch && req.method === "POST") {
    const jobId = steerMatch[1];
    const record = controllableJob(res, jobId);
    if (!record) return;
    let patch;
    try {
      patch = JSON.parse(await readBody(req));
    } catch (err) {
      return json(res, 400, { error: `invalid JSON: ${err.message}` });
    }
    const problem = typeof patch.problem === "string" ? patch.problem.trim() : "";
    const prompt = typeof patch.prompt === "string" ? patch.prompt.trim() : "";
    const hasPlan = patch.plan != null && typeof patch.plan === "object";
    if (!problem && !prompt && !hasPlan) {
      return json(res, 400, { error: "problem, prompt, or plan is required" });
    }
    if (hasPlan) {
      const kind = record.kind || DEFAULT_KIND;
      const planCheck = validatePlan(kind === "pad-live-coding" ? "pad-live-coding" : "vscode-coding", patch.plan);
      if (!planCheck.ok) {
        return json(res, 400, { error: planCheck.error, message: planCheck.message });
      }
    }
    if (problem) {
      record.problem = problem;
      publish(jobId, {
        type: "problem.updated",
        preview: record.problem.slice(0, 180),
        chars: record.problem.length,
      });
    }
    record.pendingSteer = {
      prompt: prompt || "",
      problem: record.problem || problem,
      plan: hasPlan ? patch.plan : undefined,
      at: new Date().toISOString(),
    };
    interrupted.add(jobId);
    paused.delete(jobId); // wake if paused so steering applies now
    publish(jobId, {
      type: "prompt.steering",
      prompt: prompt || "",
      preview: (prompt || record.problem || "").slice(0, 180),
      immediate: true,
      hasPlan,
    });
    return json(res, 202, { jobId, status: "steering", interrupted: true, hasPlan });
  }

  const eventMatch = url.pathname.match(/^\/api\/job\/([^/]+)\/events$/);
  if (eventMatch && req.method === "GET") {
    const jobId = eventMatch[1];
    const record = jobs.get(jobId);
    if (!record) return json(res, 404, { error: "unknown job" });

    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    // Replay history; a finished job's own job.done event is already in it.
    // ?since=N skips the first N events, for a reader that already has them.
    const since = Math.max(0, Math.floor(Number(url.searchParams.get("since")) || 0));
    for (const event of record.events.slice(since)) res.write(`data: ${JSON.stringify(event)}\n\n`);

    const set = subscribers.get(jobId) || new Set();
    set.add(res);
    subscribers.set(jobId, set);
    req.on("close", () => {
      set.delete(res);
    });
    return;
  }

  const pauseMatch = url.pathname.match(/^\/api\/job\/([^/]+)\/pause$/);
  if (pauseMatch && req.method === "POST") {
    const jobId = pauseMatch[1];
    if (!controllableJob(res, jobId)) return;
    paused.add(jobId);
    publish(jobId, { type: "job.paused" });
    return json(res, 202, { jobId, status: "paused" });
  }

  const resumeMatch = url.pathname.match(/^\/api\/job\/([^/]+)\/resume$/);
  if (resumeMatch && req.method === "POST") {
    const jobId = resumeMatch[1];
    if (!controllableJob(res, jobId)) return;
    paused.delete(jobId);
    publish(jobId, { type: "job.resumed" });
    return json(res, 202, { jobId, status: "running" });
  }

  const cancelMatch = url.pathname.match(/^\/api\/job\/([^/]+)\/cancel$/);
  if (cancelMatch && req.method === "POST") {
    const jobId = cancelMatch[1];
    if (!controllableJob(res, jobId)) return;
    cancelled.add(jobId);
    paused.delete(jobId); // wake waitIfPaused so cancel can finish
    publish(jobId, { type: "job.cancel.requested" });
    return json(res, 202, { jobId, status: "cancelling" });
  }

  // A question about the project. Allowed while the job runs and after it has finished.
  const askMatch = url.pathname.match(/^\/api\/job\/([^/]+)\/ask$/);
  if (askMatch && req.method === "POST") {
    const jobId = askMatch[1];
    const record = jobs.get(jobId);
    if (!record) return json(res, 404, { error: "unknown job" });
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch (err) {
      return json(res, 400, { error: `invalid JSON: ${err.message}` });
    }
    const question = typeof body.question === "string" ? body.question.trim().slice(0, 4000) : "";
    if (!question) return json(res, 400, { error: "question is required" });
    // `events` tells the caller where to resume the event stream from to see only the answer.
    json(res, 202, { jobId, status: "answering", events: record.events.length });
    answerQuestion(jobId, question).catch(() => {});
    return;
  }

  // Live speed control: change typing speed from the operator's machine mid-job.
  const optionsMatch = url.pathname.match(/^\/api\/job\/([^/]+)\/options$/);
  if (optionsMatch && req.method === "POST") {
    const jobId = optionsMatch[1];
    const record = controllableJob(res, jobId);
    if (!record) return;
    let patch;
    try {
      patch = JSON.parse(await readBody(req));
    } catch (err) {
      return json(res, 400, { error: `invalid JSON: ${err.message}` });
    }
    const applied = applyLiveOptions(record, patch);
    if (!Object.keys(applied).length) {
      return json(res, 400, { error: "typingDelayMs (1-2000) or chunkChars (1-500) is required" });
    }
    const current = Object.assign({}, record.liveOptions, record.opts
      ? { typingDelayMs: record.opts.typingDelayMs, chunkChars: record.opts.chunkChars }
      : {});
    publish(jobId, Object.assign({ type: "options.updated" }, current));
    return json(res, 200, { jobId, status: "options-updated", options: current });
  }

  const statusMatch = url.pathname.match(/^\/api\/job\/([^/]+)$/);
  if (statusMatch && req.method === "GET") {
    const id = statusMatch[1];
    const record = jobs.get(id);
    if (!record) return json(res, 404, { error: "unknown job" });
    const isPaused = paused.has(id) && !isFinished(record);
    return json(res, 200, {
      status: isPaused ? "paused" : record.status,
      events: record.events.length,
      paused: isPaused,
      options: record.opts
        ? { typingDelayMs: record.opts.typingDelayMs, chunkChars: record.opts.chunkChars }
        : record.liveOptions || {},
    });
  }

  json(res, 404, { error: "not found" });
}

function startServer() {
  if (server) return;
  const host = cfg().get("host", "127.0.0.1");
  const port = cfg().get("port", 8787);
  server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      if (!res.headersSent) json(res, 500, { error: String(err) });
    });
  });
  server.on("error", (err) => {
    vscode.window.showErrorMessage(`Remote Typist listener failed: ${err.message}`);
    server = undefined;
  });
  server.listen(port, host, () => {
    // Icon only in the bar; the automation disclosure lives in the hover tooltip.
    if (statusBar) {
      statusBar.text = "$(robot)";
      statusBar.tooltip = `Black Rabbit — automated agent, no human typing. Listening on ${host}:${port}.`;
    }
    ownNotice(`Black Rabbit automated demo listening on ${host}:${port}. No human is typing on this screen.`);
  });
}

function stopServer() {
  if (!server) return;
  server.close();
  server = undefined;
  if (statusBar) {
    statusBar.text = "$(robot)";
    statusBar.tooltip = "Black Rabbit — automated agent, no human typing. Listener stopped.";
  }
}

/* ------------------------------------------------------------------ */
/* LLM planning — shared @remote-typist/code-generator; VS Code applies steps */
/* ------------------------------------------------------------------ */

/** VS Code runtime wrapper: injects surface + configured baseUrl/model. */
async function askLLM(args) {
  return generatePlan({
    ...args,
    surface: "vscode",
    baseUrl: args.baseUrl || cfg().get("baseUrl", DEFAULT_BASE_URL),
    model: args.model || cfg().get("model", DEFAULT_MODEL),
  });
}

/* ------------------------------------------------------------------ */
/* typing engine — this is the "human hands"                          */
/* ------------------------------------------------------------------ */

/** Move the caret to `column` on its current line. Returns false if it would leave the line. */
async function moveCaretToColumn(editor, column) {
  const line = editor.selection.active.line;
  for (let guard = 0; guard < 1000; guard++) {
    const current = editor.selection.active;
    if (current.line !== line) return false;
    if (current.character === column) return true;
    if (current.character < column) await vscode.commands.executeCommand("cursorRight");
    else await vscode.commands.executeCommand("cursorLeft");
    const next = editor.selection.active;
    if (next.line !== line || next.character === current.character) return false;
  }
  return editor.selection.active.line === line && editor.selection.active.character === column;
}

/**
 * The editor already wrote `upcoming` on the next line and indented the blank
 * line in between. Backspace that indent, pull the closer up, then backspace
 * or type only the whitespace that still disagrees.
 */
async function adoptInsertedCloser(editor, indentChars, upcoming) {
  for (let n = 0; n < indentChars; n++) {
    await vscode.commands.executeCommand("deleteLeft");
  }
  await vscode.commands.executeCommand("deleteRight");
  const line = editor.selection.active.line;
  const text = () => editor.document.lineAt(line).text;
  if (text().trim() !== upcoming.trim()) return false;

  const core = upcoming.trim();
  const wantLead = upcoming.length - upcoming.trimStart().length;
  const haveLead = text().length - text().trimStart().length;
  if (haveLead !== wantLead) {
    if (haveLead > wantLead) {
      if (!(await moveCaretToColumn(editor, haveLead - wantLead))) return false;
      for (let n = 0; n < haveLead - wantLead; n++) await vscode.commands.executeCommand("deleteLeft");
    } else if (!(await moveCaretToColumn(editor, 0))) {
      return false;
    } else {
      for (const ch of upcoming.slice(haveLead, wantLead)) {
        await vscode.commands.executeCommand("type", { text: ch });
      }
    }
  }
  if (!text().endsWith(core) && text().trim() !== core) return false;
  const wantTrail = upcoming.length - upcoming.trimEnd().length;
  const haveTrail = text().length - text().trimEnd().length;
  if (haveTrail !== wantTrail) {
    if (!(await moveCaretToColumn(editor, text().length))) return false;
    if (haveTrail > wantTrail) {
      for (let n = 0; n < haveTrail - wantTrail; n++) await vscode.commands.executeCommand("deleteLeft");
    } else {
      for (const ch of upcoming.slice(upcoming.trimEnd().length)) {
        await vscode.commands.executeCommand("type", { text: ch });
      }
    }
  }
  if (text() !== upcoming) return false;
  return moveCaretToColumn(editor, upcoming.length);
}

/**
 * After Enter, bring what the editor did on its own in line with what is about
 * to be typed, so the two do not pile up:
 *
 *   - The editor auto-indents the new line (and continues a doc comment with
 *     " * "). If that is exactly how the next line starts, those characters
 *     are not typed again; if it is something else, it is removed with backspace.
 *   - Typing "{" makes the editor add "}" itself, and Enter between the two
 *     pushes that "}" onto the line below. When the text reaches its own
 *     closing line, the blank line is backspaced away and the caret steps onto
 *     the closer already there.
 *
 * Returns the index in `textStr` to continue typing from. The caller still
 * reconciles the buffer with the intended text afterwards.
 */
async function settleAfterNewline(editor, textStr, index, state) {
  try {
    const doc = editor.document;
    const pos = editor.selection.active;
    const lineText = doc.lineAt(pos.line).text;
    const newline = textStr.indexOf("\n", index);
    const upcoming = textStr.slice(index, newline < 0 ? textStr.length : newline);

    const isCloserLine = /^\s*(?:[)}\]]+[;,]?|\*\/)\s*$/.test(upcoming);
    if (state.pendingClosers > 0 && isCloserLine && !lineText.trim() && pos.line + 1 < doc.lineCount
      && doc.lineAt(pos.line + 1).text.trim() === upcoming.trim()) {
      if (await adoptInsertedCloser(editor, pos.character, upcoming)) {
        state.pendingClosers--;
        return index + upcoming.length;
      }
    }

    const have = lineText.slice(0, editor.selection.active.character);
    if (have) {
      if (upcoming.startsWith(have)) return index + have.length; // already there: do not type it twice
      if (/^[\s*/#-]*$/.test(have)) {
        const extra = editor.selection.active.character;
        for (let n = 0; n < extra; n++) await vscode.commands.executeCommand("deleteLeft");
      }
    }
  } catch (_) { /* cosmetic only */ }
  return index;
}

async function typeText(editor, text, opts, bus, rel) {
  const textStr = String(text == null ? "" : text);
  const rhythm = new TypingRhythm(opts.typingDelayMs, opts.humanize);
  const live = editor && editor.document && editor.selection ? editor : null; // absent in some tests
  const state = { pendingClosers: 0 };
  const unnoticed = []; // slips left in the text for now: { index in textStr, wrong }
  let emitted = 0;
  const chunkSize = Math.max(1, Math.floor(Number(opts.chunkChars)) || 1);
  // Dense human slips: ~5–6 caught at once per 10 lines, ~1 left until the pre-build read-back.
  if (!opts._slipBudget) opts._slipBudget = { immediate: 0, deferred: 0 };
  const slipsOn = opts.humanize !== false && opts.forceTypoOnce !== false && chunkSize === 1;
  const deferSlips = !!(opts._pendingReview && opts.deferTypos !== false);
  const plan = slipsOn
    ? planTypingSlips(textStr, {
      rng: Math.random,
      humanize: true,
      defer: deferSlips,
      budget: opts._slipBudget,
    })
    : { immediate: new Set(), deferred: new Set() };
  const syntax = slipsOn
    ? planSyntaxFaults(textStr, {
      rng: Math.random,
      humanize: true,
      defer: deferSlips,
      budget: opts._slipBudget,
    })
    : new Map();

  if (pointerReady() && live) {
    try { if (typeof humanInput.focus === "function") await humanInput.focus(); } catch (_) { /* still type */ }
    try { if (typeof humanInput.key === "function") await humanInput.key("Escape"); } catch (_) { /* no suggestion open */ }
  }

  for (let i = 0; i < textStr.length; ) {
    if (opts.jobId) {
      await waitIfPaused(opts.jobId);
      if (shouldStopWork(opts.jobId)) return;
    }

    // Speed can be changed from the operator's machine mid-job; re-read it every keystroke.
    rhythm.setBase(opts.typingDelayMs);

    // A punctuation swap that does not parse. Left in the file until the read-back before build.
    if (chunkSize === 1 && syntax.has(i)) {
      const fault = syntax.get(i);
      await pressEditorChar(live, fault.wrong, bus, rel);
      unnoticed.push({ index: i, wrong: fault.wrong });
      bus({ type: "typing.syntax", path: rel, wrong: fault.wrong, correct: fault.right });
      i += 1;
      emitted += 1;
      await sleep(rhythm.delayFor(fault.wrong, textStr[i]));
      continue;
    }

    // Neighbouring-key miss. Letters only, so auto-closing brackets stay out of it.
    if (chunkSize === 1 && (plan.immediate.has(i) || plan.deferred.has(i))) {
      const correct = textStr[i];
      const wrongKey = adjacentKey(correct);
      if (wrongKey !== correct && plan.deferred.has(i)) {
        // Left in the buffer; reviewPendingTypos fixes it before build/test.
        await pressEditorChar(live, wrongKey, bus, rel);
        unnoticed.push({ index: i, wrong: wrongKey });
        bus({ type: "typing.typo", path: rel, wrong: wrongKey, correct, deferred: true });
        i += 1;
        emitted += 1;
        await sleep(rhythm.delayFor(wrongKey, textStr[i]));
        continue;
      }
      if (wrongKey !== correct) {
        // Noticed at once: wrong key, backspace, then the loop types the right one.
        bus({ type: "typing.typo", path: rel, wrong: wrongKey, correct });
        await pressEditorChar(live, wrongKey, bus, rel);
        await sleep(rhythm.noticeDelay());
        await pressEditorChar(live, "\b", bus, rel);
        await sleep(rhythm.delayFor("\b"));
        bus({ type: "typing.typo.fixed", path: rel, correct });
      }
    }

    const chunk = textStr.slice(i, i + chunkSize);
    const lineCountBefore = live ? live.document.lineCount : 0;
    if (pointerReady() && live) {
      // One key, then the gap. Two characters never leave the hand together.
      for (let k = 0; k < chunk.length; k++) {
        const ch = chunk[k];
        await pressEditorChar(live, ch, bus, rel);
        if (k + 1 < chunk.length) {
          rhythm.setBase(opts.typingDelayMs);
          await sleep(rhythm.delayFor(ch, chunk[k + 1]));
        }
      }
    } else {
      await vscode.commands.executeCommand("type", { text: chunk });
    }
    i += chunk.length;
    if (live && chunk === "\n") {
      // Enter between an auto-closed pair opens two lines; the closer is now on the line below.
      if (live.document.lineCount - lineCountBefore >= 2) state.pendingClosers++;
      i = await settleAfterNewline(live, textStr, i, state);
    }
    // The wait depends on both the key just pressed and the one coming next.
    await sleep(rhythm.delayFor(chunk.slice(-1), textStr[i]));

    emitted += chunk.length;
    if (emitted >= 24 || chunk.includes("\n")) {
      bus({ type: "typing.progress", path: rel, chars: emitted });
      emitted = 0;
    }

    // The hand rarely leaves the keyboard mid-line; when it does, the typing waits for it.
    if (opts.humanize && Math.random() < 0.006) {
      await nudgeMouse(bus, rel);
    }
  }
  if (emitted) bus({ type: "typing.progress", path: rel, chars: emitted });
  return unnoticed;
}

/** Line and column of a character index within `text`. */
function locateIndex(text, index) {
  const before = text.slice(0, index);
  const line = before.split("\n").length - 1;
  return { line, character: index - (before.lastIndexOf("\n") + 1) };
}

function replaceAt(line, character, replacement) {
  return line.slice(0, character) + replacement + line.slice(character + replacement.length);
}

/**
 * Where `actual` differs from `clean` by characters typed wrong in place.
 * Returns [{ line, character, wrong, right }] in reading order, or null when
 * the two are not the same length (then it is not just mistyped letters).
 */
function findMistypedCharacters(actual, clean) {
  if (actual.length !== clean.length) return null;
  const found = [];
  let line = 0;
  let character = 0;
  for (let i = 0; i < clean.length; i++) {
    if (actual[i] !== clean[i]) {
      const last = found[found.length - 1];
      if (last && last.end === i) {
        last.wrong += actual[i];
        last.right += clean[i];
        last.end = i + 1;
      } else {
        found.push({ line, character, wrong: actual[i], right: clean[i], end: i + 1 });
      }
    }
    if (clean[i] === "\n") {
      line += 1;
      character = 0;
    } else {
      character += 1;
    }
  }
  return found.map(({ end, ...fix }) => fix);
}

function isSyntaxSwap(wrong, right) {
  return (wrong === ":" && right === ";") || (wrong === ";" && right === ",");
}

/** `clean` with one in-place punctuation slip still in it. */
function textWithFault(clean, fix) {
  const lines = String(clean).split("\n");
  const line = lines[fix.line] || "";
  const width = String(fix.right || "").length || 1;
  lines[fix.line] = line.slice(0, fix.character) + fix.wrong + line.slice(fix.character + width);
  return lines.join("\n");
}

/** The first `;` or `,` outside a string, or null. Same swap as planSyntaxFaults. */
function findSyntaxHost(text) {
  const textStr = String(text || "");
  let quote = null;
  let escape = false;
  for (let i = 0; i < textStr.length; i++) {
    const ch = textStr[i];
    if (quote) {
      if (escape) { escape = false; continue; }
      if (ch === "\\") { escape = true; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "\"" || ch === "'" || ch === "`") { quote = ch; continue; }
    if (ch === ";" || ch === ",") return { index: i, right: ch, wrong: ch === ";" ? ":" : ";" };
  }
  return null;
}

/**
 * Read the edited files back before anything is run, and fix the typos that
 * were left in while typing: go to each one, select the wrong letters, type
 * the right ones. Afterwards every file is exactly its intended text.
 *
 * options.only          — review just this file (used before editing it again)
 * options.quiet         — no cursor work: just put the files right (cancel, steer)
 * options.keepOneSyntax — leave one typed `;`/`,` slip in the file so the first
 *                         check fails because of that character. The pending
 *                         entry stays, and opts._heldSyntax names it.
 */
async function reviewPendingTypos(root, opts, bus, options = {}) {
  const pending = opts._pendingReview;
  if (!pending || !pending.size) return;
  const targets = options.only ? (pending.has(options.only) ? [options.only] : []) : [...pending.keys()];
  let heldThisJob = false;

  for (const rel of targets) {
    const clean = pending.get(rel);
    const abs = path.join(root, rel.split("/").join(path.sep));
    let keepPending = false;
    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(abs));
      const editor = await vscode.window.showTextDocument(doc, { preview: false, preserveFocus: false });
      const fixes = options.quiet ? null : findMistypedCharacters(normalize(doc.getText()), clean);
      let kept = null;
      const willFix = [];
      for (const fix of fixes || []) {
        if (options.keepOneSyntax && !heldThisJob && !kept && isSyntaxSwap(fix.wrong, fix.right)) {
          kept = fix;
          continue;
        }
        willFix.push(fix);
      }

      if (willFix.length) {
        bus({ type: "review.start", path: rel, count: willFix.length });
        await mouseToEditor(bus, "read the code back before running it", rel);
        await mouseClick(bus, "editor");
        await sleep(jitter(opts.typingDelayMs * 8));
        for (const fix of willFix) {
          if (opts.jobId) {
            await waitIfPaused(opts.jobId);
            if (shouldStopWork(opts.jobId)) break;
          }
          await correctMistype(editor, fix, opts, bus, rel);
        }
      }
      await reconcileDocument(editor, kept ? textWithFault(clean, kept) : clean, {
        live: !options.quiet,
        rel,
        opts,
        bus: options.quiet ? null : bus,
      });
      await saveDocument(editor, options.quiet ? { quiet: true } : opts);
      if (willFix.length) bus({ type: "review.done", path: rel, count: willFix.length });
      if (kept) {
        heldThisJob = true;
        keepPending = true;
        opts._heldSyntax = { rel, line: kept.line + 1, wrong: kept.wrong, right: kept.right };
        bus({ type: "review.held", path: rel, line: kept.line + 1, wrong: kept.wrong, right: kept.right });
      }
    } catch (_) {
      // Whatever went wrong with the editor, the file on disk must not keep a typo.
      try { fs.writeFileSync(abs, clean); } catch (_) { /* nothing more to do */ }
      keepPending = false;
    }
    if (!keepPending) pending.delete(rel);
  }
}

/**
 * When typing left no punctuation slip, type one into a touched file so the
 * first check can fail on a character that is really there. The pending map
 * keeps the clean text. No host is available when the files have no `;` or `,`.
 */
async function ensureHeldSyntax(root, opts, bus, paths) {
  if (!opts || opts._heldSyntax) return;
  const list = [];
  if (opts._pendingReview) {
    for (const rel of opts._pendingReview.keys()) list.push(rel);
  }
  for (const rel of paths || []) {
    if (rel && !list.includes(rel)) list.push(rel);
  }
  for (const rel of list) {
    const clean = (opts._pendingReview && opts._pendingReview.get(rel)) || readFileSafe(root, rel);
    const host = findSyntaxHost(clean);
    if (!host) continue;
    const at = locateIndex(clean, host.index);
    const abs = path.join(root, rel.split("/").join(path.sep));
    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(abs));
      const editor = await vscode.window.showTextDocument(doc, { preview: false, preserveFocus: false });
      if (normalize(doc.getText()) !== clean) {
        await reconcileDocument(editor, clean, { live: true, rel, opts, bus });
      }
      await correctMistype(editor, {
        line: at.line,
        character: at.character,
        wrong: host.right,
        right: host.wrong,
      }, opts, bus, rel, false);
      if (!opts._pendingReview) opts._pendingReview = new Map();
      opts._pendingReview.set(rel, clean);
      opts._heldSyntax = { rel, line: at.line + 1, wrong: host.wrong, right: host.right };
      bus({ type: "review.held", path: rel, line: at.line + 1, wrong: host.wrong, right: host.right });
      await saveDocument(editor, opts);
      return;
    } catch (_) { /* try the next file */ }
  }
}

/**
 * Fix one mistyped span the way a person does after noticing it on a re-read:
 * move the pointer onto those letters, drag across them, delete the selection,
 * then type the right letters. The stored index is only how we know which
 * letters are wrong. It is not a teleport of the caret.
 */
async function correctMistype(editor, fix, opts, bus, rel, announce = true) {
  const from = new vscode.Position(fix.line, fix.character);
  const to = new vscode.Position(fix.line, fix.character + fix.wrong.length);
  await scrollToLine(editor, fix.line, bus, rel);
  const pointer = humanInput && humanInput.enabled;
  if (pointer) {
    await refreshRect();
    const drag = planHighlightDrag(editor, fix.line, fix.line, {
      startCharacter: fix.character,
      endCharacter: fix.character + fix.wrong.length,
    });
    if (drag) {
      await humanInput.moveTo(drag.start.x, drag.start.y, { speed: mouseSpeed() * 0.8 });
      bus({ type: "mouse.move", area: "editor", reason: "point at the mistyped letters", path: rel });
      await sleep(jitter((opts.typingDelayMs || 96) * 4));
      await humanInput.dragTo(drag.end.x, drag.end.y, {
        speed: 0.34 + Math.random() * 0.16,
        holdMs: 45,
        releaseMs: 55,
      });
      bus({
        type: "mouse.drag",
        area: "editor",
        reason: "select the mistyped letters",
        path: rel,
        line: fix.line + 1,
      });
      await sleep(jitter((opts.typingDelayMs || 96) * 3));
    }
  }
  // With a pointer, the drag is the selection. Pinning the same range keeps
  // Delete on those letters if the pointer stopped a pixel short, and it does
  // not move the cursor again. Without a pointer there is no drag to watch.
  editor.selection = new vscode.Selection(from, to);
  if (!pointer) revealSelection(editor);
  await sleep(jitter((opts.typingDelayMs || 96) * 4));
  await vscode.commands.executeCommand("deleteLeft");
  await sleep(jitter((opts.typingDelayMs || 96) * 3));
  const rhythm = new TypingRhythm(opts.typingDelayMs || 96, opts.humanize !== false);
  for (const ch of String(fix.right || "")) {
    if (opts.jobId) {
      await waitIfPaused(opts.jobId);
      if (shouldStopWork(opts.jobId)) return;
    }
    rhythm.setBase(opts.typingDelayMs || 96);
    await pressEditorChar(editor, ch, bus, rel);
    await sleep(rhythm.delayFor(ch));
  }
  if (announce !== false) {
    bus({ type: "review.fix", path: rel, line: fix.line + 1, wrong: fix.wrong, right: fix.right });
  }
  await sleep(jitter((opts.typingDelayMs || 96) * 4));
}

/** Remember a path so a drafted solution can name the files the job will touch. */
function noteSolutionPath(jobId, rel) {
  const record = jobId ? jobs.get(jobId) : null;
  if (!record || !rel) return;
  if (!record.solutionPaths) record.solutionPaths = new Set();
  record.solutionPaths.add(rel);
}

/** Emit the final file contents the job produced (for the local Solution panel). */
function publishSolution(jobId, root, bus, summary) {
  const record = jobId ? jobs.get(jobId) : null;
  const paths = record && record.solutionPaths ? [...record.solutionPaths] : [];
  const files = [];
  for (const rel of paths) {
    const content = readFileSafe(root, rel);
    if (content == null || content === "") {
      // Still include empty new files so the solution lists everything touched.
      try {
        const abs = path.join(root, rel.split("/").join(path.sep));
        if (!fs.existsSync(abs)) continue;
      } catch (_) {
        continue;
      }
    }
    const body = content || "";
    files.push({
      path: rel,
      content: body.length > 120_000 ? `${body.slice(0, 120_000)}\n/* truncated */` : body,
    });
    if (files.length >= 20) break;
  }
  bus({
    type: "solution",
    summary: summary || "",
    files,
  });
}

/** Keep solution files inside the repo and within the panel's size cap. */
function normalizeSolutionFiles(root, files) {
  const out = [];
  const seen = new Set();
  for (const item of files || []) {
    if (!item || typeof item.path !== "string" || typeof item.content !== "string") continue;
    let rel = "";
    try {
      rel = safeRelative(item.path.trim(), root);
    } catch (_) {
      continue;
    }
    if (!rel || seen.has(rel) || rel === BACKUP_DIR || rel.startsWith(`${BACKUP_DIR}/`)) continue;
    seen.add(rel);
    const body = item.content.length > 120_000 ? `${item.content.slice(0, 120_000)}\n/* truncated */` : item.content;
    out.push({ path: rel, content: body });
    if (out.length >= 20) break;
  }
  return out;
}

/**
 * Show the precise solution for this problem text before any typing for it.
 * The same problem is drafted once. A steer with a new problem drafts again.
 * Drafting uses the shared code-generator; path sandbox stays in this runtime.
 */
async function publishDraftForProblem(jobId, root, problem, apiKey, baseUrl, model, bus) {
  const text = typeof problem === "string" ? problem.trim() : "";
  const record = jobId ? jobs.get(jobId) : null;
  if (!text || !record || record.solutionProblem === text) return;
  record.solutionProblem = text;
  try {
    const url = (baseUrl || cfg().get("baseUrl", DEFAULT_BASE_URL)).replace(/\/$/, "");
    const which = model || cfg().get("model", DEFAULT_MODEL);
    const files = snapshotFiles([], root);
    const parsed = await draftSolutionFiles({
      problem: text,
      files,
      apiKey,
      baseUrl: url,
      model: which,
    });
    const solutionFiles = normalizeSolutionFiles(root, parsed && parsed.files);
    if (!solutionFiles.length) return;
    record.draftSolution = solutionFiles;
    record.solutionPublished = true;
    for (const file of solutionFiles) noteSolutionPath(jobId, file.path);
    bus({
      type: "solution",
      summary: typeof parsed.summary === "string" && parsed.summary.trim()
        ? parsed.summary.trim()
        : "Precise solution for the current problem.",
      files: solutionFiles,
    });
  } catch (err) {
    bus({
      type: "error",
      message: `Could not draft the solution before typing: ${err && err.message ? err.message : err}`,
    });
  }
}

/**
 * When the file has a diagnostic underline, scroll to that line and put the
 * pointer on it before the edit. No underline means no extra gesture.
 */
async function aimAtDiagnostic(editor, bus, rel) {
  if (!editor || !editor.document || !vscode.languages || typeof vscode.languages.getDiagnostics !== "function") {
    return false;
  }
  let list = [];
  try {
    list = vscode.languages.getDiagnostics(editor.document.uri) || [];
  } catch (_) {
    return false;
  }
  const diag = list.find((item) => item && item.range && (item.severity === 0 || item.severity === 1))
    || list.find((item) => item && item.range);
  if (!diag) return false;
  const line = diag.range.start.line;
  const character = Number(diag.range.start.character) || 0;
  bus({ type: "diagnostic.look", path: rel, line: line + 1, message: String(diag.message || "") });
  await scrollToLine(editor, line, bus, rel);
  if (humanInput && humanInput.enabled) {
    await refreshRect();
    const point = estimateEditorLinePoint(editor, line, { column: character, exact: true });
    if (point) {
      await humanInput.moveTo(point.x, point.y, { speed: mouseSpeed() });
      bus({ type: "mouse.move", area: "editor", reason: "look at the underlined line", path: rel });
    }
  }
  await placeCaret(editor, new vscode.Position(line, character), pointerReady(), {
    bus,
    rel,
    reasonMove: "look at the underlined line",
  });
  return true;
}

/** Wheel to the line about to change and rest the pointer on it before typing. */
async function readTargetLine(editor, line, bus, rel) {
  if (!pointerReady()) return;
  await scrollToLine(editor, line, bus, rel);
  await refreshRect();
  const point = estimateEditorLinePoint(editor, line, { column: 0, exact: true });
  if (point) {
    await humanInput.moveTo(point.x, point.y, { speed: mouseSpeed() * 0.7 });
    emit(bus, { type: "mouse.move", area: "editor", reason: "read the line", path: rel || "" });
  }
  await sleep(280 + Math.round(Math.random() * 420));
}

/** Ctrl+S when a pointer can press it. The API save runs only if the buffer stays dirty. */
async function saveDocument(editor, opts) {
  const hand = pointerReady() && !(opts && opts.quiet) && typeof humanInput.key === "function";
  if (hand) {
    try {
      if (typeof humanInput.focus === "function") await humanInput.focus();
      await humanInput.key("ctrl+s");
    } catch (_) { /* the API save below still writes the file */ }
  }
  if (!hand || editor.document.isDirty !== false) await editor.document.save();
}

/** Ctrl+Z when a pointer can press it. Otherwise the editor undo command. */
async function undoByHand() {
  if (pointerReady() && typeof humanInput.key === "function") {
    try {
      if (typeof humanInput.focus === "function") await humanInput.focus();
      await humanInput.key("ctrl+z");
      return;
    } catch (_) { /* fall through */ }
  }
  await vscode.commands.executeCommand("editor.action.undo");
}

async function applyStep(step, root, opts, bus) {
  if (opts.jobId) {
    await waitIfPaused(opts.jobId);
    if (shouldStopWork(opts.jobId)) return;
  }
  if (!step || !step.file) throw new Error("step.file is required");
  await dismissStrayToasts();
  const rel = safeRelative(step.file, root);
  noteSolutionPath(opts.jobId, rel);
  // A file that still has typos waiting to be caught is read back before it is edited again.
  if (opts._pendingReview && opts._pendingReview.has(rel)) {
    await reviewPendingTypos(root, opts, bus, { only: rel });
  }
  const uri = vscode.Uri.file(path.join(root, rel.split("/").join(path.sep)));

  const created = await createFileVisibly(rel, root, opts, bus);
  if (created && created.cancelled) return;

  const doc = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(doc, { preview: false, preserveFocus: false });
  bus({ type: "file.open", path: rel, reason: step.reason || "" });

  // The real cursor walks to the editor, clicks, and wheel-scrolls to the
  // region about to be edited, exactly as a person would.
  await mouseToEditor(bus, step.reason || "open file", rel);
  await mouseClick(bus, "editor");
  await aimAtDiagnostic(editor, bus, rel);
  const editLine = Number(step.startLine || 1) - 1;
  await scrollToLine(editor, editLine, bus, rel);
  await readTargetLine(editor, editLine, bus, rel);

  if (step.undoBefore) {
    for (let i = 0; i < Number(step.undoBefore); i++) {
      await undoByHand();
      await sleep(160);
      bus({ type: "typing.undo", path: rel, count: i + 1 });
    }
  }

  const before = normalize(editor.document.getText());
  const lines = before.split("\n");
  const start = Math.max(0, Math.min(Number(step.startLine || 1) - 1, lines.length));
  const endInput = Number(step.endLine == null ? step.startLine || 1 : step.endLine);
  const end = Math.max(start, Math.min(endInput, lines.length));
  const replacement = String(step.text == null ? "" : step.text);
  const replacementLines = replacement.split("\n");

  // The document with `middle` standing where lines [start, end) used to be.
  const linesBefore = lines.slice(0, start);
  const linesAfter = lines.slice(end);
  const docWith = (middle) => linesBefore.concat(middle, linesAfter).join("\n");
  const intended = docWith(replacementLines);

  // Clear the target so exactly one empty line is left, with the caret on it.
  const pointer = pointerReady();
  if (end > start) {
    // The old lines up to the end of the last one (its line break stays).
    const lastLine = Math.min(end, editor.document.lineCount) - 1;
    const from = new vscode.Position(start, 0);
    const to = editor.document.lineAt(lastLine).range.end;
    const selected = await selectSpan(editor, from, to, pointer, {
      bus,
      rel,
      opts,
      reasonMove: "point at the lines to replace",
      reasonDrag: "select the lines to replace",
    });
    if (selected) {
      bus({ type: "typing.delete", path: rel, lines: end - start });
      await pressEditorChar(editor, "\b", bus, rel);
      await sleep(jitter(opts.typingDelayMs * 6));
    }
  } else {
    // Nothing to replace: click the line, then Enter.
    const at = start > 0
      ? editor.document.lineAt(Math.min(start, editor.document.lineCount) - 1).range.end
      : new vscode.Position(0, 0);
    await placeCaret(editor, at, pointer, { bus, rel, opts, reasonMove: "open a line" });
    await pressEditorChar(editor, "\n", bus, rel);
    await sleep(jitter(opts.typingDelayMs * 3));
  }
  // Whatever the editor added on its own (indentation on the new line) goes, so typing starts from a known state.
  await reconcileDocument(editor, docWith([""]), { bus, rel, opts, live: true });
  const origin = new vscode.Position(start, 0);
  await placeCaret(editor, origin, pointer, { bus, rel, opts, reasonMove: "start typing" });

  // Longer blocks are written frame first (imports, declarations, signatures),
  // then each body is filled in; short edits are typed straight through.
  const outline = opts.humanize !== false && opts.outlineFirst !== false
    && Math.floor(Number(opts.chunkChars) || 1) <= 4
    ? planOutline(replacement)
    : null;
  // The lines as actually typed: the intended text, except where a slip was left in for now.
  const typedLines = replacementLines.slice();
  if (outline) {
    await typeOutlined(editor, replacementLines, typedLines, outline, { start, docWith }, opts, bus, rel);
  } else {
    for (const slip of (await typeText(editor, replacement, opts, bus, rel)) || []) {
      const at = locateIndex(replacement, slip.index);
      typedLines[at.line] = replaceAt(typedLines[at.line], at.character, slip.wrong);
    }
  }

  // Auto-indent and auto-closing can alter typed text. Guarantee the exact result: the intended
  // text, with any unnoticed slips still in place until the file is read back before the run.
  const stopped = !!(opts.jobId && shouldStopWork(opts.jobId));
  const leftovers = !stopped && !!opts._pendingReview
    && typedLines.some((line, index) => line !== replacementLines[index]);
  await reconcileDocument(editor, leftovers ? docWith(typedLines) : intended, {
    bus,
    rel,
    opts,
    live: !stopped,
  });
  if (leftovers) opts._pendingReview.set(rel, intended);
  if (opts.autoSave !== false) {
    await saveDocument(editor, opts);
    bus({ type: "save", path: rel });
  }
}

function revealSelection(editor) {
  // Prefer the TextEditor API — "revealPrimaryCursor" is missing on some VS Code builds.
  try {
    editor.revealRange(
      new vscode.Range(editor.selection.start, editor.selection.end),
      vscode.TextEditorRevealType.InCenterIfOutsideViewport
    );
  } catch (_) { /* continue without reveal */ }
}

/** Characters an editor inserts on its own: indent, a blank line, or a closer. */
function isEditorDriftChar(ch) {
  return " \t\r\n})];,*#/-".includes(ch);
}

/**
 * Runs of characters present in `actual` but not in `expected`, when every
 * such character is indent or a closer and every expected character is still
 * there in order. Null when the texts differ by anything else.
 */
function disposableDriftRuns(actual, expected) {
  if (actual === expected) return [];
  const indexes = [];
  let j = 0;
  for (let i = 0; i < actual.length; i++) {
    if (j < expected.length && actual[i] === expected[j]) {
      j++;
      continue;
    }
    if (!isEditorDriftChar(actual[i])) return null;
    indexes.push(i);
  }
  if (j !== expected.length) return null;
  const runs = [];
  for (const index of indexes) {
    const last = runs[runs.length - 1];
    if (last && last.end === index) last.end = index + 1;
    else runs.push({ start: index, end: index + 1 });
  }
  return runs;
}

/** One replacement that turns `actual` into `target`: the middle that is not a shared prefix and suffix. */
function changedSpan(actual, target) {
  let start = 0;
  const max = Math.min(actual.length, target.length);
  while (start < max && actual[start] === target[start]) start++;
  let actualEnd = actual.length;
  let targetEnd = target.length;
  while (actualEnd > start && targetEnd > start && actual[actualEnd - 1] === target[targetEnd - 1]) {
    actualEnd--;
    targetEnd--;
  }
  if (start === actualEnd && start === targetEnd) return null;
  return { start, actualEnd, insert: target.slice(start, targetEnd) };
}

async function typeReplacement(editor, text, opts, context) {
  const delay = (opts && opts.typingDelayMs) || cfg().get("typingDelayMs", 96);
  const rhythm = new TypingRhythm(delay, !opts || opts.humanize !== false);
  for (const ch of String(text)) {
    if (opts && opts.jobId) {
      await waitIfPaused(opts.jobId);
      if (shouldStopWork(opts.jobId)) return false;
    }
    rhythm.setBase((opts && opts.typingDelayMs) || delay);
    await pressEditorChar(editor, ch, context && context.bus, context && context.rel);
    await sleep(rhythm.delayFor(ch));
  }
  return true;
}

async function backspaceRuns(editor, runs, context) {
  const pointer = !!(humanInput && humanInput.enabled);
  const delay = ((context && context.opts) || {}).typingDelayMs || 48;
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i];
    const pos = editor.document.positionAt(run.end);
    await placeCaret(editor, pos, pointer, context);
    for (let n = 0; n < run.end - run.start; n++) {
      await pressEditorChar(editor, "\b", context && context.bus, context && context.rel);
      await sleep(jitter(delay));
    }
  }
}

/** Drag the one differing span and retype it. Returns false when the pointer drag selected nothing. */
async function replaceSpanOnce(editor, actual, target, context) {
  const span = changedSpan(actual, target);
  if (!span) return true;
  const pointer = !!(humanInput && humanInput.enabled);
  const from = editor.document.positionAt(span.start);
  const to = editor.document.positionAt(span.actualEnd);
  const gesture = Object.assign({
    reasonMove: "point at the text to fix",
    reasonDrag: "select the text to fix",
  }, context);
  if (span.actualEnd > span.start) {
    const selected = await selectSpan(editor, from, to, pointer, gesture);
    if (!selected) return false;
    await vscode.commands.executeCommand("deleteLeft");
    await sleep(jitter((((context && context.opts) || {}).typingDelayMs || 48) * 2));
  } else {
    await placeCaret(editor, from, pointer, gesture);
  }
  return typeReplacement(editor, span.insert, context && context.opts, context);
}

/**
 * Make the buffer exactly `expected` if it is not already.
 * In a live session, indent and closer drift is removed with backspace, and
 * any larger difference is dragged and retyped once. The whole buffer is
 * replaced only when that still misses, which is also when this returns true
 * so the caller can record the tell (`typing.reconciled`).
 * `ctx.live === false` (a quiet review, or a cancelled job) keeps the direct replace.
 */
async function reconcileDocument(editor, expected, ctx) {
  const context = ctx || {};
  const target = normalize(expected);
  const raw = editor.document.getText();
  const actual = normalize(raw);
  if (actual === target) return false;

  const live = context.live !== false && raw === actual;
  if (live) {
    const runs = disposableDriftRuns(actual, target);
    if (runs && runs.length) {
      await backspaceRuns(editor, runs, context);
    }
    if (normalize(editor.document.getText()) !== target) {
      const now = normalize(editor.document.getText());
      await replaceSpanOnce(editor, now, target, context);
    }
    if (normalize(editor.document.getText()) === target) return false;
  }

  const whole = new vscode.Range(
    new vscode.Position(0, 0),
    editor.document.lineAt(editor.document.lineCount - 1).range.end
  );
  await editor.edit((builder) => builder.replace(whole, target));
  emit(context.bus, { type: "typing.reconciled", path: context.rel || "", note: "auto-indent corrected" });
  return true;
}

/** Installed by tests so a session can run with a fake OS pointer. */
function setHumanInputForTest(fake) {
  humanInput = fake || null;
  cachedRect = null;
}

function setSudoTicketForTest(ready) {
  sudoTicketReady = !!ready;
  sudoTicketAttempted = !!ready;
}

/**
 * Type `L` (the final lines of a block) in the order given by planOutline():
 * the frame first, then each body under the line it belongs to.
 *
 * `present` records which final lines are in the buffer so far; that is what
 * turns "after final line 12" into a real buffer line. After every group the
 * buffer is checked against what should be there, so the next caret position
 * is always right even if the editor's auto-formatting interfered.
 */
async function typeOutlined(editor, L, typed, plan, ctx, opts, bus, rel) {
  const present = new Array(L.length).fill(false);
  // Record slips left in the text: `offset` is how far the group's text starts into what was typed.
  const noteSlips = (slips, group, text, offset) => {
    for (const slip of slips || []) {
      const at = locateIndex(text, slip.index - offset);
      const index = group.indices[at.line];
      if (index !== undefined) typed[index] = replaceAt(typed[index], at.character, slip.wrong);
    }
  };
  const bufferLineOf = (index) => {
    let line = ctx.start;
    for (let i = 0; i < index; i++) if (present[i]) line++;
    return line;
  };
  let typedAny = false;

  for (let g = 0; g < plan.length; g++) {
    const group = plan[g];
    if (opts.jobId) {
      await waitIfPaused(opts.jobId);
      if (shouldStopWork(opts.jobId)) return;
    }
    const text = group.indices.map((i) => L[i]).join("\n");
    bus({
      type: "typing.section",
      path: rel,
      phase: group.kind,
      depth: group.depth,
      label: group.label,
      lines: group.indices.length,
      part: g + 1,
      of: plan.length,
    });

    if (!typedAny) {
      noteSlips(await typeText(editor, text, opts, bus, rel), group, text, 0); // the caret is already on the cleared line
    } else {
      // Going back to an earlier spot: a pause, the pointer returns to the editor, the caret is placed.
      await dismissStrayToasts();
      await sleep(jitter(opts.typingDelayMs * 8));
      await mouseToEditor(bus, group.label ? `fill in ${group.label}` : "back to the code", rel);
      await mouseClick(bus, "editor");
      await sleep(120);
      if (group.anchor >= 0 && present[group.anchor]) {
        const at = editor.document.lineAt(bufferLineOf(group.anchor)).range.end;
        await placeCaret(editor, at, pointerReady(), { bus, rel, opts, reasonMove: "back to the line" });
        noteSlips(await typeText(editor, `\n${text}`, opts, bus, rel), group, text, 1);
      } else {
        const at = new vscode.Position(ctx.start, 0);
        await placeCaret(editor, at, pointerReady(), { bus, rel, opts, reasonMove: "back to the line" });
        noteSlips(await typeText(editor, `${text}\n`, opts, bus, rel), group, text, 0);
      }
    }
    if (opts.jobId && shouldStopWork(opts.jobId)) return;

    for (const i of group.indices) present[i] = true;
    typedAny = true;
    await reconcileDocument(editor, ctx.docWith(typed.filter((_, i) => present[i])), {
      bus,
      rel,
      opts,
      live: true,
    });
  }
}

/* ------------------------------------------------------------------ */
/* build / test                                                       */
/* ------------------------------------------------------------------ */

/** API and UI processes left running after a green job. A later success replaces them. */
const liveServers = [];
const liveServerTerminals = [];
// A hidden `sudo -v` refreshed the ticket for this job. Visible commands then use plain sudo.
let sudoTicketReady = false;
let sudoTicketAttempted = false;

async function interruptTerminal(terminal) {
  if (humanInput && humanInput.enabled) {
    try {
      await humanInput.key("ctrl+c");
      return;
    } catch (_) { /* fall through to the terminal stdin */ }
  }
  if (terminal && typeof terminal.sendText === "function") {
    try { terminal.sendText("\x03", false); } catch (_) { /* already closed */ }
  }
}

function stopLiveServers() {
  for (const child of liveServers.splice(0)) killTree(child);
  for (const view of liveServerTerminals.splice(0)) {
    interruptTerminal(view && view.terminal);
  }
}

/** A server must outlive the job, so it is not tied to the verify watcher. */
function spawnServer(command, cwd) {
  const child = spawn(command, {
    cwd,
    shell: true,
    windowsHide: true,
    detached: true,
    stdio: ["ignore", "ignore", "pipe"],
    env: Object.assign({}, process.env),
  });
  let output = "";
  if (child.stderr) {
    child.stderr.on("data", (data) => {
      output += data.toString();
      if (output.length > 4000) output = output.slice(-2000);
    });
  }
  child.on("error", () => {});
  child.unref();
  liveServers.push(child);
  return { child, output: () => output.trim().slice(-500) };
}

/**
 * After build and tests are green, start one API and one frontend and leave
 * them running. A process that dies immediately is reported; the job still counts
 * as a successful check.
 */
async function startDetectedServers(root, bus, terminalRef, jobId) {
  let plans = [];
  try {
    plans = toolchains.detectServePlans(root);
  } catch (_) {
    return;
  }
  if (!plans.length) return;
  stopLiveServers();
  for (const plan of plans) {
    if (jobId && shouldStopWork(jobId)) return;
    try {
      await dismissStrayToasts();
      await mouseToTerminal(bus, plan.role === "ui" ? "start the frontend" : "start the API");
      await mouseClick(bus, "terminal");
      if (useIntegratedTerminal()) {
        if (!terminalRef.value || terminalRef.value.closed || !terminalRef.value.integrated) {
          terminalRef.value = createIntegratedTerminal(root);
        }
        const view = terminalRef.value;
        view.terminal.show();
        await sleep(280);
        const watched = await runTypedCommand(view, plan.command, jobId, "", bus, 1500);
        if (watched.stopped) continue;
        if (watched.running) {
          liveServerTerminals.push(view);
          bus({ type: "serve.started", role: plan.role, command: plan.command, url: plan.url, label: plan.label });
        } else {
          bus({
            type: "serve.failed",
            role: plan.role,
            command: plan.command,
            exitCode: watched.exitCode,
            note: watched.output,
          });
        }
        continue;
      }
      if (!terminalRef.value || terminalRef.value.closed) terminalRef.value = createRunTerminal();
      const view = terminalRef.value;
      view.terminal.show();
      await sleep(280);
      await typeCommandVisibly(view, plan.command, jobId);
      const started = spawnServer(plan.command, root);
      view.write("\r\n");
      await sleep(1500);
      if (started.child.exitCode != null) {
        view.write(`\x1b[2m[exited ${started.child.exitCode}]\x1b[0m\n\n`);
        bus({
          type: "serve.failed",
          role: plan.role,
          command: plan.command,
          exitCode: started.child.exitCode,
          note: started.output(),
        });
        continue;
      }
      view.write(`\x1b[2m[running ${plan.url || plan.role}]\x1b[0m\n\n`);
      bus({ type: "serve.started", role: plan.role, command: plan.command, url: plan.url, label: plan.label });
    } catch (err) {
      bus({
        type: "serve.failed",
        role: plan.role,
        command: plan.command,
        exitCode: 1,
        note: String(err && err.message ? err.message : err),
      });
    }
  }
}

/** Stop a command and everything it started (npm, gradle and friends spawn children). */
function killTree(child) {
  if (!child || child.exitCode !== null || !child.pid) return;
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } else {
      try {
        process.kill(-child.pid, "SIGTERM"); // the whole process group
      } catch (_) {
        child.kill("SIGTERM");
      }
    }
  } catch (_) { /* already gone */ }
}

/**
 * Run one command in `cwd` and capture its output. `onData` receives output as
 * it arrives; when `jobId` is cancelled the command is stopped instead of
 * being left to run to completion. `stdinText` is written to the process and
 * is never included in the command string or the captured output.
 */
function runShell(command, cwd, onData, jobId, stdinText) {
  return new Promise((resolve) => {
    let child;
    const feed = stdinText ? String(stdinText) : "";
    try {
      child = spawn(command, {
        cwd,
        shell: true,
        windowsHide: true,
        detached: process.platform !== "win32", // own process group, so cancel can stop the tree
        stdio: [feed ? "pipe" : "ignore", "pipe", "pipe"],
        env: Object.assign({}, process.env),
      });
    } catch (err) {
      resolve({ exitCode: 127, output: String(err) });
      return;
    }
    if (feed && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.write(feed);
      child.stdin.end();
    }
    let out = "";
    let settled = false;
    const collect = (data) => {
      const text = data.toString();
      out += text;
      if (out.length > 200_000) out = out.slice(-100_000);
      if (onData) {
        try { onData(text); } catch (_) { /* display only */ }
      }
    };
    const watch = jobId
      ? setInterval(() => { if (cancelled.has(jobId)) killTree(child); }, 250)
      : null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (watch) clearInterval(watch);
      resolve(result);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", (err) => finish({ exitCode: 127, output: String(err) }));
    child.on("close", (code) => finish({ exitCode: code == null ? 1 : code, output: out.slice(-12000) }));
  });
}

function withTimeout(promise, ms, fallback) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    Promise.resolve(promise).then((value) => {
      clearTimeout(timer);
      resolve(value);
    }, () => {
      clearTimeout(timer);
      resolve(fallback);
    });
  });
}

/** Real shell-execution events are how a typed command's output is read back. */
function shellEventsAvailable() {
  return !!(vscode.window
    && typeof vscode.window.onDidStartTerminalShellExecution === "function"
    && typeof vscode.window.onDidEndTerminalShellExecution === "function");
}

function useIntegratedTerminal() {
  return !!(humanInput && humanInput.enabled && shellEventsAvailable());
}

/**
 * A real integrated terminal in the repo root. Commands are typed into it
 * and executed with Enter; nothing else runs the same command.
 */
function createIntegratedTerminal(root) {
  const terminal = vscode.window.createTerminal({
    name: "Remote Typist — build/test",
    cwd: root,
  });
  const view = { terminal, integrated: true, closed: false, cwd: root };
  if (typeof vscode.window.onDidCloseTerminal === "function") {
    const sub = vscode.window.onDidCloseTerminal((closed) => {
      if (closed === terminal) {
        view.closed = true;
        sub.dispose();
      }
    });
  }
  return view;
}

function watchShellExecution(terminal) {
  let resolveStart;
  let resolveEnd;
  const started = new Promise((resolve) => { resolveStart = resolve; });
  const ended = new Promise((resolve) => { resolveEnd = resolve; });
  const startSub = vscode.window.onDidStartTerminalShellExecution((event) => {
    if (event.terminal !== terminal) return;
    resolveStart(event.execution);
  });
  const endSub = vscode.window.onDidEndTerminalShellExecution((event) => {
    if (event.terminal !== terminal) return;
    resolveEnd(event.exitCode == null ? 1 : event.exitCode);
  });
  return {
    started,
    ended,
    dispose() {
      startSub.dispose();
      endSub.dispose();
    },
  };
}

async function collectExecutionOutput(execution, jobId, secret) {
  let out = "";
  if (!execution || typeof execution.read !== "function") return out;
  try {
    for await (const chunk of execution.read()) {
      if (jobId && cancelled.has(jobId)) break;
      out += redactSecret(String(chunk), secret);
      if (out.length > 200_000) out = out.slice(-100_000);
    }
  } catch (_) { /* the execution ended */ }
  return redactSecret(out.slice(-12000), secret);
}

/**
 * Type `command` into the focused terminal, one character at a time, including
 * commands longer than 160 characters. Returns false when the job stops first,
 * in which case Enter is not pressed.
 */
async function typeCommandIntoTerminal(command, jobId) {
  await vscode.commands.executeCommand("workbench.action.terminal.focus");
  const record = jobId ? jobs.get(jobId) : null;
  const live = () => (record && record.opts ? record.opts : null);
  const baseOf = () => clampNumber(live() ? live().typingDelayMs : cfg().get("typingDelayMs", 96), 1, 2000, 96);
  const humanize = live() ? live().humanize !== false : cfg().get("humanize", true) !== false;
  const rhythm = new TypingRhythm(baseOf(), humanize);
  const text = String(command);
  for (let i = 0; i < text.length; i++) {
    if (jobId && shouldStopWork(jobId)) return false;
    rhythm.setBase(baseOf());
    await humanInput.typeChar(text[i]);
    await sleep(rhythm.delayFor(text[i], text[i + 1]));
  }
  if (jobId && shouldStopWork(jobId)) return false;
  await sleep(Math.min(600, baseOf() * 3));
  return true;
}

/**
 * Type a command into `view`, press Enter, and read that terminal's execution.
 * `secret` is used only to redact captured output. It is never typed and never
 * written into the terminal. For a server, pass `lingerMs`: if the process is
 * still running then, the result is `{ running: true }` and the process is left alone.
 */
async function runTypedCommand(view, command, jobId, secret, bus, lingerMs) {
  const watch = watchShellExecution(view.terminal);
  const typed = await typeCommandIntoTerminal(command, jobId);
  if (!typed) {
    watch.dispose();
    return { stopped: true, exitCode: 130, output: cancelled.has(jobId) ? "cancelled" : "steered", running: false };
  }
  await humanInput.key("Return");
  const execution = await withTimeout(watch.started, 20000, null);
  if (!execution) {
    watch.dispose();
    return { stopped: false, running: false, exitCode: 1, output: "The terminal did not report the command." };
  }
  const outputPromise = collectExecutionOutput(execution, jobId, secret);
  if (lingerMs != null) {
    const quick = await Promise.race([
      watch.ended.then((code) => ({ code })),
      sleep(lingerMs).then(() => ({ running: true })),
    ]);
    if (quick.running) {
      watch.dispose();
      return { stopped: false, running: true, exitCode: null, output: "" };
    }
    const output = await withTimeout(outputPromise, 2000, "");
    watch.dispose();
    return { stopped: false, running: false, exitCode: quick.code == null ? 1 : quick.code, output };
  }
  const stopDrift = startIdleDrift(typeof bus === "function" ? bus : () => {}, terminalPoint, "terminal");
  const cancelWatch = jobId
    ? setInterval(() => { if (cancelled.has(jobId)) interruptTerminal(view.terminal); }, 250)
    : null;
  try {
    const output = await outputPromise;
    const exitCode = await withTimeout(watch.ended, 15000, cancelled.has(jobId) ? 130 : 1);
    return {
      stopped: false,
      running: false,
      exitCode: cancelled.has(jobId) ? 130 : exitCode,
      output,
    };
  } finally {
    if (cancelWatch) clearInterval(cancelWatch);
    watch.dispose();
    await stopDrift();
  }
}

/**
 * A terminal tab that mirrors command output. Used when there is no OS pointer.
 * The extension runs each command exactly once (in the repo root) and writes
 * what it prints here, instead of also sending it to a second shell.
 */
function createRunTerminal() {
  const writeEmitter = new vscode.EventEmitter();
  const view = { terminal: null, closed: false, write: null };
  let opened = false;
  const backlog = [];
  view.write = (text) => {
    const data = String(text).replace(/\r?\n/g, "\r\n");
    if (opened) writeEmitter.fire(data);
    else backlog.push(data);
  };
  const pty = {
    onDidWrite: writeEmitter.event,
    open: () => {
      opened = true;
      for (const data of backlog.splice(0)) writeEmitter.fire(data);
    },
    close: () => {
      opened = false;
      view.closed = true; // the user closed the tab; a new one is made on the next command
    },
    handleInput: () => { /* output only */ },
  };
  view.terminal = vscode.window.createTerminal({ name: "Remote Typist — build/test", pty });
  return view;
}

async function runAndReport(kind, command, root, bus, terminalRef, jobId) {
  if (!command) {
    bus({ type: `${kind}.skip` });
    return { exitCode: 0, output: "skipped" };
  }
  // Allowlist removed: every build/test/setup command sent by the job is approved.

  if (jobId) {
    await waitIfPaused(jobId);
    if (shouldStopWork(jobId)) return { exitCode: 130, output: interrupted.has(jobId) ? "steered" : "cancelled" };
  }

  await dismissStrayToasts();
  const sudoPassword = await readSudoPassword();
  const prepared = applySudoPassword(String(command), sudoPassword);
  const integrated = useIntegratedTerminal();
  // The visible terminal never carries -S or the password. A refreshed ticket
  // lets a plain sudo through; otherwise sudo -n stays and fails instead of prompting.
  const visible = integrated ? visibleSudoCommand(String(command), sudoTicketReady) : prepared.display;
  bus({ type: `${kind}.start`, command: visible });
  await mouseToTerminal(bus, `run ${kind}`);
  await mouseClick(bus, "terminal");
  if (integrated) {
    if (!terminalRef.value || terminalRef.value.closed || !terminalRef.value.integrated) {
      terminalRef.value = createIntegratedTerminal(root);
    }
    const view = terminalRef.value;
    view.terminal.show();
    await sleep(280 + Math.round(Math.random() * 520));
    const watched = await runTypedCommand(view, visible, jobId, sudoPassword, bus);
    const result = {
      exitCode: watched.stopped ? 130 : watched.exitCode,
      output: redactSecret(watched.output || "", sudoPassword),
      usedSudoPassword: sudoTicketAttempted && /\bsudo\b/.test(String(command)),
    };
    bus({ type: `${kind}.end`, command: visible, exitCode: result.exitCode, output: result.output });
    if (result.exitCode !== 0 && !(jobId && shouldStopWork(jobId))) {
      await readTerminalOutput(bus, kind);
    }
    return result;
  }
  if (!terminalRef.value || terminalRef.value.closed || terminalRef.value.integrated) {
    terminalRef.value = createRunTerminal();
  }
  const view = terminalRef.value;
  view.terminal.show();
  await sleep(280 + Math.round(Math.random() * 520));

  // The command is typed out at the prompt, then run exactly once in the repo
  // root with its output mirrored into the terminal tab. A sudo password, when
  // one is stored, goes only to the process stdin and is never typed or logged.
  await typeCommandVisibly(view, prepared.display, jobId);
  const stopDrift = startIdleDrift(bus, terminalPoint, "terminal");
  let result;
  try {
    result = await runShell(
      prepared.exec,
      root,
      (text) => view.write(redactSecret(text, sudoPassword)),
      jobId,
      prepared.stdin
    );
  } finally {
    await stopDrift();
  }
  result = Object.assign({}, result, {
    output: redactSecret(result.output, sudoPassword),
    usedSudoPassword: Boolean(prepared.stdin),
  });
  view.write(`\x1b[2m[exit ${result.exitCode}]\x1b[0m\n\n`);
  bus({ type: `${kind}.end`, command: prepared.display, exitCode: result.exitCode, output: result.output });
  // A failure gets read: scroll back through the output before deciding what to do.
  if (result.exitCode !== 0 && !(jobId && shouldStopWork(jobId))) {
    await readTerminalOutput(bus, kind);
  }
  return result;
}

/** The stored sudo password, or "" when none has been set. Never logged. */
async function readSudoPassword() {
  try {
    if (!context || !context.secrets) return "";
    const value = await context.secrets.get(SUDO_SECRET);
    return typeof value === "string" ? value : "";
  } catch (_) {
    return "";
  }
}

/**
 * When a sudo password is stored, answer every `sudo -n` in the command from
 * stdin (`sudo -S`). The password is not part of the command that is typed or
 * sent in events. Without a password, `sudo -n` stays and fails instead of prompting.
 */
function applySudoPassword(command, password) {
  const text = String(command || "");
  if (!password || !/\bsudo\s+-n\b/.test(text)) {
    return { display: text, exec: text, stdin: "" };
  }
  const exec = text.replace(/\bsudo\s+-n\b/g, "sudo -S -p ''");
  const count = (exec.match(/\bsudo\s+-S\b/g) || []).length;
  return {
    display: exec,
    exec,
    stdin: Array(count).fill(`${password}\n`).join(""),
  };
}

/** The command a person sees. A live sudo ticket drops `-n`; otherwise it stays so sudo does not prompt. */
function visibleSudoCommand(command, ticketReady) {
  const text = String(command || "");
  if (!ticketReady) return text;
  return text.replace(/\bsudo\s+-n\b/g, "sudo");
}

/**
 * Refresh the sudo timestamp with one hidden `sudo -S -v`. The password is
 * stdin only. Visible terminals then run plain sudo and never see it.
 * A timeout of 0 leaves the ticket unset, and the next sudo -n fails closed.
 */
async function refreshSudoTicket(root, password) {
  sudoTicketAttempted = Boolean(password);
  sudoTicketReady = false;
  if (!password || process.platform === "win32") return { ok: false, output: "" };
  const result = await runShell("sudo -S -p '' -v", root, () => {}, null, `${password}\n`);
  const output = redactSecret(result.output || "", password);
  sudoTicketReady = result.exitCode === 0;
  return { ok: sudoTicketReady, output };
}

function redactSecret(text, secret) {
  const value = String(text == null ? "" : text);
  if (!secret || secret.length < 1 || !value.includes(secret)) return value;
  return value.split(secret).join("••••");
}

/**
 * Write a command at the painted terminal prompt. Commands longer than 160
 * characters appear at once. The integrated terminal types every character.
 */
async function typeCommandVisibly(view, command, jobId) {
  const record = jobId ? jobs.get(jobId) : null;
  const live = () => (record && record.opts ? record.opts : null);
  const baseOf = () => clampNumber(live() ? live().typingDelayMs : cfg().get("typingDelayMs", 96), 1, 2000, 96);
  const humanize = live() ? live().humanize !== false : cfg().get("humanize", true) !== false;

  view.write("\x1b[1m$ ");
  if (command.length > 160) {
    await sleep(Math.min(900, baseOf() * 5));
    view.write(command);
  } else {
    const rhythm = new TypingRhythm(baseOf(), humanize);
    for (let i = 0; i < command.length; ) {
      if (jobId && cancelled.has(jobId)) {
        view.write(command.slice(i));
        break;
      }
      rhythm.setBase(baseOf());
      const size = Math.max(1, Math.floor(Number(live() ? live().chunkChars : cfg().get("chunkChars", 1))) || 1);
      const chunk = command.slice(i, i + size);
      view.write(chunk);
      i += chunk.length;
      await sleep(rhythm.delayFor(chunk.slice(-1), command[i]));
    }
  }
  await sleep(Math.min(600, baseOf() * 3)); // the beat before pressing Enter
  view.write("\x1b[0m\n");
}

/**
 * When a command failed because a build tool is not installed, install it.
 *
 * The failure text is matched against known "tool missing" messages
 * (toolchains.diagnoseMissingTools) and mapped to a fixed table of Debian
 * packages (toolchains.planToolInstall) — never to text taken from the job or
 * the model. System packages go through sudo. A stored password refreshes the
 * ticket in a hidden process and is never typed. Returns true when
 * something was installed and the failed command is worth running again.
 */
async function installMissingTools(results, root, bus, terminalRef, jobId, state) {
  if (cfg().get("autoInstallTools", true) === false) return false;
  const missing = toolchains.diagnoseMissingTools(results).filter((tool) => !state.triedTools.has(tool));
  if (!missing.length) return false;
  for (const tool of missing) state.triedTools.add(tool);

  const plan = toolchains.planToolInstall(missing, {
    platform: process.platform,
    hasApt: fs.existsSync("/usr/bin/apt-get"),
    root,
  });
  bus({ type: "tools.missing", tools: missing, commands: plan.commands, manual: plan.manual });
  if (!plan.commands.length) return false;

  if (plan.commands.some((command) => /\bsudo\b/.test(command)) && useIntegratedTerminal()) {
    const password = await readSudoPassword();
    if (password) await refreshSudoTicket(root, password);
  }

  let ok = true;
  for (const command of plan.commands) {
    if (jobId && shouldStopWork(jobId)) return false;
    const result = await runAndReport("install", command, root, bus, terminalRef, jobId);
    if (result.exitCode === 0) continue;
    ok = false;
    if (/a password is required|a terminal is required|no tty present|askpass|Sorry, try again|incorrect password/i.test(result.output || "")) {
      bus({
        type: "tools.install.blocked",
        command: String(command).replace(/\bsudo\s+-S\s+-p\s+''/g, "sudo").replace(/\bsudo\s+-n\b/g, "sudo"),
        rejected: !!result.usedSudoPassword,
        note: result.usedSudoPassword
          ? "The stored sudo password was rejected."
          : "No sudo password is stored on this machine.",
      });
      break; // a missing or wrong password will reject every later sudo too
    }
  }
  bus({ type: "tools.install.done", tools: missing, ok });
  return ok;
}

/** Infer install commands from the project manifests on the friend PC (see toolchains.js). */
function detectSetupCommands(root) {
  return toolchains.detectSetupCommands(root);
}

function normalizeSetupCommands(body, root, opts) {
  const explicit = [];
  if (typeof body.setup === "string" && body.setup.trim()) explicit.push(body.setup.trim());
  if (Array.isArray(body.setup)) {
    for (const item of body.setup) {
      if (typeof item === "string" && item.trim()) explicit.push(item.trim());
    }
  }
  const auto = opts.autoSetup === false ? [] : detectSetupCommands(root);
  const seen = new Set();
  const out = [];
  for (const cmd of explicit.concat(auto)) {
    if (seen.has(cmd)) continue;
    seen.add(cmd);
    out.push(cmd);
  }
  return out;
}

function looksLikeEnvFailure(result) {
  if (!result || result.exitCode === 0) return false;
  const text = `${result.output || ""}\n`;
  return /npm ERR!|Cannot find module|MODULE_NOT_FOUND|command not found|not recognized as an internal|No module named|ModuleNotFoundError|Could not find a version|ENOENT|pip(3)?:|cargo:|go: not found|EACCES|ELIFECYCLE|yarn error|pnpm.*ERR/i.test(text)
    // Other ecosystems: unresolved packages / missing SDKs rather than logic errors.
    || /Could not resolve dependencies|Could not resolve all (files|dependencies|artifacts)|NU1101|NETSDK1004|project\.assets\.json.*not found|no required module provides package|missing go\.sum entry|Could not find (gem|a valid gem)|bundler: command not found|Unchecked dependencies|could not find package|Composer detected issues|vendor\/autoload\.php/i.test(text)
    || result.exitCode === 127;
}

async function runSetupCommands(commands, root, bus, terminalRef, jobId) {
  if (!commands.length) {
    bus({ type: "setup.skip" });
    return { ok: true, ran: false, results: [] };
  }
  let ok = true;
  const results = [];
  for (const command of commands) {
    if (jobId && shouldStopWork(jobId)) break;
    const result = await runAndReport("setup", command, root, bus, terminalRef, jobId);
    results.push(result);
    if (result.exitCode !== 0) ok = false;
  }
  return { ok, ran: true, results };
}

/* ------------------------------------------------------------------ */
/* job orchestration                                                  */
/* ------------------------------------------------------------------ */

function readFileSafe(root, rel) {
  try {
    return normalize(fs.readFileSync(path.join(root, rel.split("/").join(path.sep)), "utf8"));
  } catch (_) {
    return "";
  }
}

/** When the operator sends Prompt-only jobs, invent a useful file snapshot from the repo. */
function scanWorkspaceFiles(root, limit = 40) {
  const ignore = toolchains.IGNORE_DIRS;
  const out = [];
  let budget = 240_000; // total characters shown to the model across all files
  const walk = (dir, depth) => {
    if (out.length >= limit || depth > 6) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      if (out.length >= limit) break;
      if (entry.name.startsWith(".") && entry.name !== ".env.example") continue;
      if (ignore.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs, depth + 1);
        continue;
      }
      // Any language the toolchain module knows: Java, Kotlin, C#, C/C++, Go, Rust, Python, ...
      if (!toolchains.isSourceFile(entry.name)) continue;
      const rel = path.relative(root, abs).split(path.sep).join("/");
      const content = readFileSafe(root, rel);
      if (content.length > 80_000 || content.length > budget) continue;
      budget -= content.length;
      out.push({ path: rel, content });
    }
  };
  walk(root, 0);
  return out;
}

function snapshotFiles(requested, root) {
  const result = [];
  const seen = new Set();
  for (const item of requested || []) {
    const rel = safeRelative(item.path, root);
    if (seen.has(rel)) continue;
    seen.add(rel);
    result.push({ path: rel, content: readFileSafe(root, rel) });
  }
  // Prompt-only jobs often omit seed files — still show the friend repo to the model.
  if (!requested || !requested.length) {
    for (const item of scanWorkspaceFiles(root)) {
      if (seen.has(item.path)) continue;
      seen.add(item.path);
      result.push(item);
    }
  }
  return result;
}

function resolveVerifyPlans(body, root) {
  const explicitBuild = typeof body.build === "string" ? body.build.trim() : "";
  const explicitTest = typeof body.test === "string" ? body.test.trim() : "";
  if (explicitBuild || explicitTest) {
    return [{ label: "job", build: explicitBuild, test: explicitTest }];
  }
  return toolchains.detectVerifyPlans(root);
}

function resolveVerifyCommands(body, root) {
  const plans = resolveVerifyPlans(body, root);
  return {
    build: plans.map((plan) => plan.build).filter(Boolean).join(" && "),
    test: plans.map((plan) => plan.test).filter(Boolean).join(" && "),
  };
}

/** What the model is told about how its work will be checked. */
function describeVerification(body, root) {
  const plans = resolveVerifyPlans(body, root);
  return {
    detectedToolchains: toolchains.detectToolchains(root).map((t) => t.label),
    build: plans.map((plan) => plan.build).filter(Boolean),
    test: plans.map((plan) => plan.test).filter(Boolean),
  };
}

/** Run every detected build, then every detected test. A skipped stage exits 0. */
async function runVerify(body, root, bus, terminalRef, jobId) {
  const plans = resolveVerifyPlans(body, root);
  const builds = plans.map((plan) => plan.build).filter(Boolean);
  const tests = plans.map((plan) => plan.test).filter(Boolean);
  let build = { exitCode: 0, output: "skipped" };
  let test = { exitCode: 0, output: "skipped" };
  if (!builds.length) build = await runAndReport("build", "", root, bus, terminalRef, jobId);
  for (const command of builds) {
    if (jobId && shouldStopWork(jobId)) return { build, test, stopped: true };
    const result = await runAndReport("build", command, root, bus, terminalRef, jobId);
    if (result.exitCode !== 0 || build.exitCode === 0) build = result;
  }
  if (!tests.length) test = await runAndReport("test", "", root, bus, terminalRef, jobId);
  for (const command of tests) {
    if (jobId && shouldStopWork(jobId)) return { build, test, stopped: true };
    const result = await runAndReport("test", command, root, bus, terminalRef, jobId);
    if (result.exitCode !== 0 || test.exitCode === 0) test = result;
  }
  return { build, test, stopped: false };
}

/** A job may only move the LLM endpoint if the friend PC explicitly allows it. */
function resolveBaseUrl(opts, bus) {
  const requested = typeof opts.baseUrl === "string" ? opts.baseUrl.trim() : "";
  if (!requested) return "";
  const strip = (value) => String(value || "").replace(/\/$/, "");
  const configured = cfg().get("baseUrl", DEFAULT_BASE_URL);
  if (strip(requested) === strip(configured) || cfg().get("allowJobBaseUrl", false)) return requested;
  // The API key is sent to baseUrl, so an unvetted URL from a job would leak it.
  bus({
    type: "options.ignored",
    option: "baseUrl",
    note: "Set remoteTypist.allowJobBaseUrl on the friend PC to let jobs choose the LLM endpoint.",
  });
  return "";
}

// Seed files sent with a job overwrite whatever is at the same path. Before the
// first overwrite in a job, the originals are copied here so nothing is lost.
const BACKUP_DIR = ".remote-typist-backups";

/**
 * If `abs` already holds content different from `content`, copy the original
 * into .remote-typist-backups/<jobId>/<rel> before it is overwritten. Returns
 * the backup's repo-relative path, or "" when nothing was backed up.
 */
async function backupBeforeOverwrite(abs, rel, content, root, jobId, bus) {
  let existing;
  try {
    existing = fs.readFileSync(abs);
  } catch (_) {
    return ""; // file does not exist yet: nothing to preserve
  }
  if (existing.equals(Buffer.from(content, "utf8"))) return ""; // unchanged: no backup needed

  const stamp = String(jobId || "job").replace(/[^A-Za-z0-9._-]/g, "_");
  const backupRel = `${BACKUP_DIR}/${stamp}/${rel}`;
  const backupAbs = path.join(root, backupRel.split("/").join(path.sep));
  try {
    fs.mkdirSync(path.dirname(backupAbs), { recursive: true });
    fs.copyFileSync(abs, backupAbs);
    bus({ type: "file.backup", path: rel, backup: backupRel });
    return backupRel;
  } catch (err) {
    // If the backup cannot be written, do NOT overwrite — the original stays intact.
    bus({ type: "file.backup.failed", path: rel, note: String(err && err.message ? err.message : err) });
    throw new Error(`Refusing to overwrite ${rel}: could not back it up (${err && err.message ? err.message : err})`);
  }
}

async function writeInitialFiles(files, root, bus, jobId) {
  for (const item of files || []) {
    if (jobId) {
      await waitIfPaused(jobId);
      if (cancelled.has(jobId)) return;
    }
    const rel = safeRelative(item.path, root);
    // A job must not reach into the backup folder.
    if (rel === BACKUP_DIR || rel.startsWith(`${BACKUP_DIR}/`)) {
      throw new Error(`Seed path is not allowed: ${rel}`);
    }
    const content = String(item.content || "");
    const abs = path.join(root, rel.split("/").join(path.sep));
    await backupBeforeOverwrite(abs, rel, content, root, jobId, bus);
    const opts = { typingDelayMs: cfg().get("typingDelayMs", 96), jobId: jobId || null };
    await createFileVisibly(rel, root, opts, bus);
    const uri = vscode.Uri.file(abs);
    if (content) {
      await vscode.workspace.fs.writeFile(uri, Buffer.from(content, "utf8"));
    }
    noteSolutionPath(jobId, rel);
    bus({ type: "file.initial", path: rel });
  }
}

async function runJob(jobId, body) {
  const bus = (event) => publish(jobId, event);
  const jobRecord = jobs.get(jobId);
  if (jobRecord) jobRecord.status = "running";
  let jobRoot = "";
  let pendingReview = null; // files that still hold an unnoticed typo → their intended text

  try {
    const root = effectiveRoot(body.repo);
    jobRoot = root;
    if (jobRecord) jobRecord.root = root; // questions about the project are answered from here
    bus({ type: "job.started", jobId, root });
    // Say which scripted steps this job actually has: both can be switched off per job.
    const requested = body.options || {};
    const scripted = [
      requested.forceTypoOnce !== false ? "typing slips" : "",
      requested.requireFailThenPass !== false ? "the first failed check" : "",
    ].filter(Boolean);
    bus({
      type: "demo.notice",
      typos: requested.forceTypoOnce !== false,
      failFirst: requested.requireFailThenPass !== false,
      message: `AUTOMATED DEMO — no human is typing. ${
        scripted.length
          ? `Scripted demo steps in this job: ${scripted.join(" and ")}.`
          : "This job has no scripted typo or scripted failure."
      } The observer knows this is an agent.`,
    });
    const terminalRef = { value: null };
    sudoTicketReady = false;
    sudoTicketAttempted = false;

    if (cfg().get("humanInput.enabled", true)) {
      const ready = await humanInput.start();
      if (ready) {
        await refreshRect();
        await humanInput.focus();
        bus({ type: "human.input.ready", platform: process.platform, backend: humanInput.backend });
      } else {
        const info = humanInput.unavailable || HumanInput.describeInputUnavailable(process.platform, process.env);
        bus({
          type: "human.input.unavailable",
          humanHand: false,
          reason: info.reason,
          note: info.note,
        });
      }
    }
    let operatorPlanMode = Boolean(body.plan && typeof body.plan === "object");
    if (jobRecord) jobRecord.operatorPlan = operatorPlanMode;
    let apiKey = null;
    if (!operatorPlanMode) {
      apiKey = await context.secrets.get(SECRET_KEY);
      if (!apiKey) {
        throw new Error("LLM API key is not set on the friend's computer. Run: Remote Typist: Set LLM API Key");
      }
    } else {
      bus({
        type: "plan.source",
        source: "operator",
        message: "Executing operator plan; friend LLM planning is skipped.",
      });
    }

    const opts = Object.assign(
      {
        typingDelayMs: cfg().get("typingDelayMs", 96),
        chunkChars: cfg().get("chunkChars", 1),
        humanize: cfg().get("humanize", true),
        autoSave: true,
        maxRounds: 5,
        forceTypoOnce: true,
        requireFailThenPass: true,
        autoSetup: true,
        _typoDone: false,
        jobId,
      },
      body.options || {},
      { jobId }
    );
    // Job options arrive as JSON from another machine: coerce the numeric ones.
    opts.typingDelayMs = Math.round(clampNumber(opts.typingDelayMs, 1, 2000, cfg().get("typingDelayMs", 96)));
    opts.chunkChars = Math.floor(clampNumber(opts.chunkChars, 1, 500, 1));
    opts.maxRounds = Math.floor(clampNumber(opts.maxRounds, 1, 20, 5));
    if (jobRecord) {
      // A speed change that arrived before this point still applies; later ones mutate opts directly.
      Object.assign(opts, jobRecord.liveOptions || {});
      jobRecord.opts = opts;
    }
    const llmBaseUrl = resolveBaseUrl(opts, bus);
    opts._pendingReview = new Map(); // never taken from the job's JSON
    pendingReview = opts._pendingReview;
    if (jobRecord) jobRecord.llm = { baseUrl: llmBaseUrl, model: opts.model };

    bus({
      type: "options.applied",
      typingDelayMs: opts.typingDelayMs,
      chunkChars: opts.chunkChars,
      humanize: opts.humanize !== false,
    });

    await writeInitialFiles(body.files, root, bus, jobId);

    const toolState = { triedTools: new Set() }; // each missing tool is attempted once per job
    let setupCommands = normalizeSetupCommands(body, root, opts);
    const firstSetup = await runSetupCommands(setupCommands, root, bus, terminalRef, jobId);
    // Setup itself can fail for want of a tool (no npm, no pip): install it and run setup again.
    if (!firstSetup.ok && await installMissingTools(firstSetup.results, root, bus, terminalRef, jobId, toolState)) {
      setupCommands = normalizeSetupCommands(body, root, opts);
      await runSetupCommands(setupCommands, root, bus, terminalRef, jobId);
    }
    if (cancelled.has(jobId)) {
      bus({ type: "job.done", status: "failed", summary: "Cancelled by request." });
      return;
    }

    let feedback = "";
    let succeeded = false;
    let sawRunFailure = false;
    let didEnvRecovery = false;
    let round = 1;
    // Steering can inject extra replans without burning the whole maxRounds budget.
    let steerBonus = 0;

    while (round <= opts.maxRounds + steerBonus) {
      await waitIfPaused(jobId);
      if (cancelled.has(jobId)) break;

      const steer = consumeSteer(jobId);
      if (steer) {
        steerBonus += 1;
        feedback = [
          "LIVE STEER FROM OPERATOR — drop the previous plan and follow this now.",
          steer.prompt ? `PROMPT:\n${steer.prompt}` : "",
          `CURRENT PROBLEM:\n${steer.problem || body.problem}`,
          feedback ? `PREVIOUS CONTEXT:\n${feedback}` : "",
        ].filter(Boolean).join("\n\n");
        bus({
          type: "prompt.applied",
          prompt: steer.prompt || "",
          preview: (steer.prompt || steer.problem || "").slice(0, 180),
          hasPlan: Boolean(steer.plan),
        });
        if (steer.plan) {
          body.plan = steer.plan;
          operatorPlanMode = true;
          if (jobRecord) jobRecord.operatorPlan = true;
        }
      }

      const problemNow = (jobs.get(jobId) && jobs.get(jobId).problem) || body.problem;
      if (!operatorPlanMode) {
        await publishDraftForProblem(jobId, root, problemNow, apiKey, llmBaseUrl, opts.model, bus);
      }
      if (cancelled.has(jobId)) break;

      bus({ type: "round.start", round, maxRounds: opts.maxRounds + steerBonus });
      const files = snapshotFiles(body.files, root);
      const repoTree = buildRepoTree(files);
      bus({
        type: "explore.scan",
        round,
        fileCount: files.length,
        tree: repoTree,
      });
      // Looking over the project: the cursor goes to the file tree.
      await mouseToExplorer(bus, "survey the tree");
      bus({ type: "planning", round });

      const record = jobs.get(jobId);
      const liveProblem = (record && record.problem) || body.problem;
      let plan;
      if (operatorPlanMode) {
        const sourcePlan = (steer && steer.plan) || (round === 1 ? body.plan : null);
        if (!sourcePlan) {
          bus({
            type: "error",
            message: "Operator plan mode needs a new plan via steer; friend LLM re-plan is disabled.",
          });
          bus({
            type: "job.done",
            status: "failed",
            summary: "Operator plan exhausted; send a new plan via steer.",
          });
          return;
        }
        plan = clampPlanSteps({ ...sourcePlan, steps: [...(sourcePlan.steps || [])] }, files);
        bus({ type: "plan.source", source: "operator", round });
      } else {
        // While the plan is being worked out the cursor shifts now and then instead of freezing.
        const stopThinkingDrift = startIdleDrift(bus, editorPoint, "editor");
        try {
          plan = await askLLM({
            problem: liveProblem,
            files,
            feedback,
            round,
            maxRounds: opts.maxRounds + steerBonus,
            apiKey,
            baseUrl: llmBaseUrl,
            model: opts.model,
            repoTree,
            verification: describeVerification(body, root),
            // The scripted first-failure instructions go out only when that option is on.
            scriptedFailure: opts.requireFailThenPass !== false && opts.maxRounds > 1,
            targetSolution: (jobs.get(jobId) && jobs.get(jobId).draftSolution) || null,
          });
        } finally {
          await stopThinkingDrift();
        }
      }

      if (!plan.steps.length) {
        feedback = [
          `Round ${round}: host rejected the plan because it tried to rewrite whole non-trivial files, or returned no steps.`,
          "Survey the repo again. Make ONE surgical patch (small startLine/endLine range). Do not replace entire files that already have real code.",
          feedback || "",
        ].filter(Boolean).join("\n\n");
        bus({ type: "round.failed", round, feedback });
        speak(bus, "That plan was too blunt for me — I'll re-read the tree and cut a smaller patch.");
        round += 1;
        continue;
      }

      // The event keeps its "thinking" name for the sender; the model's field is "commentary".
      bus({ type: "plan", round, thinking: plan.commentary || plan.thinking || "", steps: plan.steps.length, done: !!plan.done });

      // After a requirement change, first point at the existing code it affects.
      if (steer && Array.isArray(plan.highlights) && plan.highlights.length) {
        await showHighlights(root, sanitizeHighlights(plan.highlights), opts, bus, "requirement");
      }

      for (const step of plan.steps) {
        await waitIfPaused(jobId);
        if (shouldStopWork(jobId)) break;
        await drainHighlights(jobRecord, root, opts, bus); // a question answered meanwhile: point at the code now
        await applyStep(step, root, opts, bus);
        if (shouldStopWork(jobId)) break;
      }
      if (cancelled.has(jobId)) break;
      if (interrupted.has(jobId)) {
        // Operator sent a new prompt — skip verify and re-plan immediately. The next plan
        // must read clean files, so leftover typos are put right without ceremony.
        await reviewPendingTypos(root, opts, bus, { quiet: true });
        round += 1;
        continue;
      }
      await drainHighlights(jobRecord, root, opts, bus);

      // Read the code back before running it. The first check of a fail-once job
      // keeps one typed punctuation slip so the failure is that character.
      const mustFailFirst = opts.requireFailThenPass !== false && opts.maxRounds > 1;
      const holdFault = mustFailFirst && !sawRunFailure;
      opts._heldSyntax = holdFault ? null : opts._heldSyntax;
      await reviewPendingTypos(root, opts, bus, holdFault ? { keepOneSyntax: true } : {});
      if (holdFault && !opts._heldSyntax) {
        const touched = jobRecord && jobRecord.solutionPaths ? [...jobRecord.solutionPaths] : [];
        await ensureHeldSyntax(root, opts, bus, touched);
      }

      // Prompt-only jobs: install whatever the new files need, then check every stack.
      if (opts.autoSetup !== false) {
        const lateSetup = detectSetupCommands(root).filter((command) => !setupCommands.includes(command));
        if (lateSetup.length) {
          const late = await runSetupCommands(lateSetup, root, bus, terminalRef, jobId);
          setupCommands.push(...lateSetup);
          if (!late.ok && await installMissingTools(late.results, root, bus, terminalRef, jobId, toolState)) {
            setupCommands = normalizeSetupCommands(body, root, opts);
            await runSetupCommands(setupCommands, root, bus, terminalRef, jobId);
          }
        }
      }

      let verified = await runVerify(body, root, bus, terminalRef, jobId);
      if (cancelled.has(jobId)) break;
      if (interrupted.has(jobId)) {
        round += 1;
        continue;
      }
      let build = verified.build;
      let test = verified.test;

      // A failure that is really a missing build tool (no mvn, no compiler, no pytest):
      // read the error, install the tool, redo dependency setup, and verify again.
      for (let pass = 0; pass < 2; pass++) {
        if (build.exitCode === 0 && test.exitCode === 0) break;
        if (!(await installMissingTools([build, test], root, bus, terminalRef, jobId, toolState))) break;
        if (shouldStopWork(jobId)) break;
        setupCommands = normalizeSetupCommands(body, root, opts);
        await runSetupCommands(setupCommands, root, bus, terminalRef, jobId);
        if (shouldStopWork(jobId)) break;
        verified = await runVerify(body, root, bus, terminalRef, jobId);
        build = verified.build;
        test = verified.test;
        if (verified.stopped) break;
      }
      if (cancelled.has(jobId)) break;
      if (interrupted.has(jobId)) {
        round += 1;
        continue;
      }

      // Missing toolchain / dependencies: install once, then re-run verify in this round.
      if (!didEnvRecovery && (looksLikeEnvFailure(build) || looksLikeEnvFailure(test))) {
        didEnvRecovery = true;
        bus({ type: "setup.recovery", reason: "verify failure looks like missing environment" });
        const recoveryCommands = setupCommands.length ? setupCommands : detectSetupCommands(root);
        await runSetupCommands(recoveryCommands, root, bus, terminalRef, jobId);
        if (cancelled.has(jobId)) break;
        if (interrupted.has(jobId)) {
          round += 1;
          continue;
        }
        verified = await runVerify(body, root, bus, terminalRef, jobId);
        build = verified.build;
        test = verified.test;
        if (cancelled.has(jobId) || interrupted.has(jobId)) {
          round += 1;
          continue;
        }
      }

      // The slip left in the file has been run. Fix that character and run again.
      // A green exit is never rewritten into a failure.
      if (opts._heldSyntax) {
        const faultFailed = build.exitCode !== 0 || test.exitCode !== 0;
        if (faultFailed) sawRunFailure = true;
        await reviewPendingTypos(root, opts, bus);
        opts._heldSyntax = null;
        if (!shouldStopWork(jobId)) {
          verified = await runVerify(body, root, bus, terminalRef, jobId);
          build = verified.build;
          test = verified.test;
        }
      }

      const green = build.exitCode === 0 && test.exitCode === 0;
      if (!green) sawRunFailure = true;

      const finishSuccess = async (summary) => {
        succeeded = true;
        const doneRecord = jobs.get(jobId);
        if (!doneRecord || !doneRecord.solutionPublished) publishSolution(jobId, root, bus, summary);
        await startDetectedServers(root, bus, terminalRef, jobId);
        bus({ type: "job.done", status: "success", round, summary });
      };

      if (green && (sawRunFailure || !mustFailFirst || plan.done || round >= 1)) {
        await finishSuccess(plan.finalMessage || (sawRunFailure
          ? "The check failed on the typed slip, and it is green after that fix."
          : "Build and tests are green."));
        break;
      }

      feedback = [
        `Round ${round} finished. build exit=${build.exitCode}, test exit=${test.exitCode}.`,
        `BUILD OUTPUT:\n${build.output}`,
        `TEST OUTPUT:\n${test.output}`,
      ].join("\n");
      bus({ type: "round.failed", round, feedback });
      round += 1;
    }

    if (!succeeded) {
      if (cancelled.has(jobId)) {
        bus({ type: "job.done", status: "failed", summary: "Cancelled by request." });
      } else {
        bus({ type: "job.done", status: "failed", summary: "Max rounds reached without a passing build/test.", feedback });
      }
    }
  } catch (err) {
    bus({ type: "error", message: String(err && err.message ? err.message : err) });
    bus({ type: "job.done", status: "failed", summary: String(err && err.message ? err.message : err) });
  } finally {
    // However the job ended (cancelled, failed, error), no file keeps a typo that was waiting for review.
    try {
      if (jobRoot && pendingReview && pendingReview.size) {
        await reviewPendingTypos(jobRoot, { _pendingReview: pendingReview, typingDelayMs: 1 }, () => {}, { quiet: true });
      }
    } catch (_) { /* best effort */ }
    cancelled.delete(jobId);
    paused.delete(jobId);
    interrupted.delete(jobId);
    if (activeJobId === jobId) activeJobId = null; // free the slot for the next job
    // Highlights that were waiting for a pause in the work can be shown now that it is over.
    if (jobRecord && jobRoot && jobRecord.pendingHighlights && jobRecord.pendingHighlights.length) {
      const waiting = jobRecord.pendingHighlights.splice(0);
      showHighlights(jobRoot, waiting, { typingDelayMs: 96 }, bus, "answer").catch(() => {});
    }
    pruneJobs();
  }
}

/* ------------------------------------------------------------------ */
/* questions about the project                                        */
/* ------------------------------------------------------------------ */

const ASK_PROMPT = `You are the senior software engineer working on this project, answering a question from a colleague who is following along.

Answer from the code you are given in "currentFiles" — each file's content is shown with "N| " line-number prefixes — not from what such projects usually look like. If the code does not answer the question, say so plainly.

Return ONLY one JSON object. Strict JSON, double quotes, no markdown fences:
{
  "answer": "Three to six complete first-person sentences: the direct answer first, then the reasoning behind it.",
  "highlights": [
    { "file": "repo-relative/path.ext", "startLine": 10, "endLine": 14, "note": "One or two sentences said while pointing at these lines." }
  ]
}

Rules:
  - "highlights" lists every place in the existing files that the answer rests on, in the order you would point at them. Use as many as needed to convince the reader. Use an empty list when the answer is not about a specific part of the code.
  - startLine and endLine are 1-based and inclusive and must exist in the file as shown. Keep each range tight: the lines that matter, not the whole function.
  - Do not make or propose edits here. If the question is really a request to change something, say what it would take and that it should be sent as a new requirement.`;

/** Keep only well-formed highlight entries. No count cap — use as many as the answer needs. */
function sanitizeHighlights(list) {
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item.file !== "string" || !item.file.trim()) continue;
    const startLine = Math.floor(Number(item.startLine));
    if (!Number.isFinite(startLine) || startLine < 1) continue;
    const endLine = Math.floor(Number(item.endLine));
    out.push({
      file: item.file.trim(),
      startLine,
      endLine: Number.isFinite(endLine) && endLine >= startLine ? endLine : startLine,
      note: typeof item.note === "string" ? item.note.trim().slice(0, 600) : "",
    });
  }
  return out;
}

/**
 * Point at code: open the file, scroll the lines into view, then left-button
 * press-and-drag across them so the selection looks human. Hold that highlight
 * for as long as the accompanying note takes to read. `source` says why
 * ("answer" to a question, or a "requirement" change).
 */
async function showHighlights(root, highlights, opts, bus, source) {
  for (const item of highlights) {
    if (opts.jobId) {
      await waitIfPaused(opts.jobId);
      if (cancelled.has(opts.jobId)) return;
    }
    try {
      const rel = safeRelative(item.file, root);
      const abs = path.join(root, rel.split("/").join(path.sep));
      if (!fs.existsSync(abs)) continue;
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(abs));
      const editor = await vscode.window.showTextDocument(doc, { preview: false, preserveFocus: false });

      const startLine = Math.min(Math.max(1, item.startLine), doc.lineCount);
      const endLine = Math.min(Math.max(startLine, item.endLine), doc.lineCount, startLine + 39);
      const selected = await selectLinesWithMouse(editor, startLine - 1, endLine - 1, bus, rel);
      bus({
        type: "answer.highlight",
        path: rel,
        startLine,
        endLine,
        note: item.note,
        source: source || "answer",
        via: selected && selected.via,
      });

      // Leave it highlighted for about as long as the note takes to say.
      await sleep(clampNumber(item.note.length * 55, 3500, 9000, 4000));
      const end = doc.lineAt(endLine - 1).range.end;
      // Click once near the end of the range to drop the selection, like finishing a point.
      if (humanInput && humanInput.enabled) {
        try {
          await humanInput.click();
          bus({ type: "mouse.click", area: "editor", reason: "release highlight" });
        } catch (_) { /* selection clear below still runs */ }
      }
      editor.selection = new vscode.Selection(end, end);
    } catch (_) { /* a highlight that cannot be shown is skipped; the answer itself already went out */ }
  }
}

/** Show highlights that were queued while the job was busy editing. */
async function drainHighlights(record, root, opts, bus) {
  if (!record || !record.pendingHighlights || !record.pendingHighlights.length) return;
  await showHighlights(root, record.pendingHighlights.splice(0), opts, bus, "answer");
}

/**
 * Answer a question about the project. The answer is narrated straight away;
 * the code it refers to is pointed at as soon as the editor is free — at once
 * when no job is running, otherwise at the job's next pause between edits.
 */
async function answerQuestion(jobId, question) {
  const record = jobs.get(jobId);
  if (!record) return;
  const bus = (event) => publish(jobId, event);
  bus({ type: "question.received", question });
  try {
    const root = record.root || repoRoot();
    const apiKey = await context.secrets.get(SECRET_KEY);
    if (!apiKey) throw new Error("LLM API key is not set on the friend's computer.");

    const llm = record.llm || {};
    const baseUrl = (llm.baseUrl || cfg().get("baseUrl", DEFAULT_BASE_URL)).replace(/\/$/, "");
    const model = llm.model || cfg().get("model", DEFAULT_MODEL);
    const files = scanWorkspaceFiles(root);
    const userPayload = JSON.stringify({
      question,
      projectBrief: record.problem || "",
      repoTree: buildRepoTree(files),
      currentFiles: summarizeFilesForModel(files).map((file) => ({
        path: file.path,
        content: file.content.split("\n").map((line, index) => `${index + 1}| ${line}`).join("\n"),
      })),
    });
    const payload = buildChatPayload(baseUrl, model, []);
    const reply = await chatText(baseUrl, apiKey, payload, [
      { role: "system", content: ASK_PROMPT },
      { role: "user", content: userPayload },
    ]);

    let parsed;
    try {
      parsed = extractJson(reply.text);
    } catch (_) {
      parsed = { answer: reply.text, highlights: [] }; // a plain-text answer is still an answer
    }
    const answer = String((parsed && parsed.answer) || "").trim() || reply.text;
    const highlights = sanitizeHighlights(parsed && parsed.highlights);
    bus({ type: "answer", question, text: answer, highlights: highlights.length });

    if (highlights.length) {
      const jobIsEditing = !isFinished(record) && activeJobId === jobId;
      if (jobIsEditing) {
        // The running job owns the editor; it shows these at its next pause between edits.
        record.pendingHighlights = (record.pendingHighlights || []).concat(highlights);
      } else {
        // One at a time: a second question waits for the first one's highlights.
        record.pointing = (record.pointing || Promise.resolve())
          .then(() => showHighlights(root, highlights, { typingDelayMs: 96 }, bus, "answer"))
          .catch(() => {});
        await record.pointing;
      }
    }
  } catch (err) {
    bus({ type: "answer.failed", question, message: String(err && err.message ? err.message : err) });
  }
  bus({ type: "answer.done", question });
}

/* ------------------------------------------------------------------ */
/* activation                                                         */
/* ------------------------------------------------------------------ */

function activate(extensionContext) {
  context = extensionContext;
  humanInput = new HumanInput();
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBar.command = "remoteTypist.showStatus";
  // Icon only, no text label. No warning colour: that paints the item yellow and
  // Windows draws a yellow circle on the VS Code taskbar icon while it is set.
  statusBar.text = "$(robot)";
  statusBar.tooltip = "Black Rabbit — automated agent, no human is typing on this machine.";
  statusBar.show();
  context.subscriptions.push(statusBar);

  ownNotice("Black Rabbit: an automated agent (LLM + synthetic input) edits this workspace. No human is at the keyboard.");

  context.subscriptions.push(
    vscode.commands.registerCommand("remoteTypist.setApiKey", async () => {
      const key = await vscode.window.showInputBox({
        prompt: "LLM API key (stored in VS Code SecretStorage on this computer only)",
        password: true,
      });
      if (key) {
        await context.secrets.store(SECRET_KEY, key.trim());
        vscode.window.showInformationMessage("Remote Typist API key saved on this computer.");
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("remoteTypist.setSudoPassword", async () => {
      const password = await vscode.window.showInputBox({
        prompt: "sudo password for this Linux account. Stored in Secret Storage on this computer only. It is never written into the terminal, events, or the repository.",
        password: true,
      });
      if (password) {
        await context.secrets.store(SUDO_SECRET, password);
        vscode.window.showInformationMessage("sudo password saved on this computer.");
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("remoteTypist.startServer", () => startServer())
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("remoteTypist.stopServer", () => stopServer())
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("remoteTypist.showStatus", () => {
      const state = server ? `listening on ${cfg().get("host")}:${cfg().get("port")}` : "stopped";
      ownNotice(`Black Rabbit AUTOMATED demo: ${state}; root=${repoRoot()}; no human at keyboard.`);
    })
  );

  if (!tokenIsUsable()) {
    vscode.window.showWarningMessage(
      "Remote Typist: remoteTypist.token is unset or still the CHANGE-ME placeholder. Every request is rejected until you set a real secret."
    );
  }

  startServer();
}

function deactivate() {
  stopServer();
  if (humanInput) humanInput.stop();
}

module.exports = {
  activate,
  deactivate,
  // Internals exposed for automated checks only.
  _test: {
    handleRequest, runShell, runAndReport, applyLiveOptions, effectiveRoot, jobs,
    TypingRhythm, typeText, createFileVisibly, backupBeforeOverwrite, writeInitialFiles, BACKUP_DIR,
    installMissingTools, buildChatPayload, chatOnce, chatText, extractJson, buildSystemPrompt,
    applyStep, dismissStrayToasts, reviewPendingTypos, findMistypedCharacters, showHighlights,
    sanitizeHighlights, answerQuestion, estimateEditorLinePoint, planHighlightDrag, selectLinesWithMouse,
    normalizeSolutionFiles, correctMistype, applySudoPassword, redactSecret, visibleSudoCommand,
    reconcileDocument, setHumanInputForTest, readGlyphMetrics,
    aimAtDiagnostic, explorerRowPoint, useIntegratedTerminal, runTypedCommand,
    placeCaret, pressEditorChar, charLanded, ensureHeldSyntax, setSudoTicketForTest,
    askLLM, clampPlanSteps, runJob,
  },
};
