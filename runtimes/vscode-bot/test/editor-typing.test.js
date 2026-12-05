/*
 * Drives applyStep()/typeText() against a simulated editor that behaves like
 * VS Code where it matters for typing: Enter auto-indents, "{" "(" "[" insert
 * their closing partner, Enter between a pair opens three lines, and typing a
 * closer over an auto-inserted one steps over it.
 *
 * It is a model, not VS Code. What it proves is the logic: that text ends up
 * exactly as intended whichever order it is typed in, and that the typing code
 * copes with an editor that adds characters on its own.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

// Typing waits a few milliseconds per key; run those waits on the next tick so tests stay quick.
global.setTimeout = (fn, _ms, ...args) => {
  setImmediate(fn, ...args);
  return 0;
};

/* ---------------- simulated editor ---------------- */

class Position {
  constructor(line, character) {
    this.line = line;
    this.character = character;
  }
}
class Range {
  constructor(start, end) {
    this.start = start;
    this.end = end;
  }
}
class Selection {
  constructor(anchor, active) {
    this.anchor = anchor;
    this.active = active;
    const forward = anchor.line < active.line || (anchor.line === active.line && anchor.character <= active.character);
    this.start = forward ? anchor : active;
    this.end = forward ? active : anchor;
  }
  get isEmpty() {
    return this.start.line === this.end.line && this.start.character === this.end.character;
  }
}

const CLOSER = { "{": "}", "(": ")", "[": "]" };
const INDENT_UNIT = "    "; // the editor indents with 4 spaces; the test code uses 2, so the two disagree

class FakeDocument {
  constructor(fsPath, text) {
    this.fsPath = fsPath;
    this.text = text;
    this.version = 1;
  }
  get lines() {
    return this.text.split("\n");
  }
  get lineCount() {
    return this.lines.length;
  }
  lineAt(n) {
    const text = this.lines[n];
    if (text === undefined) throw new Error(`no line ${n}`);
    return { text, range: new Range(new Position(n, 0), new Position(n, text.length)) };
  }
  getText() {
    return this.text;
  }
  offsetAt(pos) {
    const lines = this.lines;
    let offset = 0;
    for (let i = 0; i < pos.line; i++) offset += lines[i].length + 1;
    return offset + Math.min(pos.character, lines[pos.line].length);
  }
  positionAt(offset) {
    const before = this.text.slice(0, offset).split("\n");
    return new Position(before.length - 1, before[before.length - 1].length);
  }
  async save() {
    fs.writeFileSync(this.fsPath, this.text);
    return true;
  }
}

class FakeEditor {
  constructor(document, behaviour) {
    this.document = document;
    this.behaviour = behaviour; // { autoIndent, autoClose }
    this._selection = new Selection(new Position(0, 0), new Position(0, 0));
    this.selectionWrites = 0;
    this.visibleRanges = [];
    this.options = {};
    this.pendingAuto = []; // closers the editor inserted itself and will let you type over
    this.wholeBufferEdits = 0;
    this.apiEdits = 0;
    this.keystrokes = [];
  }
  get selection() {
    return this._selection;
  }
  set selection(value) {
    this.selectionWrites += 1;
    if (this._afterDragWrites != null && !this._deleteSeen && this.selectionWrites > this._afterDragWrites) {
      this._snappedAfterDrag = true;
    }
    this._selection = value;
  }
  revealRange() {}
  setCursor(offset) {
    const pos = this.document.positionAt(offset);
    this.selection = new Selection(pos, pos);
  }
  splice(from, to, insert, cursor) {
    this.document.text = this.document.text.slice(0, from) + insert + this.document.text.slice(to);
    this.document.version++;
    this.setCursor(cursor === undefined ? from + insert.length : cursor);
  }
  async edit(callback) {
    this.apiEdits += 1;
    const ops = [];
    callback({
      replace: (range, text) => ops.push({ range, text }),
      delete: (range) => ops.push({ range, text: "" }),
      insert: (pos, text) => ops.push({ range: new Range(pos, pos), text }),
    });
    ops.sort((a, b) => this.document.offsetAt(b.range.start) - this.document.offsetAt(a.range.start));
    for (const op of ops) {
      const from = this.document.offsetAt(op.range.start);
      const to = this.document.offsetAt(op.range.end);
      if (from === 0 && to === this.document.text.length && this.document.text.length > 0) this.wholeBufferEdits++;
      this.splice(from, to, op.text);
    }
    return true;
  }
  type(text) {
    this.keystrokes.push(text);
    const doc = this.document;
    const from = doc.offsetAt(this.selection.start);
    const to = doc.offsetAt(this.selection.end);
    if (from !== to) {
      this.splice(from, to, "");
    }
    const at = doc.offsetAt(this.selection.active);
    const full = doc.text;
    const lineStart = full.lastIndexOf("\n", at - 1) + 1;
    const beforeCursor = full.slice(lineStart, at);
    const next = full[at];

    if (text === "\n") {
      if (!this.behaviour.autoIndent) return this.splice(at, at, "\n");
      const indent = (beforeCursor.match(/^[ \t]*/) || [""])[0];
      const opens = /[{([:]\s*$/.test(beforeCursor);
      const prev = full[at - 1];
      if (opens && CLOSER[prev] && next === CLOSER[prev]) {
        // Enter between an auto-closed pair: body line plus the closer on its own line.
        const insert = `\n${indent}${INDENT_UNIT}\n${indent}`;
        return this.splice(at, at, insert, at + 1 + indent.length + INDENT_UNIT.length);
      }
      return this.splice(at, at, `\n${indent}${opens ? INDENT_UNIT : ""}`);
    }
    if (this.behaviour.autoClose && CLOSER[text] && (next === undefined || /[\s)}\]]/.test(next))) {
      this.pendingAuto.push(CLOSER[text]);
      return this.splice(at, at, text + CLOSER[text], at + 1);
    }
    if (this.behaviour.autoClose && next === text && this.pendingAuto.includes(text)) {
      this.pendingAuto.splice(this.pendingAuto.lastIndexOf(text), 1);
      return this.setCursor(at + 1); // type over the closer the editor already put there
    }
    if (this.behaviour.autoIndent && text === "}" && beforeCursor && !beforeCursor.trim()) {
      // A closing brace on a blank line snaps back one indent level.
      const keep = beforeCursor.slice(0, Math.max(0, beforeCursor.length - INDENT_UNIT.length));
      return this.splice(lineStart, at, `${keep}}`);
    }
    return this.splice(at, at, text);
  }
  deleteLeft() {
    const doc = this.document;
    const from = doc.offsetAt(this.selection.start);
    const to = doc.offsetAt(this.selection.end);
    if (from !== to) return this.splice(from, to, "");
    if (from > 0) this.splice(from - 1, from, "");
  }
  deleteRight() {
    const doc = this.document;
    const from = doc.offsetAt(this.selection.start);
    const to = doc.offsetAt(this.selection.end);
    if (from !== to) return this.splice(from, to, "");
    if (from >= doc.text.length) return;
    const removed = doc.text[from];
    this.splice(from, from + 1, "");
    // Keeping an auto-inserted closer (pulled up onto this line) uses it up,
    // the same as typing over it would.
    if (removed === "\n") {
      const trimmed = this.document.lineAt(this.selection.active.line).text.trim();
      if (trimmed.length === 1 && this.pendingAuto.includes(trimmed)) {
        this.pendingAuto.splice(this.pendingAuto.lastIndexOf(trimmed), 1);
      }
    }
  }
  moveCaret(delta) {
    const at = this.document.offsetAt(this.selection.active);
    const next = Math.max(0, Math.min(this.document.text.length, at + delta));
    this.setCursor(next);
  }
}

