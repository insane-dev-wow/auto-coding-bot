const test = require("node:test");
const assert = require("node:assert/strict");

const { TypingRhythm, adjacentKey, keyCost, fingerOf, needsShift, planTypingSlips, planSyntaxFaults } = require("../typing-rhythm.js");

/** Small deterministic PRNG (mulberry32) so statistical checks are repeatable. */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SAMPLE = [
  "function slugify(text) {",
  "  if (typeof text !== \"string\") return \"\";",
  "  const lowered = text.trim().toLowerCase();",
  "",
  "  return lowered.replace(/[^a-z0-9]+/g, \"-\");",
  "}",
].join("\n").repeat(12);

function intervals(text, rhythm) {
  const out = [];
  for (let i = 0; i < text.length; i++) out.push(rhythm.delayFor(text[i], text[i + 1]));
  return out;
}

const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;

/** Average interval for one key pair in isolation (fresh state each time, no pauses apply mid-word). */
function pairMean(a, b, seed) {
  const rhythm = new TypingRhythm(100, true, seeded(seed));
  const values = [];
  for (let i = 0; i < 4000; i++) values.push(rhythm.delayFor(a, b));
  return mean(values);
}

test("without humanize the interval is the base delay within a narrow band", () => {
  const rhythm = new TypingRhythm(100, false, seeded(1));
  for (let i = 0; i < 200; i++) {
    const delay = rhythm.delayFor("a", "b");
    assert.ok(delay >= 85 && delay <= 115, `delay=${delay}`);
  }
});

test("every interval is a positive whole number of milliseconds", () => {
  for (const delay of intervals(SAMPLE, new TypingRhythm(40, true, seeded(2)))) {
    assert.ok(Number.isInteger(delay) && delay >= 1, `delay=${delay}`);
  }
  // Degenerate input must not produce NaN.
  const rhythm = new TypingRhythm(40, true, seeded(3));
  for (const args of [["", undefined], [undefined, undefined], ["a", ""], ["\b", undefined]]) {
    assert.ok(rhythm.delayFor(...args) >= 1);
  }
});

test("the base delay scales the whole rhythm, pauses included", () => {
  const slow = mean(intervals(SAMPLE, new TypingRhythm(100, true, seeded(4))));
  const fast = mean(intervals(SAMPLE, new TypingRhythm(25, true, seeded(4))));
  // Same random stream, a quarter of the base: the average is a quarter (rounding aside).
  assert.ok(Math.abs(slow / fast - 4) < 0.25, `ratio=${slow / fast}`);
  // The average sits near the base delay, not several times above it.
  assert.ok(slow > 90 && slow < 220, `mean=${slow}`);
});

test("setBase changes speed mid-stream", () => {
  const rhythm = new TypingRhythm(120, true, seeded(5));
  const before = mean(intervals(SAMPLE.slice(0, 600), rhythm));
  rhythm.setBase(30);
  const after = mean(intervals(SAMPLE.slice(0, 600), rhythm));
  assert.ok(after < before / 2.5, `before=${before} after=${after}`);
});

test("intervals are irregular, not a fixed cadence", () => {
  const values = intervals(SAMPLE, new TypingRhythm(80, true, seeded(6)));
  const m = mean(values);
  const deviation = Math.sqrt(mean(values.map((v) => (v - m) ** 2)));
  assert.ok(deviation / m > 0.4, `cv=${deviation / m}`);
  assert.ok(new Set(values).size > 60, "many distinct intervals");
});

test("key pairs: alternating hands is quicker than one finger on two keys", () => {
  const alternating = pairMean("f", "j", 7); // left index → right index
  const sameFinger = pairMean("e", "d", 7); // left middle, two rows
  const doubleTap = pairMean("l", "l", 7);
  assert.ok(alternating < sameFinger * 0.8, `alt=${alternating} same=${sameFinger}`);
  assert.ok(doubleTap < sameFinger, `double=${doubleTap} same=${sameFinger}`);
});

