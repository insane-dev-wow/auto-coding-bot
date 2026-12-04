/*
 * Typing rhythm model (no VS Code dependency, unit-testable).
 *
 * Produces the time between two consecutive keystrokes. Instead of a fixed
 * per-character interval it models what makes real typing uneven:
 *
 *   - which fingers and hands the two keys use (alternating hands is quick,
 *     the same finger on two different keys is slow, frequent letter pairs
 *     are quick),
 *   - Shift for capitals and symbols, digits and punctuation costing more,
 *   - log-normal jitter on every interval plus a slow drift in overall pace,
 *   - a pause of several times the base at a new line, and about as often
 *     at a word boundary in the middle of a line, plus an occasional stop
 *     to think.
 *
 * No gap is shorter than about 80% of the base delay. Easy pairs and
 * indentation used to fall to a fraction of the base and land two characters
 * in one screen update.
 *
 * Every interval scales with the base delay, so the operator's speed control
 * moves the whole rhythm, pauses included.
 */

const SHIFTED = {
  "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8",
  "(": "9", ")": "0", "_": "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";",
  "\"": "'", "<": ",", ">": ".", "?": "/", "~": "`",
};

// QWERTY touch-typing fingers, left pinky (0) to right pinky (7).
const FINGER_KEYS = ["`1qaz", "2wsx", "3edc", "45rtfgvb", "67yuhjnm", "8ik,", "9ol.", "0p;/-=[]'\\"];
const FINGER = {};
FINGER_KEYS.forEach((keys, finger) => {
  for (const key of keys) FINGER[key] = finger;
});

const LETTER_ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];

const COMMON_BIGRAMS = new Set((
  "th he in er an re on at en nd ti es or te of ed is it al ar st to nt ng se ha as ou io le ve co me de hi ri ro ic ne ea ra ce"
).split(" "));

function baseKey(ch) {
  const lower = String(ch).toLowerCase();
  return SHIFTED[lower] || lower;
}

function needsShift(ch) {
  return /[A-Z]/.test(ch) || Object.prototype.hasOwnProperty.call(SHIFTED, ch);
}

function fingerOf(ch) {
  const finger = FINGER[baseKey(ch)];
  return finger === undefined ? -1 : finger;
}

function isLetter(ch) {
  return /^[a-z]$/i.test(ch || "");
}

function isIndent(ch) {
  return ch === " " || ch === "\t";
}

/** The key next to `ch` on the same keyboard row, keeping its case. Non-letters come back unchanged. */
function adjacentKey(ch, rng = Math.random) {
  const lower = String(ch).toLowerCase();
  for (const row of LETTER_ROWS) {
    const index = row.indexOf(lower);
    if (index < 0) continue;
    const options = [];
    if (index > 0) options.push(row[index - 1]);
    if (index < row.length - 1) options.push(row[index + 1]);
    const pick = options[Math.min(options.length - 1, Math.floor(rng() * options.length))];
    return ch === lower ? pick : pick.toUpperCase();
  }
  return ch;
}

/** How demanding a single key is, relative to a plain lowercase letter. */
function keyCost(ch) {
  if (ch === "\n") return 1.5;
  if (ch === " ") return 0.85;
  if (ch === "\t") return 0.8;
  if (ch === "\b") return 0.7;
  if (/[A-Z]/.test(ch)) return 1.25;
  if (Object.prototype.hasOwnProperty.call(SHIFTED, ch)) return 1.4;
  if (/\d/.test(ch)) return 1.15;
  if (isLetter(ch)) return 1;
  return 1.1; // unshifted punctuation
}

class TypingRhythm {
  constructor(baseMs, humanize = true, rng = Math.random) {
    this.base = Math.max(1, Number(baseMs) || 18);
    this.humanize = humanize !== false;
    this.rng = rng;
    this.drift = 0; // slow wander in overall pace
    this.inIndent = false; // inside the leading whitespace of a line
    this.afterBlank = false; // the line being started follows a blank line
    this.prev = "";
  }

  /** Follow a live speed change without resetting the rhythm state. */
  setBase(baseMs) {
    this.base = Math.max(1, Number(baseMs) || 18);
  }

  between(min, max) {
    return min + this.rng() * (max - min);
  }

