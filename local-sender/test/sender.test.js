const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { parseArgs, walk, buildJob, printEvent, narrateFromEvent, narratePair } = require("../sender.js");

test("parseArgs handles flags, values, and repeated --context", () => {
  const args = parseArgs([
    "--server", "http://127.0.0.1:8787",
    "--token", "secret",
    "--context", "./src",
    "--context", "./test",
    "--humanize", "false",
    "--dry-run",
  ]);
  assert.equal(args.server, "http://127.0.0.1:8787");
  assert.equal(args.token, "secret");
  assert.deepEqual(args.context, ["./src", "./test"]);
  assert.equal(args.humanize, "false");
  assert.equal(args["dry-run"], true); // flag without a following value
});

test("walk collects text files and skips generated directories", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-walk-"));
  fs.mkdirSync(path.join(root, "src"));
  fs.mkdirSync(path.join(root, "node_modules", "pkg"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "a.js"), "const a = 1");
  fs.writeFileSync(path.join(root, "node_modules", "pkg", "b.js"), "hidden");
  fs.writeFileSync(path.join(root, "ignored.png"), Buffer.from([1, 2, 3]));

  const files = [];
  walk(root, root, files);

  assert.deepEqual(files.map((f) => f.path), ["src/a.js"]);
  assert.equal(files[0].content, "const a = 1");
});

test("buildJob from --problem reads the problem and context files", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-job-"));
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "problem.md"), "Sum two numbers");
  fs.writeFileSync(path.join(root, "src", "calc.js"), "module.exports = {}");

  const job = buildJob({
    problem: path.join(root, "problem.md"),
    context: [path.join(root, "src")],
    build: "npm run build",
    test: "npm test",
    rounds: "4",
    delay: "15",
    humanize: "false",
  });

  assert.equal(job.problem, "Sum two numbers");
  assert.deepEqual(job.files, [{ path: "calc.js", content: "module.exports = {}" }]);
  assert.equal(job.build, "npm run build");
  assert.equal(job.test, "npm test");
  assert.deepEqual(job.options, { maxRounds: 4, typingDelayMs: 15, humanize: false });
});

test("buildJob from --job parses an existing JSON job", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-json-"));
  const file = path.join(root, "job.json");
  fs.writeFileSync(file, JSON.stringify({ problem: "p", files: [], test: "npm test" }));
  const job = buildJob({ job: file });
  assert.equal(job.problem, "p");
  assert.equal(job.test, "npm test");
});