let activeEditor = null;
let editorBehaviour = { autoIndent: true, autoClose: true };
const commandsSeen = [];

const vscodeStub = {
  Position,
  Range,
  Selection,
  TextEditorRevealType: { Default: 0, InCenter: 1, InCenterIfOutsideViewport: 2, AtTop: 3 },
  Uri: { file: (fsPath) => ({ fsPath }) },
  workspace: {
    getConfiguration: () => ({ get: (_key, fallback) => fallback }),
    workspaceFolders: [],
    fs: {
      stat: async (uri) => fs.statSync(uri.fsPath),
      writeFile: async (uri, buffer) => {
        fs.mkdirSync(path.dirname(uri.fsPath), { recursive: true });
        fs.writeFileSync(uri.fsPath, buffer);
      },
    },
    openTextDocument: async (uri) => new FakeDocument(uri.fsPath, fs.readFileSync(uri.fsPath, "utf8")),
  },
  window: {
    showTextDocument: async (document) => {
      activeEditor = new FakeEditor(document, editorBehaviour);
      return activeEditor;
    },
  },
  commands: {
    executeCommand: async (command, args) => {
      commandsSeen.push(command);
      if (command === "type") activeEditor.type(args.text);
      else if (command === "deleteLeft") {
        activeEditor._deleteSeen = true;
        activeEditor.deleteLeft();
      } else if (command === "deleteRight") activeEditor.deleteRight();
      else if (command === "cursorRight") activeEditor.moveCaret(1);
      else if (command === "cursorLeft") activeEditor.moveCaret(-1);
    },
  },
};

const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === "vscode") return vscodeStub;
  return originalLoad.call(this, request, ...rest);
};
const {
  applyStep, typeText, dismissStrayToasts, reviewPendingTypos, findMistypedCharacters,
  showHighlights, sanitizeHighlights, estimateEditorLinePoint, planHighlightDrag,
  normalizeSolutionFiles, reconcileDocument, setHumanInputForTest, readGlyphMetrics,
  aimAtDiagnostic, explorerRowPoint, placeCaret, ensureHeldSyntax,
} = require("../extension.js")._test;
test.after(() => {
  setHumanInputForTest(null);
  Module._load = originalLoad;
});

/* ---------------- samples ---------------- */

const JS_MODULE = [
  "const SEPARATOR = \"-\";",
  "",
  "/**",
  " * Turn a title into a URL slug.",
  " * Non-strings give an empty slug rather than an error.",
  " */",
  "function slugify(text) {",
  "  if (typeof text !== \"string\") return \"\";",
  "  const lowered = text.trim().toLowerCase();",
  "  // One pass: every run of other characters becomes a single separator.",
  "  const joined = lowered.replace(/[^a-z0-9]+/g, SEPARATOR);",
  "  return joined.replace(/^-+|-+$/g, \"\");",
  "}",
  "",
  "/** True when the value is already a slug. */",
  "function isSlug(value) {",
  "  return typeof value === \"string\" && /^[a-z0-9-]+$/.test(value);",
  "}",
  "",
  "module.exports = { slugify, isSlug };",
].join("\n");

const JAVA_CLASS = [
  "package demo;",
  "",
  "import java.util.Locale;",
  "",
  "/** String helpers. */",
  "public final class StringUtils {",
  "    private StringUtils() {",
  "    }",
  "",
  "    /** Turn a title into a URL slug. */",
  "    public static String slugify(String text) {",
  "        if (text == null) {",
  "            return \"\";",
  "        }",
  "        String lowered = text.trim().toLowerCase(Locale.ROOT);",
  "        return lowered.replaceAll(\"[^a-z0-9]+\", \"-\");",
  "    }",
  "",
  "    public static boolean isSlug(String value) {",
  "        return value != null && value.matches(\"[a-z0-9-]+\");",
  "    }",
  "}",
].join("\n");

const PYTHON = [
  "import re",
  "",
  "",
  "def slugify(text):",
  "    \"\"\"Turn a title into a URL slug.\"\"\"",
  "    if not isinstance(text, str):",
  "        return \"\"",
  "    lowered = text.strip().lower()",
  "    return re.sub(r\"[^a-z0-9]+\", \"-\", lowered).strip(\"-\")",
  "",
  "",
  "def is_slug(value):",
  "    return isinstance(value, str) and bool(re.fullmatch(r\"[a-z0-9-]+\", value))",
].join("\n");

function workspace(files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-edit-"));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
  return root;
}

/**
 * Run one edit step. Random typing slips are off by default (a fixed "random"
 * of 0.5 never triggers one), so tests that inspect what was typed are stable;
 * pass `random` to exercise them.
 */
async function runStep(root, step, options = {}, behaviour = { autoIndent: true, autoClose: true }, random = () => 0.5) {
  editorBehaviour = behaviour;
  const events = [];
  const opts = Object.assign(
    { typingDelayMs: 1, chunkChars: 1, humanize: true, forceTypoOnce: false, _typoDone: true },
    options
  );
  const realRandom = Math.random;
  Math.random = random;
  try {
    await applyStep(step, root, opts, (event) => events.push(event));
  } finally {
    Math.random = realRandom;
  }
  return { events, opts, editor: activeEditor, onDisk: fs.readFileSync(path.join(root, step.file), "utf8") };
}

/** A repeatable pseudo-random source. */
function lcg(seed) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

/* ---------------- tests ---------------- */