  /** Standard normal sample (Box–Muller). */
  gauss() {
    const u = Math.max(this.rng(), 1e-9);
    const v = this.rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /** Relative cost of moving from key `a` to key `b`. */
  transition(a, b) {
    if (a === b) return 0.78; // double tap of the same key
    let factor = 1;
    const fa = fingerOf(a);
    const fb = fingerOf(b);
    if (fa >= 0 && fb >= 0) {
      if ((fa < 4) !== (fb < 4)) factor *= 0.88; // hands alternate
      else if (fa === fb) factor *= 1.65; // same finger has to travel; stays slower after the 80% floor
    }
    if (COMMON_BIGRAMS.has((a + b).toLowerCase())) factor *= 0.85;
    if (needsShift(b) && !needsShift(a)) factor *= 1.1; // reaching for Shift
    return factor;
  }

  /**
   * Milliseconds to wait after typing `ch` before typing `next`.
   * `next` may be omitted at the end of the text.
   */
  delayFor(ch, next) {
    ch = String(ch == null ? "" : ch);
    const hasNext = typeof next === "string" && next !== "";

    if (!this.humanize) {
      return Math.max(1, Math.round(this.base * keyCost(ch) * this.between(0.85, 1.15)));
    }

    // Track where we are in the line.
    const wasInIndent = this.inIndent;
    if (ch === "\n") this.inIndent = true;
    else if (!(this.inIndent && isIndent(ch))) this.inIndent = false;
    // A blank line just passed: remembered through the next line's indentation.
    if (ch === "\n") this.afterBlank = this.prev === "\n";
    else if (!isIndent(ch)) this.afterBlank = false;
    const blankLineBefore = this.afterBlank;
    this.prev = ch;

    if (ch === "\b") {
      return this.clampGap(this.base * this.between(0.5, 0.9));
    }

    // Leading whitespace has no hesitation. The floor still keeps each space visible.
    if (this.inIndent && hasNext && isIndent(next)) {
      return this.clampGap(this.base * this.between(0.22, 0.4));
    }

    this.drift = this.drift * 0.94 + this.gauss() * 0.06;
    const pace = Math.exp(this.drift);
    const noise = Math.min(2.6, Math.max(0.45, Math.exp(this.gauss() * 0.25)));
    const target = hasNext ? next : ch;
    let factor = keyCost(target);
    if (hasNext) factor *= this.transition(ch, next);
    let delay = this.base * factor * pace * noise;

    if (hasNext) {
      const lineStart = (ch === "\n" || (wasInIndent && isIndent(ch))) && !isIndent(next) && next !== "\n";
      const wordStart = ch === " " && !wasInIndent && /[\w$]/.test(next);
      if (lineStart) {
        // Settling on what the next line says; longer after a blank line (new block).
        if (blankLineBefore && this.rng() < 0.85) delay += this.base * this.between(8, 20);
        else if (this.rng() < 0.7) delay += this.base * this.between(3, 9);
      } else if (wordStart && this.rng() < 0.7) {
        // Same order of pause as a new line, about as often, in the middle of a line.
        delay += this.base * this.between(3, 9);
      } else if (/[;{}),:]/.test(ch) && (next === " " || next === "\n") && this.rng() < 0.3) {
        delay += this.base * this.between(1, 3);
      }
      if ((lineStart || wordStart) && this.rng() < 0.03) {
        delay += this.base * this.between(12, 40); // stops to think
      }
    }

    return this.clampGap(delay);
  }

  /** Shortest visible gap: about 80% of the base, so one character lands before the next. */
  clampGap(delay) {
    return Math.max(1, Math.round(Math.max(this.base * 0.8, delay)));
  }

  /** Whether typing `ch` (after `prev`) lands on a neighbouring key this time. Mid-word letters only. */
  shouldSlip(ch, prev) {
    if (!this.humanize) return false;
    if (!isLetter(ch) || !isLetter(prev)) return false;
    return this.rng() < 0.012;
  }

  /** How long a slip goes unnoticed before the backspacing starts. */
  noticeDelay() {
    return Math.max(1, Math.round(this.base * this.between(1.5, 4.5)));
  }
}

/**
 * Choose where this stretch of typing misses a key.
 *
 * Immediate slips (caught and backspaced at once): 5 or 6 per 10 lines that
 * contain a mid-word letter. Deferred slips (left in the file until the
 * read-back before build/test): about 1 per 10 of those lines.
 *
 * `options.budget` carries the fractional remainder across chunks of one job,
 * so small outline sections still add up to the same rate. `options.defer`
 * must be true to leave any slip uncorrected.
 */