test("capitals and shifted symbols take longer than plain letters", () => {
  assert.ok(pairMean("a", "K", 8) > pairMean("a", "k", 8) * 1.2);
  assert.ok(pairMean("a", "{", 8) > pairMean("a", "k", 8) * 1.2);
  assert.ok(keyCost("A") > keyCost("a"));
  assert.ok(keyCost("(") > keyCost("9"));
  assert.equal(needsShift("A"), true);
  assert.equal(needsShift("%"), true);
  assert.equal(needsShift("a"), false);
  assert.equal(needsShift("5"), false);
});

test("gaps stay near the base; a line start and a word start both pause", () => {
  const text = "x = 1\n        y = 2\n";
  const samples = { indent: [], lineStart: [], midWord: [], wordStart: [] };
  for (let seed = 1; seed <= 300; seed++) {
    const values = intervals(text, new TypingRhythm(100, true, seeded(seed)));
    samples.indent.push(values[7]); // between two indentation spaces
    samples.lineStart.push(values[13]); // last indentation space → "y"
    samples.midWord.push(values[1]); // " " → "="
    samples.wordStart.push(values[3]); // " " → "1"
  }
  // Indent used to average under 45. The floor holds it at about 80% of the base.
  assert.ok(mean(samples.indent) >= 80, `indent=${mean(samples.indent)}`);
  assert.ok(mean(samples.indent) < 100, `indent=${mean(samples.indent)}`);
  assert.ok(mean(samples.lineStart) > mean(samples.midWord) * 2, `line=${mean(samples.lineStart)} mid=${mean(samples.midWord)}`);
  assert.ok(mean(samples.wordStart) > mean(samples.midWord) * 2, `word=${mean(samples.wordStart)} mid=${mean(samples.midWord)}`);
  const ratio = mean(samples.wordStart) / mean(samples.lineStart);
  assert.ok(ratio > 0.6 && ratio < 1.6, `word=${mean(samples.wordStart)} line=${mean(samples.lineStart)}`);
});

test("a new block after a blank line gets the longest pause", () => {
  const afterBlank = [];
  const afterLine = [];
  for (let seed = 1; seed <= 400; seed++) {
    const blank = intervals("a;\n\nb", new TypingRhythm(100, true, seeded(seed)));
    afterBlank.push(blank[3]); // second newline → "b"
    const plain = intervals("a;\nb", new TypingRhythm(100, true, seeded(seed)));
    afterLine.push(plain[2]); // newline → "b"
  }
  assert.ok(mean(afterBlank) > mean(afterLine) * 1.5, `blank=${mean(afterBlank)} line=${mean(afterLine)}`);
});

test("slips happen only mid-word on letters, at a low rate, and never without humanize", () => {
  const rhythm = new TypingRhythm(50, true, seeded(9));
  let slips = 0;
  for (let i = 0; i < 20000; i++) if (rhythm.shouldSlip("e", "r")) slips++;
  assert.ok(slips > 120 && slips < 380, `slips=${slips}`); // about 1.2%
  for (let i = 0; i < 2000; i++) {
    assert.equal(rhythm.shouldSlip("e", " "), false); // first letter of a word
    assert.equal(rhythm.shouldSlip("(", "e"), false); // not a letter
    assert.equal(rhythm.shouldSlip("e", undefined), false); // very first character
  }
  const steady = new TypingRhythm(50, false, seeded(9));
  for (let i = 0; i < 2000; i++) assert.equal(steady.shouldSlip("e", "r"), false);
});

test("ten lines plan 5 or 6 immediate slips and one left for the read-back", () => {
  const lines = [];
  for (let i = 0; i < 10; i++) lines.push(`const value${i} = "sample text";`);
  const text = lines.join("\n");
  const budget = { immediate: 0, deferred: 0 };
  const plan = planTypingSlips(text, { rng: seeded(4), humanize: true, defer: true, budget });
  assert.ok(plan.immediate.size >= 5 && plan.immediate.size <= 6, `immediate=${plan.immediate.size}`);
  assert.equal(plan.deferred.size, 1);
  for (const index of plan.immediate) assert.equal(plan.deferred.has(index), false);
});