test("a new file is written frame first, then the body, and ends up exactly as intended", async () => {
  const root = workspace();
  const { events, editor, onDisk } = await runStep(root, { file: "src/slugify.js", startLine: 1, endLine: 1, text: JS_MODULE });

  assert.equal(onDisk, JS_MODULE);
  assert.equal(editor.document.getText(), JS_MODULE);

  const sections = events.filter((event) => event.type === "typing.section");
  assert.deepEqual(sections.map((s) => s.phase), ["frame", "body"]);
  assert.equal(sections[1].label, "function slugify(text)");
  assert.deepEqual(sections.map((s) => `${s.part}/${s.of}`), ["1/2", "2/2"]);

  // The body really was typed after the frame: the export line was typed before the body's first line.
  const typed = editor.keystrokes.join("");
  assert.ok(typed.indexOf("module.exports") < typed.indexOf("const lowered"), "frame before body");
  assert.ok(typed.indexOf("function isSlug") < typed.indexOf("const lowered"), "all signatures before the first body");
});

test("the same result when the editor adds nothing on its own", async () => {
  const root = workspace();
  const plain = { autoIndent: false, autoClose: false };
  const { editor, onDisk, events } = await runStep(root, { file: "a.js", startLine: 1, endLine: 1, text: JS_MODULE }, {}, plain);
  assert.equal(onDisk, JS_MODULE);
  // With a passive editor nothing ever needs correcting.
  assert.equal(editor.wholeBufferEdits, 0);
  assert.ok(!events.some((event) => event.type === "typing.reconciled"));
});

test("auto-indent and auto-closed braces are absorbed instead of piling up", async () => {
  const root = workspace();
  const { editor, events, onDisk } = await runStep(root, { file: "a.js", startLine: 1, endLine: 1, text: JS_MODULE });
  assert.equal(onDisk, JS_MODULE);
  // The editor indents with 4 spaces and closes braces itself; the typing code adjusts as it goes,
  // so the buffer never has to be replaced wholesale and no final correction is reported.
  assert.equal(editor.wholeBufferEdits, 0, "no whole-buffer correction was needed");
  assert.equal(editor.apiEdits, 0, "indent and closers are fixed with keystrokes");
  assert.ok(!events.some((event) => event.type === "typing.reconciled"));
});

test("a class is typed in three passes: file frame, member signatures, method body", async () => {
  const root = workspace();
  const { events, onDisk, editor } = await runStep(root, { file: "src/StringUtils.java", startLine: 1, endLine: 1, text: JAVA_CLASS });
  assert.equal(onDisk, JAVA_CLASS);
  const sections = events.filter((event) => event.type === "typing.section");
  assert.deepEqual(sections.map((s) => [s.phase, s.depth]), [["frame", 0], ["frame", 1], ["body", 2]]);
  const typed = editor.keystrokes.join("");
  assert.ok(typed.indexOf("public static boolean isSlug") < typed.indexOf("String lowered"), "signatures before bodies");
});

test("Python: definitions first, then the function body", async () => {
  const root = workspace();
  const { events, onDisk } = await runStep(root, { file: "slug.py", startLine: 1, endLine: 1, text: PYTHON });
  assert.equal(onDisk, PYTHON);
  assert.deepEqual(events.filter((e) => e.type === "typing.section").map((s) => s.phase), ["frame", "body"]);
});

test("short edits and outlineFirst:false are typed straight through", async () => {
  const root = workspace();
  const short = "function add(a, b) {\n  return a + b;\n}";
  const first = await runStep(root, { file: "add.js", startLine: 1, endLine: 1, text: short });
  assert.equal(first.onDisk, short);
  assert.ok(!first.events.some((event) => event.type === "typing.section"));

  const linear = await runStep(root, { file: "b.js", startLine: 1, endLine: 1, text: JS_MODULE }, { outlineFirst: false });
  assert.equal(linear.onDisk, JS_MODULE);
  assert.ok(!linear.events.some((event) => event.type === "typing.section"));
  const typed = linear.editor.keystrokes.join("");
  assert.ok(typed.indexOf("const lowered") < typed.indexOf("module.exports"), "top to bottom");
});

test("replacing lines in the middle of a file keeps its neighbours intact", async () => {
  const original = "line one\nline two\nline three\nline four\nline five";
  const root = workspace({ "notes.txt": original });
  const { onDisk, events } = await runStep(root, { file: "notes.txt", startLine: 2, endLine: 3, text: "SECOND\nTHIRD\nEXTRA" });
  assert.equal(onDisk, "line one\nSECOND\nTHIRD\nEXTRA\nline four\nline five");
  assert.deepEqual(events.find((event) => event.type === "typing.delete"), { type: "typing.delete", path: "notes.txt", lines: 2 });
});

test("replacing a block inside existing code outlines within its surroundings", async () => {
  const original = ["// header", "const keep = 1;", "PLACEHOLDER", "const tail = 2;", ""].join("\n");
  const root = workspace({ "mid.js": original });
  const { onDisk, events } = await runStep(root, { file: "mid.js", startLine: 3, endLine: 3, text: JS_MODULE });
  assert.equal(onDisk, ["// header", "const keep = 1;", JS_MODULE, "const tail = 2;", ""].join("\n"));
  assert.ok(events.some((event) => event.type === "typing.section" && event.phase === "body"));
});

test("inserting, appending, and editing an empty file", async () => {
  // endLine before startLine means "insert here, replace nothing".
  const root = workspace({ "a.txt": "one\ntwo\nthree", "b.txt": "one", "c.txt": "", "d.txt": "one\ntwo" });
  assert.equal((await runStep(root, { file: "a.txt", startLine: 2, endLine: 1, text: "NEW" })).onDisk, "one\nNEW\ntwo\nthree");
  assert.equal((await runStep(root, { file: "d.txt", startLine: 1, endLine: 0, text: "TOP" })).onDisk, "TOP\none\ntwo");
  // A start line past the end appends.
  assert.equal((await runStep(root, { file: "b.txt", startLine: 5, text: "two\nthree" })).onDisk, "one\ntwo\nthree");
  assert.equal((await runStep(root, { file: "c.txt", startLine: 1, text: "only" })).onDisk, "only");
});

test("deleting lines with empty text leaves one empty line, as before", async () => {
  const root = workspace({ "a.txt": "one\ntwo\nthree\nfour" });
  assert.equal((await runStep(root, { file: "a.txt", startLine: 2, endLine: 3, text: "" })).onDisk, "one\n\nfour");
});