function planTypingSlips(text, options = {}) {
  const immediate = new Set();
  const deferred = new Set();
  if (options.humanize === false) return { immediate, deferred };
  const rng = options.rng || Math.random;
  const textStr = String(text == null ? "" : text);
  const candidates = [];
  let letterLines = 0;
  let lineHas = false;
  for (let i = 1; i < textStr.length; i++) {
    const ch = textStr[i];
    if (ch === "\n") {
      if (lineHas) letterLines++;
      lineHas = false;
      continue;
    }
    if (!isLetter(ch) || !isLetter(textStr[i - 1])) continue;
    lineHas = true;
    if (adjacentKey(ch, rng) !== ch) candidates.push(i);
  }
  if (lineHas) letterLines++;
  if (!candidates.length || !letterLines) return { immediate, deferred };

  const budget = options.budget || { immediate: 0, deferred: 0 };
  const perLine = rng() < 0.5 ? 0.5 : 0.6; // 5 or 6 per 10 lines
  budget.immediate += letterLines * perLine;
  if (options.defer) budget.deferred += letterLines * 0.1;
  let immediateCount = Math.floor(budget.immediate);
  let deferredCount = options.defer ? Math.floor(budget.deferred) : 0;
  budget.immediate -= immediateCount;
  budget.deferred -= deferredCount;
  // A block of 10+ lines must not fall short of the floor just because of rounding.
  if (letterLines >= 10) {
    const tens = Math.floor(letterLines / 10);
    immediateCount = Math.max(immediateCount, tens * 5);
    if (options.defer) deferredCount = Math.max(deferredCount, tens);
  }

  const pool = candidates.slice();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const swap = pool[i];
    pool[i] = pool[j];
    pool[j] = swap;
  }
  const used = new Set();
  const take = (n) => {
    const out = [];
    const accept = (minGap) => {
      for (const index of pool) {
        if (out.length >= n) return;
        if (used.has(index)) continue;
        if (minGap && [...used].some((other) => Math.abs(other - index) < minGap)) continue;
        used.add(index);
        out.push(index);
      }
    };
    accept(4);
    accept(0);
    return out;
  };
  for (const index of take(deferredCount)) deferred.add(index);
  for (const index of take(immediateCount)) immediate.add(index);
  return { immediate, deferred };
}

const SYNTAX_SWAP = { ";": ":", ",": ";" };

/**
 * One syntax fault per 20 lines: one punctuation mark swapped for another
 * (`;`→`:`, `,`→`;`). Same length, so the later read-back can select that
 * character and type the original. Strings and brackets are left alone.
 * `options.budget.syntax` carries the remainder across chunks. Nothing is
 * planned unless `options.defer` is set — a fault must be fixed before build.
 */
function planSyntaxFaults(text, options = {}) {
  const planned = new Map();
  if (options.humanize === false || !options.defer) return planned;
  const rng = options.rng || Math.random;
  const textStr = String(text == null ? "" : text);
  const candidates = [];
  let quote = null;
  let escape = false;
  let lines = 0;
  for (let i = 0; i < textStr.length; i++) {
    const ch = textStr[i];
    if (ch === "\n") lines++;
    if (quote) {
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === "\\") {
        escape = true;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "\"" || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (SYNTAX_SWAP[ch]) candidates.push({ index: i, right: ch, wrong: SYNTAX_SWAP[ch] });
  }
  if (textStr.length && !textStr.endsWith("\n")) lines++;
  if (!candidates.length || !lines) return planned;

  const budget = options.budget || { syntax: 0 };
  budget.syntax = (budget.syntax || 0) + lines / 20;
  let count = Math.floor(budget.syntax);
  budget.syntax -= count;
  if (lines >= 20) count = Math.max(count, Math.floor(lines / 20));

  const pool = candidates.slice();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const swap = pool[i];
    pool[i] = pool[j];
    pool[j] = swap;
  }
  const used = [];
  for (const item of pool) {
    if (planned.size >= count) break;
    if (used.some((index) => Math.abs(index - item.index) < 8)) continue;
    used.push(item.index);
    planned.set(item.index, { wrong: item.wrong, right: item.right });
  }
  budget.syntax += count - planned.size;
  return planned;
}

module.exports = { TypingRhythm, adjacentKey, keyCost, fingerOf, needsShift, planTypingSlips, planSyntaxFaults };