test("short chunks share one budget so ten lines still reach the same rate", () => {
  const budget = { immediate: 0, deferred: 0 };
  let immediate = 0;
  let deferred = 0;
  for (let n = 0; n < 5; n++) {
    const text = `const chunk${n}Number = "letters here now";\nconst extra${n}Value = "more letters";`;
    const plan = planTypingSlips(text, { rng: seeded(n + 3), humanize: true, defer: true, budget });
    immediate += plan.immediate.size;
    deferred += plan.deferred.size;
  }
  assert.ok(immediate >= 5 && immediate <= 8, `immediate=${immediate}`);
  assert.ok(deferred >= 1 && deferred <= 2, `deferred=${deferred}`);
});

test("twenty lines plan one syntax fault, forty plan two", () => {
  const line = "const value = call(left, right);";
  const twenty = Array.from({ length: 20 }, () => line).join("\n");
  const forty = Array.from({ length: 40 }, () => line).join("\n");
  const one = planSyntaxFaults(twenty, { rng: seeded(2), humanize: true, defer: true, budget: { syntax: 0 } });
  const two = planSyntaxFaults(forty, { rng: seeded(2), humanize: true, defer: true, budget: { syntax: 0 } });
  assert.equal(one.size, 1);
  assert.equal(two.size, 2);
  for (const fault of one.values()) {
    assert.ok((fault.wrong === ":" && fault.right === ";") || (fault.wrong === ";" && fault.right === ","));
  }
});

test("syntax faults add up across short chunks and stay out of strings", () => {
  const budget = { syntax: 0 };
  let placed = 0;
  for (let n = 0; n < 4; n++) {
    const text = `const piece${n} = call(a, b);\nconst note${n} = "a, b;";`;
    const plan = planSyntaxFaults(text, { rng: seeded(8 + n), humanize: true, defer: true, budget });
    placed += plan.size;
    for (const index of plan.keys()) {
      assert.ok(index < text.indexOf('"'), "fault landed inside the string");
    }
  }
  assert.equal(placed, 0, "eight lines are not yet twenty");
  const rest = Array.from({ length: 12 }, (_, n) => `const more${n} = call(a, b);`).join("\n");
  placed += planSyntaxFaults(rest, { rng: seeded(1), humanize: true, defer: true, budget }).size;
  assert.equal(placed, 1);
});

test("syntax faults are not planned when they will not be reviewed", () => {
  const text = Array.from({ length: 20 }, () => "const value = call(left, right);").join("\n");
  const plan = planSyntaxFaults(text, { rng: seeded(1), humanize: true, defer: false, budget: { syntax: 0 } });
  assert.equal(plan.size, 0);
});

test("planning is off when humanize is off", () => {
  const plan = planTypingSlips("const value = \"sample text\";\nconst other = \"more\";", {
    rng: seeded(1),
    humanize: false,
    defer: true,
    budget: { immediate: 0, deferred: 0 },
  });
  assert.equal(plan.immediate.size, 0);
  assert.equal(plan.deferred.size, 0);
});

test("adjacentKey returns a same-row neighbour and keeps case", () => {
  const rng = seeded(10);
  for (let i = 0; i < 50; i++) {
    assert.ok(["s", "f"].includes(adjacentKey("d", rng)));
    assert.ok(["S", "F"].includes(adjacentKey("D", rng)));
  }
  assert.equal(adjacentKey("q", rng), "w"); // row edge: only one neighbour
  assert.equal(adjacentKey("m", rng), "n");
  assert.equal(adjacentKey("7", rng), "7"); // non-letters unchanged
  assert.equal(adjacentKey("{", rng), "{");
});

test("finger map covers letters, digits, and shifted symbols", () => {
  for (const ch of "abcdefghijklmnopqrstuvwxyz0123456789") assert.ok(fingerOf(ch) >= 0, ch);
  assert.equal(fingerOf("A"), fingerOf("a"));
  assert.equal(fingerOf("!"), fingerOf("1"));
  assert.equal(fingerOf("{"), fingerOf("["));
  assert.equal(fingerOf(" "), -1);
});