test("the one scripted typo and random slips still leave the exact text", async () => {
  const root = workspace();
  for (const seed of [7, 21, 99]) {
    const { onDisk, events } = await runStep(
      root,
      { file: `t${seed}.js`, startLine: 1, endLine: 1, text: JS_MODULE },
      { forceTypoOnce: true, _typoDone: false },
      { autoIndent: true, autoClose: true },
      lcg(seed)
    );
    assert.equal(onDisk, JS_MODULE, `seed ${seed}`);
    assert.ok(events.some((event) => event.type === "typing.typo"));
    assert.ok(events.some((event) => event.type === "typing.typo.fixed"));
  }
});

test("some slips are left in while typing and fixed when the code is read back", async () => {
  const root = workspace();
  const pending = new Map();
  // A source that makes slips frequent, so a short file is sure to contain some.
  const eager = (() => {
    const next = lcg(5);
    return () => next() * 0.2; // every value is low: slips happen, and many are left in
  })();
  const { onDisk, events, opts } = await runStep(
    root,
    { file: "src/slugify.js", startLine: 1, endLine: 1, text: JS_MODULE },
    { _pendingReview: pending, forceTypoOnce: true },
    { autoIndent: true, autoClose: true },
    eager
  );

  // After typing: the file is saved with a few wrong letters still in it, and is queued for review.
  assert.notEqual(onDisk, JS_MODULE, "typos were left in");
  assert.equal(onDisk.length, JS_MODULE.length, "only letters swapped in place — nothing added or lost");
  const leftIn = findMistypedCharacters(onDisk, JS_MODULE);
  assert.ok(leftIn.length >= 1 && leftIn.length <= 4, `left in: ${leftIn.length}`);
  for (const typo of leftIn) {
    const letter = /^[a-z]+$/i.test(typo.wrong) && /^[a-z]+$/i.test(typo.right);
    const syntax = (typo.wrong === ":" && typo.right === ";") || (typo.wrong === ";" && typo.right === ",");
    assert.ok(letter || syntax, `${typo.wrong} → ${typo.right}`);
  }
  assert.equal(pending.get("src/slugify.js"), JS_MODULE);
  assert.ok(!events.some((event) => event.type.startsWith("review.")), "nothing is fixed during typing");

  // Reading it back before the run: each one is selected and retyped; the file ends up exact.
  const reviewEvents = [];
  await reviewPendingTypos(root, opts, (event) => reviewEvents.push(event));
  assert.equal(fs.readFileSync(path.join(root, "src/slugify.js"), "utf8"), JS_MODULE);
  assert.equal(pending.size, 0);
  assert.deepEqual(reviewEvents.filter((e) => e.type !== "review.fix").map((e) => e.type), ["review.start", "review.done"]);
  const fixes = reviewEvents.filter((event) => event.type === "review.fix");
  assert.equal(fixes.length, leftIn.length);
  assert.deepEqual(fixes.map((f) => [f.line, f.wrong, f.right]), leftIn.map((t) => [t.line + 1, t.wrong, t.right]));
  assert.equal(activeEditor.wholeBufferEdits, 0, "fixed by retyping the letters, not by replacing the file");
});

test("without a job nothing is ever left in, and a quiet review just puts the file right", async () => {
  const root = workspace();
  const eager = (() => {
    const next = lcg(5);
    return () => next() * 0.2;
  })();
  // No _pendingReview (not inside a job): every slip is corrected on the spot.
  const plain = await runStep(root, { file: "a.js", startLine: 1, endLine: 1, text: JS_MODULE }, {}, undefined, eager);
  assert.equal(plain.onDisk, JS_MODULE);

  // deferTypos:false switches it off inside a job too.
  const off = new Map();
  const noDefer = await runStep(root, { file: "b.js", startLine: 1, endLine: 1, text: JS_MODULE }, { _pendingReview: off, deferTypos: false }, undefined, eager);
  assert.equal(noDefer.onDisk, JS_MODULE);
  assert.equal(off.size, 0);

  // Cancelled or steered: no cursor work, the file is simply made correct.
  const pending = new Map();
  const left = await runStep(root, { file: "c.js", startLine: 1, endLine: 1, text: JS_MODULE }, { _pendingReview: pending, forceTypoOnce: true }, undefined, eager);
  assert.notEqual(left.onDisk, JS_MODULE);
  const quietEvents = [];
  await reviewPendingTypos(root, left.opts, (event) => quietEvents.push(event), { quiet: true });
  assert.equal(fs.readFileSync(path.join(root, "c.js"), "utf8"), JS_MODULE);
  assert.deepEqual(quietEvents, []);
  assert.equal(pending.size, 0);
});

test("a file with typos waiting is read back before it is edited again", async () => {
  const root = workspace();
  const pending = new Map();
  const eager = (() => {
    const next = lcg(5);
    return () => next() * 0.2;
  })();
  await runStep(root, { file: "m.js", startLine: 1, endLine: 1, text: JS_MODULE }, { _pendingReview: pending, forceTypoOnce: true }, undefined, eager);
  assert.equal(pending.size, 1);

  // A second edit to the same file: the leftover typos are fixed first, then the new line goes in.
  const second = await runStep(root, { file: "m.js", startLine: 1, endLine: 1, text: "const SEPARATOR = \"_\";" }, { _pendingReview: pending });
  assert.ok(second.events.some((event) => event.type === "review.fix"));
  assert.equal(second.onDisk, JS_MODULE.replace("const SEPARATOR = \"-\";", "const SEPARATOR = \"_\";"));
  assert.equal(pending.size, 0);
});

test("findMistypedCharacters reports swapped letters and refuses anything else", () => {
  assert.deepEqual(findMistypedCharacters("abc\ndef", "abc\ndef"), []);
  assert.deepEqual(findMistypedCharacters("abx\ndwf", "abc\ndef"), [
    { line: 0, character: 2, wrong: "x", right: "c" },
    { line: 1, character: 1, wrong: "w", right: "e" },
  ]);
  // Neighbouring wrong letters are one fix.
  assert.deepEqual(findMistypedCharacters("hxylo", "hello"), [{ line: 0, character: 1, wrong: "xy", right: "el" }]);
  // Different length means it is not just mistyped letters.
  assert.equal(findMistypedCharacters("abcd", "abc"), null);
});