test("narrateFromEvent speaks first-person senior lines for key events", () => {
  assert.match(narrateFromEvent({ type: "job.started", root: "/repo" }), /I'm in \/repo/);
  assert.match(narrateFromEvent({ type: "planning", round: 1 }), /smallest change/);
  assert.match(narrateFromEvent({ type: "file.open", path: "src/a.js", reason: "The helper belongs here." }), /I'm opening src\/a.js/);
  assert.match(narrateFromEvent({ type: "demo.notice", typos: true, failFirst: true }), /first green run/);
  assert.match(narrateFromEvent({ type: "typing.typo", path: "a.js", wrong: "ad" }), /mistyped|meant/i);
  assert.match(narrateFromEvent({ type: "test.end", exitCode: 1, command: "npm test" }), /run stage missed|exited/i);
  assert.match(narrateFromEvent({ type: "setup.start", command: "npm install" }), /installing dependencies/i);
  assert.match(narrateFromEvent({ type: "job.paused" }), /paused/i);
  assert.match(
    narrateFromEvent({ type: "serve.started", role: "api", command: "uvicorn app:app", url: "http://127.0.0.1:8000" }),
    /starting the API/,
  );
  assert.match(narrateFromEvent({ type: "job.resumed" }), /Resuming/);
  assert.equal(
    narrateFromEvent({ type: "narrate", text: "I'll fix the export next." }),
    "I'll fix the export next."
  );
});

test("narratePair returns English and French first-person lines", () => {
  const pair = narratePair({ type: "job.started", root: "/repo" });
  assert.match(pair.en, /I'm in \/repo/);
  assert.match(pair.fr, /je suis dans \/repo/i);
  const speed = narratePair({ type: "options.updated", typingDelayMs: 40, chunkChars: 3 });
  assert.match(speed.en, /40ms a key, 3 characters per stroke/);
  assert.match(speed.fr, /40 ms par touche, 3 caractères par frappe/);
  const ignored = narratePair({ type: "options.ignored", option: "baseUrl" });
  assert.match(ignored.en, /baseUrl/);
  assert.match(ignored.fr, /baseUrl/);
  const typo = narratePair({ type: "typing.typo", path: "a.js", wrong: "x", correct: "d" });
  assert.match(typo.fr, /faute/i);
  const paused = narratePair({ type: "job.paused" });
  assert.match(paused.fr, /pause/i);
  const setup = narratePair({ type: "setup.recovery", reason: "missing env" });
  assert.match(setup.en, /missing environment/i);
  assert.match(setup.fr, /environnement/i);
  const hand = narratePair({
    type: "human.input.unavailable",
    humanHand: false,
    reason: "wayland",
    note: "Wayland does not let this program move the OS cursor or type OS keys. Editing continues through the VS Code API.",
  });
  assert.match(hand.en, /not in human-hand mode/i);
  assert.match(hand.fr, /main humaine/i);
  const look = narratePair({ type: "diagnostic.look", path: "a.js", line: 4, message: "unused" });
  assert.match(look.en, /underline/i);
  assert.match(look.fr, /soulignement/i);
  const held = narratePair({ type: "review.held", path: "a.js", line: 2, wrong: ":", right: ";" });
  assert.match(held.en, /punctuation slip/);
  assert.match(held.fr, /ponctuation/);
  const body = narratePair({
    type: "typing.section",
    path: "src/a.js",
    phase: "body",
    depth: 1,
    label: "function add",
    lines: 17,
  });
  assert.match(body.en, /write its body/);
  assert.match(body.fr, /écrire son corps/);
  assert.equal(body.en.includes("17"), false);
  assert.equal(body.fr.includes("17"), false);
  const cleared = narratePair({ type: "typing.delete", path: "src/a.js", lines: 17 });
  assert.match(cleared.en, /stale range/);
  assert.match(cleared.fr, /zone périmée/);
  assert.equal(cleared.en.includes("17"), false);
  assert.equal(cleared.fr.includes("17"), false);
});

test("printEvent does not throw for every event type the extension emits", () => {
  const types = [
    "job.started", "plan", "file.open", "file.initial", "typing.delete",
    "typing.progress", "typing.undo", "typing.reconciled", "typing.typo", "typing.typo.fixed",
    "save", "narrate", "round.start",
    "human.input.ready", "human.input.unavailable", "diagnostic.look", "mouse.decision", "mouse.move", "mouse.click", "mouse.drag", "mouse.scroll",
    "build.start", "build.end", "build.skip", "test.start", "test.end", "test.skip", "round.failed",
    "setup.start", "setup.end", "setup.skip", "setup.recovery",
    "job.paused", "job.resumed", "problem.updated", "prompt.steering", "prompt.applied",
    "options.applied", "options.updated", "options.ignored", "explore.scan",
    "file.create.start", "file.create.naming", "file.create.done", "file.create.fallback",
    "file.backup", "file.backup.failed", "file.initial", "demo.notice",
    "mouse.idle", "install.start", "install.end", "tools.missing", "tools.install.blocked", "tools.install.done",
    "typing.section", "folder.create.naming", "folder.create.done",
    "review.start", "review.fix", "review.held", "review.done", "file.create.retry", "typing.syntax",
    "mouse.miss", "typing.key.missed",
    "question.received", "answer", "answer.highlight", "answer.failed", "answer.done",
    "planning", "serve.started", "serve.failed",
    "solution",
    "job.cancel.requested", "job.done", "error",
  ];
  const originalLog = console.log;
  console.log = () => {};
  try {
    for (const type of types) {
      assert.doesNotThrow(() => printEvent({
        type,
        at: "12:00:00.000Z",
        path: "src/a.js",
        output: "ok",
        text: "I am typing.",
        wrong: "x",
        correct: "y",
        exitCode: 1,
      }));
    }
  } finally {
    console.log = originalLog;
  }
});