test("pointing at code selects exactly the lines named and reports each one", async () => {
  const root = workspace({ "src/slugify.js": JS_MODULE, "other.txt": "one\ntwo\nthree" });
  editorBehaviour = { autoIndent: true, autoClose: true };
  const events = [];
  const selections = [];
  const highlights = sanitizeHighlights([
    { file: "src/slugify.js", startLine: 7, endLine: 9, note: "This is where non-strings are turned away." },
    { file: "other.txt", startLine: 2, note: "A single line." },
    { file: "missing.js", startLine: 1, endLine: 2, note: "Does not exist." },
    { file: "src/slugify.js", startLine: 900, endLine: 950, note: "Past the end." },
    { file: "src/slugify.js", startLine: 1, endLine: 2, note: "Fourth place — no count cap." },
  ]);
  assert.equal(highlights.length, 5);

  await showHighlights(root, highlights, { typingDelayMs: 1 }, (event) => {
    events.push(event);
    if (event.type === "answer.highlight") {
      const s = activeEditor.selection;
      selections.push([s.start.line, s.start.character, s.end.line, s.end.character]);
    }
  }, "answer");

  const shown = events.filter((event) => event.type === "answer.highlight");
  // missing.js is skipped; past-EOF range is clamped and still shown; no count cap.
  assert.deepEqual(shown.map((e) => [e.path, e.startLine, e.endLine]), [
    ["src/slugify.js", 7, 9],
    ["other.txt", 2, 2],
    ["src/slugify.js", JS_MODULE.split("\n").length, JS_MODULE.split("\n").length],
    ["src/slugify.js", 1, 2],
  ]);
  assert.equal(shown[0].note, "This is where non-strings are turned away.");
  // Lines 7–9 selected from the start of line 7 to the end of line 9 (zero-based 6..8).
  const lines = JS_MODULE.split("\n");
  assert.deepEqual(selections[0], [6, 0, 8, lines[8].length]);
  assert.deepEqual(selections[1], [1, 0, 1, 3]);
  assert.ok(activeEditor.selection.isEmpty, "the selection is released afterwards");
});

test("highlight entries are validated before use", () => {
  assert.deepEqual(sanitizeHighlights(null), []);
  assert.deepEqual(sanitizeHighlights([{ file: "", startLine: 1 }, { startLine: 2 }, { file: "a.js", startLine: "x" }, { file: "a.js", startLine: 0 }]), []);
  assert.deepEqual(sanitizeHighlights([{ file: " a.js ", startLine: "3", endLine: 1, note: 5 }]), [
    { file: "a.js", startLine: 3, endLine: 3, note: "" },
  ]);
});

test("line screen points sit inside the window and move down with the line", () => {
  const rect = { left: 0, top: 0, right: 1280, bottom: 800 };
  const editor = {
    visibleRanges: [{ start: { line: 0 }, end: { line: 39 } }],
  };
  const rng = () => 0.5;
  const a = estimateEditorLinePoint(editor, 2, { rect, rng, along: 0.1 });
  const b = estimateEditorLinePoint(editor, 20, { rect, rng, along: 0.1 });
  assert.ok(a && b);
  assert.ok(a.x > rect.left && a.x < rect.right);
  assert.ok(a.y > rect.top && a.y < rect.bottom);
  assert.ok(b.y > a.y, `line 20 should be below line 2: ${a.y} -> ${b.y}`);
});

test("highlight drag plans distinct ends; single-line goes mostly sideways", () => {
  const rect = { left: 100, top: 50, right: 1400, bottom: 900 };
  const editor = {
    visibleRanges: [{ start: { line: 10 }, end: { line: 40 } }],
  };
  let i = 0;
  const rng = () => {
    const values = [0.2, 0.4, 0.6, 0.8, 0.3, 0.5, 0.7, 0.1];
    return values[i++ % values.length];
  };
  const multi = planHighlightDrag(editor, 12, 18, { rect, rng });
  assert.ok(multi);
  assert.ok(multi.end.y > multi.start.y);
  assert.ok(Math.hypot(multi.end.x - multi.start.x, multi.end.y - multi.start.y) > 8);

  const single = planHighlightDrag(editor, 15, 15, { rect, rng });
  assert.ok(single);
  assert.ok(Math.abs(single.end.x - single.start.x) > Math.abs(single.end.y - single.start.y));
});

test("a precise drag starts on the first wrong letter and ends on the last", () => {
  const rect = { left: 0, top: 0, right: 1600, bottom: 1000 };
  const editor = {
    visibleRanges: [{ start: { line: 0 }, end: { line: 40 } }],
  };
  const drag = planHighlightDrag(editor, 4, 4, { rect, startCharacter: 2, endCharacter: 6 });
  const again = planHighlightDrag(editor, 4, 4, { rect, startCharacter: 2, endCharacter: 6 });
  assert.deepEqual(drag, again);
  assert.equal(drag.start.y, drag.end.y);
  const span = drag.end.x - drag.start.x;
  assert.ok(span >= 30 && span <= 40, `span ${span}`);
});

test("solution files stay inside the repo and drop junk entries", () => {
  const root = workspace({ "src/a.js": "var a = 1;\n" });
  const files = normalizeSolutionFiles(root, [
    { path: "src/a.js", content: "var a = 2;\n" },
    { path: "../outside.js", content: "nope" },
    { path: ".remote-typist-backups/job/a.js", content: "backup" },
    { path: "src/a.js", content: "second" },
    { content: "missing path" },
  ]);
  assert.deepEqual(files, [{ path: "src/a.js", content: "var a = 2;\n" }]);
});

test("typeText on its own does not duplicate what the editor inserted", async () => {
  editorBehaviour = { autoIndent: true, autoClose: true };
  const doc = new FakeDocument("unused", "");
  activeEditor = new FakeEditor(doc, editorBehaviour);
  const text = "function f(list) {\n  for (const item of list) {\n    use(item[0]);\n  }\n}";
  await typeText(activeEditor, text, { typingDelayMs: 1, chunkChars: 1, humanize: true, forceTypoOnce: false, _typoDone: true }, () => {}, "f.js");
  assert.equal(doc.getText(), text);
  assert.equal(activeEditor.apiEdits, 0);
});

test("pop-up notifications are hidden between actions, never right after the extension's own notice", async () => {
  commandsSeen.length = 0;
  await dismissStrayToasts();
  assert.deepEqual(commandsSeen, ["notifications.hideToasts"]);

  // Every step starts by clearing stray toasts.
  commandsSeen.length = 0;
  const root = workspace();
  await runStep(root, { file: "n.txt", startLine: 1, text: "x" });
  assert.equal(commandsSeen.filter((c) => c === "notifications.hideToasts").length, 1);
});

test("glyph aim uses the editor font and keeps 8.4 and 28 as the fallback", () => {
  const rect = { left: 0, top: 0, right: 1600, bottom: 1000 };
  const bare = { visibleRanges: [{ start: { line: 0 }, end: { line: 40 } }] };
  assert.deepEqual(readGlyphMetrics(bare), { charWidth: 8.4, lineHeight: null, gutter: 28 });
  const bareAt = (column) => estimateEditorLinePoint(bare, 0, { rect, column, exact: true });
  assert.equal(bareAt(0).x, Math.round(rect.left + 360 + 28));
  const bareSpan = bareAt(6).x - bareAt(2).x;
  assert.ok(bareSpan >= 30 && bareSpan <= 40, `fallback span ${bareSpan}`);

  const sized = {
    visibleRanges: [{ start: { line: 0 }, end: { line: 40 } }],
    options: { fontSize: 20 },
    document: { lineCount: 100 },
  };
  const metrics = readGlyphMetrics(sized);
  assert.equal(metrics.charWidth, 12);
  assert.equal(metrics.lineHeight, 27);
  assert.equal(metrics.gutter, Math.round(4 * 12));
  const at = (line, column) => estimateEditorLinePoint(sized, line, { rect, column, exact: true });
  assert.equal(at(0, 4).x - at(0, 0).x, 48);
  assert.equal(at(0, 0).x, Math.round(rect.left + 360 + metrics.gutter));
  // Line height comes from the font, not from dividing the visible rows.
  assert.equal(at(1, 0).y - at(0, 0).y, 27);

  const explicit = {
    visibleRanges: [{ start: { line: 0 }, end: { line: 40 } }],
    options: { fontSize: 20, lineHeight: 30 },
    document: { lineCount: 100 },
  };
  const row = (line) => estimateEditorLinePoint(explicit, line, { rect, column: 0, exact: true });
  assert.equal(readGlyphMetrics(explicit).lineHeight, 30);
  assert.equal(row(1).y - row(0).y, 30);

  const shortFile = { options: { fontSize: 20 }, document: { lineCount: 9 } };
  const longFile = { options: { fontSize: 20 }, document: { lineCount: 1000 } };
  assert.ok(readGlyphMetrics(longFile).gutter > readGlyphMetrics(shortFile).gutter);
});

test("with a pointer, replacing lines is a drag and the selection is not snapped afterwards", async () => {
  const rect = { left: 0, top: 0, right: 1600, bottom: 1000 };
  const original = "line one\nline two\nline three\nline four\nline five";
  const drags = [];
  let cursor = null;
  setHumanInputForTest({
    enabled: true,
    async windowRect() { return rect; },
    async moveTo(x, y) { cursor = { x, y }; },
    async dragTo(x, y) {
      drags.push({ from: cursor, to: { x, y } });
      // The OS drag is what selects. The extension must not assign the range itself.
      activeEditor._afterDragWrites = null;
      activeEditor._deleteSeen = false;
      activeEditor._snappedAfterDrag = false;
      const last = 2;
      activeEditor.selection = new Selection(new Position(1, 0), new Position(last, activeEditor.document.lineAt(last).text.length));
      activeEditor._afterDragWrites = activeEditor.selectionWrites;
    },
    async click() {},
    async scroll() {},
    async focus() {},
  });
  try {
    const root = workspace({ "notes.txt": original });
    const { onDisk, events, editor } = await runStep(root, {
      file: "notes.txt",
      startLine: 2,
      endLine: 3,
      text: "SECOND\nTHIRD\nEXTRA",
    });
    assert.equal(onDisk, "line one\nSECOND\nTHIRD\nEXTRA\nline four\nline five");
    assert.equal(drags.length, 1);
    const aim = { visibleRanges: [] };
    const start = estimateEditorLinePoint(aim, 1, { rect, column: 0, exact: true });
    const end = estimateEditorLinePoint(aim, 2, { rect, column: "line three".length, exact: true });
    assert.deepEqual(drags[0].from, start);
    assert.deepEqual(drags[0].to, end);
    const drag = events.filter((event) => event.type === "mouse.drag");
    assert.equal(drag.length, 1);
    assert.equal(drag[0].reason, "select the lines to replace");
    assert.deepEqual([drag[0].startLine, drag[0].endLine], [2, 3]);
    assert.equal(editor._snappedAfterDrag, false);
    assert.equal(editor.wholeBufferEdits, 0);
    assert.ok(!events.some((event) => event.type === "typing.reconciled"));
  } finally {
    setHumanInputForTest(null);
  }
});

test("without a pointer, replacing lines still selects through the editor API", async () => {
  setHumanInputForTest(null);
  const original = "line one\nline two\nline three\nline four\nline five";
  const root = workspace({ "notes.txt": original });
  const { events, onDisk } = await runStep(root, {
    file: "notes.txt",
    startLine: 2,
    endLine: 3,
    text: "SECOND\nTHIRD\nEXTRA",
  });
  assert.equal(onDisk, "line one\nSECOND\nTHIRD\nEXTRA\nline four\nline five");
  assert.ok(!events.some((event) => event.type === "mouse.drag"));
  assert.deepEqual(events.find((event) => event.type === "typing.delete"), {
    type: "typing.delete",
    path: "notes.txt",
    lines: 2,
  });
});

test("live reconcile backspaces indent and closer drift and whole-replaces only as a last resort", async () => {
  const events = [];
  const bus = (event) => events.push(event);
  const indent = new FakeDocument("indent.js", "    hello");
  activeEditor = new FakeEditor(indent, { autoIndent: false, autoClose: false });
  const indentTell = await reconcileDocument(activeEditor, "  hello", { bus, rel: "indent.js", live: true });
  assert.equal(indentTell, false);
  assert.equal(indent.getText(), "  hello");
  assert.equal(activeEditor.wholeBufferEdits, 0);
  assert.equal(activeEditor.apiEdits, 0);
  assert.deepEqual(events, []);

  events.length = 0;
  const closer = new FakeDocument("closer.js", "value);\n");
  activeEditor = new FakeEditor(closer, { autoIndent: false, autoClose: false });
  const closerTell = await reconcileDocument(activeEditor, "value)\n", { bus, rel: "closer.js", live: true });
  assert.equal(closerTell, false);
  assert.equal(closer.getText(), "value)\n");
  assert.equal(activeEditor.wholeBufferEdits, 0);

  events.length = 0;
  const word = new FakeDocument("word.js", "cat");
  activeEditor = new FakeEditor(word, { autoIndent: false, autoClose: false });
  const wordTell = await reconcileDocument(activeEditor, "dog", { bus, rel: "word.js", live: true, opts: { typingDelayMs: 1, humanize: false } });
  assert.equal(wordTell, false);
  assert.equal(word.getText(), "dog");
  assert.equal(activeEditor.wholeBufferEdits, 0);
  assert.deepEqual(activeEditor.keystrokes, ["d", "o", "g"]);

  events.length = 0;
  const messy = new FakeDocument("messy.js", "X");
  activeEditor = new FakeEditor(messy, { autoIndent: true, autoClose: true });
  const tell = await reconcileDocument(activeEditor, "{", {
    bus,
    rel: "messy.js",
    live: true,
    opts: { typingDelayMs: 1, humanize: false },
  });
  assert.equal(tell, true);
  assert.equal(messy.getText(), "{");
  assert.equal(activeEditor.wholeBufferEdits, 1);
  assert.deepEqual(events.map((event) => event.type), ["typing.reconciled"]);
  assert.equal(events[0].path, "messy.js");

  events.length = 0;
  const rect = { left: 0, top: 0, right: 1600, bottom: 1000 };
  const drags = [];
  setHumanInputForTest({
    enabled: true,
    async windowRect() { return rect; },
    async moveTo() {},
    async dragTo() {
      drags.push("drag");
      activeEditor._afterDragWrites = null;
      activeEditor._deleteSeen = false;
      activeEditor._snappedAfterDrag = false;
      activeEditor.selection = new Selection(new Position(0, 0), new Position(0, activeEditor.document.lineAt(0).text.length));
      activeEditor._afterDragWrites = activeEditor.selectionWrites;
    },
    async click() {},
    async scroll() {},
    async focus() {},
  });
  try {
    const pointed = new FakeDocument("pointed.js", "cat");
    activeEditor = new FakeEditor(pointed, { autoIndent: false, autoClose: false });
    const pointedTell = await reconcileDocument(activeEditor, "dog", {
      bus,
      rel: "pointed.js",
      live: true,
      opts: { typingDelayMs: 1, humanize: false },
    });
    assert.equal(pointedTell, false);
    assert.equal(pointed.getText(), "dog");
    assert.equal(activeEditor.wholeBufferEdits, 0);
    assert.deepEqual(drags, ["drag"]);
    assert.equal(activeEditor._snappedAfterDrag, false);
    assert.ok(events.some((event) => event.type === "mouse.drag" && event.reason === "select the text to fix"));
    assert.ok(!events.some((event) => event.type === "typing.reconciled"));
  } finally {
    setHumanInputForTest(null);
  }

  events.length = 0;
  const quiet = new FakeDocument("quiet.js", "    hello");
  activeEditor = new FakeEditor(quiet, { autoIndent: false, autoClose: false });
  const quietTell = await reconcileDocument(activeEditor, "  hello", { live: false, rel: "quiet.js" });
  assert.equal(quietTell, true);
  assert.equal(quiet.getText(), "  hello");
  assert.equal(activeEditor.wholeBufferEdits, 1);
  assert.deepEqual(events, []);
});

test("a diagnostic underline is aimed at, and a clean file is not", async () => {
  const moves = [];
  const rect = { left: 0, top: 0, right: 1600, bottom: 1000 };
  setHumanInputForTest({
    enabled: true,
    async windowRect() { return rect; },
    async moveTo(x, y) { moves.push({ x, y }); },
    async click() {},
    async scroll() {},
    async focus() {},
  });
  const doc = new FakeDocument("src/app.js", "const a = 1;\nconst b = 2;\n");
  doc.uri = { fsPath: doc.fsPath };
  const editor = new FakeEditor(doc, { autoIndent: false, autoClose: false });
  editor.options = { fontSize: 16, lineHeight: 22 };
  const seen = [];
  vscodeStub.languages = {
    getDiagnostics() {
      return [{
        severity: 0,
        message: "unused",
        range: new Range(new Position(1, 6), new Position(1, 7)),
      }];
    },
  };
  try {
    const aimed = await aimAtDiagnostic(editor, (event) => seen.push(event), "src/app.js");
    assert.equal(aimed, true);
    assert.equal(seen[0].type, "diagnostic.look");
    assert.equal(seen[0].line, 2);
    assert.equal(seen[0].path, "src/app.js");
    assert.ok(seen.some((event) => event.type === "mouse.move" && event.reason === "look at the underlined line"));
    const expected = estimateEditorLinePoint(editor, 1, { column: 6, exact: true, rect });
    assert.deepEqual(moves[moves.length - 1], { x: expected.x, y: expected.y });

    moves.length = 0;
    seen.length = 0;
    vscodeStub.languages.getDiagnostics = () => [];
    const clean = await aimAtDiagnostic(editor, (event) => seen.push(event), "src/app.js");
    assert.equal(clean, false);
    assert.deepEqual(seen, []);
    assert.deepEqual(moves, []);
  } finally {
    delete vscodeStub.languages;
    setHumanInputForTest(null);
  }
});

test("the explorer hover uses a real folder row and skips a missing one", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-tree-"));
  fs.mkdirSync(path.join(root, "src"));
  fs.mkdirSync(path.join(root, "lib"));
  fs.mkdirSync(path.join(root, ".git"));
  fs.writeFileSync(path.join(root, "README.md"), "hi\n");
  const rect = { left: 10, top: 40, right: 400, bottom: 900 };
  const lib = explorerRowPoint(root, "lib", rect);
  const src = explorerRowPoint(root, "src", rect);
  assert.ok(lib && src);
  assert.ok(src.y > lib.y);
  assert.equal(lib.x, src.x);
  assert.equal(explorerRowPoint(root, "missing", rect), null);
  assert.equal(explorerRowPoint(root, "src", { left: 0, top: 0, right: 200, bottom: 40 }), null);
});

test("a click that lands is not followed by a selection snap", async () => {
  const doc = new FakeDocument("src/app.js", "const value = 1;\n");
  const editor = new FakeEditor(doc, { autoIndent: false, autoClose: false });
  editor.visibleRanges = [{ start: new Position(0, 0), end: new Position(0, 16) }];
  editor.options = { fontSize: 16, lineHeight: 22 };
  const target = new Position(0, 6);
  let revealed = 0;
  editor.revealRange = () => { revealed += 1; };
  const events = [];
  setHumanInputForTest({
    enabled: true,
    async windowRect() { return { left: 0, top: 0, right: 1600, bottom: 1000 }; },
    async focus() {},
    async moveTo() {},
    async click() { editor.selection = new Selection(target, target); },
  });
  try {
    const writesBeforeClick = editor.selectionWrites;
    await placeCaret(editor, target, true, { bus: (event) => events.push(event), rel: "src/app.js" });
    assert.equal(editor.selectionWrites, writesBeforeClick + 1);
    assert.equal(revealed, 0);
    assert.ok(!events.some((event) => event.type === "mouse.miss"));
    assert.equal(editor.selection.active.character, 6);
  } finally {
    setHumanInputForTest(null);
  }
});

test("a caret one column off is nudged with an arrow key", async () => {
  const doc = new FakeDocument("src/app.js", "const value = 1;\n");
  const editor = new FakeEditor(doc, { autoIndent: false, autoClose: false });
  editor.visibleRanges = [{ start: new Position(0, 0), end: new Position(0, 16) }];
  editor.selection = new Selection(new Position(0, 3), new Position(0, 3));
  const keys = [];
  let revealed = 0;
  editor.revealRange = () => { revealed += 1; };
  const events = [];
  setHumanInputForTest({
    enabled: true,
    async windowRect() { return { left: 0, top: 0, right: 1600, bottom: 1000 }; },
    async focus() {},
    async moveTo() {},
    async click() {},
    async key(name) {
      keys.push(name);
      if (name === "Left") editor.moveCaret(-1);
    },
  });
  try {
    const writes = editor.selectionWrites;
    await placeCaret(editor, new Position(0, 2), true, { bus: (event) => events.push(event) });
    assert.deepEqual(keys, ["Left"]);
    assert.equal(editor.selection.active.character, 2);
    assert.equal(editor.selectionWrites, writes + keys.length);
    assert.equal(revealed, 0);
    assert.ok(!events.some((event) => event.type === "mouse.miss"));
  } finally {
    setHumanInputForTest(null);
  }
});

test("a far caret miss is recorded and only then assigned", async () => {
  const doc = new FakeDocument("src/app.js", "one\ntwo\nthree\nfour\nfive\n");
  const editor = new FakeEditor(doc, { autoIndent: false, autoClose: false });
  editor.selection = new Selection(new Position(0, 0), new Position(0, 0));
  const events = [];
  setHumanInputForTest({
    enabled: true,
    async windowRect() { return { left: 0, top: 0, right: 1600, bottom: 1000 }; },
    async focus() {},
    async moveTo() {},
    async click() {},
    async key() {},
  });
  try {
    await placeCaret(editor, new Position(4, 1), true, { bus: (event) => events.push(event), rel: "src/app.js" });
    assert.equal(events.some((event) => event.type === "mouse.miss"), true);
    assert.equal(editor.selection.active.line, 4);
    assert.equal(editor.selection.active.character, 1);
  } finally {
    setHumanInputForTest(null);
  }
});

test("editor keys are OS keystrokes, and a key that does not land is typed once", async () => {
  const doc = new FakeDocument("src/app.js", "");
  activeEditor = new FakeEditor(doc, { autoIndent: false, autoClose: false });
  const typed = [];
  setHumanInputForTest({
    enabled: true,
    async focus() {},
    async key(name) {
      if (name === "Escape") return;
      if (name === "Return") activeEditor.type("\n");
    },
    async typeChar(ch) {
      typed.push(ch);
      activeEditor.type(ch);
    },
  });
  try {
    commandsSeen.length = 0;
    const text = "let n = 1;\n";
    await typeText(activeEditor, text, { typingDelayMs: 1, chunkChars: 1, humanize: false, forceTypoOnce: false }, () => {}, "src/app.js");
    assert.equal(doc.getText(), text);
    assert.equal(typed.join("") + "\n", text);
    assert.equal(commandsSeen.includes("type"), false);
  } finally {
    setHumanInputForTest(null);
  }

  const missed = new FakeDocument("src/miss.js", "");
  activeEditor = new FakeEditor(missed, { autoIndent: false, autoClose: false });
  const events = [];
  setHumanInputForTest({
    enabled: true,
    async focus() {},
    async key() {},
    async typeChar() {},
  });
  try {
    commandsSeen.length = 0;
    await typeText(activeEditor, "ab", { typingDelayMs: 1, chunkChars: 1, humanize: false, forceTypoOnce: false }, (event) => events.push(event), "src/miss.js");
    assert.equal(missed.getText(), "ab");
    assert.equal(events.filter((event) => event.type === "typing.key.missed").length, 2);
    assert.equal(commandsSeen.filter((command) => command === "type").length, 2);
  } finally {
    setHumanInputForTest(null);
  }

  const late = new FakeDocument("src/late.js", "");
  activeEditor = new FakeEditor(late, { autoIndent: false, autoClose: false });
  setHumanInputForTest({
    enabled: true,
    async focus() {},
    async key() {},
    async typeChar(ch) {
      setTimeout(() => activeEditor.type(ch), 20);
    },
  });
  try {
    commandsSeen.length = 0;
    await typeText(activeEditor, "erkjgd", { typingDelayMs: 1, chunkChars: 2, humanize: false, forceTypoOnce: false }, () => {}, "src/late.js");
    assert.equal(late.getText(), "erkjgd");
    assert.equal(commandsSeen.includes("type"), false);
  } finally {
    setHumanInputForTest(null);
  }
});

test("the first check keeps one typed punctuation slip, and a clean file can grow one", async () => {
  const root = workspace({ "src/app.js": "const value = 1:\nconst namd = 2;\n" });
  const pending = new Map([["src/app.js", "const value = 1;\nconst name = 2;\n"]]);
  const opts = { _pendingReview: pending, typingDelayMs: 1, humanize: false };
  const events = [];
  await reviewPendingTypos(root, opts, (event) => events.push(event), { keepOneSyntax: true });
  const disk = fs.readFileSync(path.join(root, "src/app.js"), "utf8");
  assert.match(disk, /1:/);
  assert.match(disk, /const name/);
  assert.equal(pending.get("src/app.js"), "const value = 1;\nconst name = 2;\n");
  assert.equal(opts._heldSyntax.rel, "src/app.js");
  assert.equal(events.some((event) => event.type === "review.held"), true);

  await reviewPendingTypos(root, opts, () => {});
  assert.equal(fs.readFileSync(path.join(root, "src/app.js"), "utf8"), "const value = 1;\nconst name = 2;\n");
  assert.equal(pending.size, 0);

  const planted = workspace({ "src/plain.js": "const value = 1;\n" });
  const plantOpts = { _pendingReview: new Map(), typingDelayMs: 1, humanize: false };
  const plantedEvents = [];
  await ensureHeldSyntax(planted, plantOpts, (event) => plantedEvents.push(event), ["src/plain.js"]);
  assert.match(fs.readFileSync(path.join(planted, "src/plain.js"), "utf8"), /1:/);
  assert.equal(plantOpts._pendingReview.get("src/plain.js"), "const value = 1;\n");
  assert.equal(plantedEvents.some((event) => event.type === "review.held" && event.wrong === ":"), true);
});
