/*
 * pad-live-coding: execute code-generator steps by focusing the open pad
 * editor and typing with real OS keys (human-input).
 */
const HumanInput = require("@remote-typist/human-input");
const { clampPlanSteps } = require("@remote-typist/code-generator");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {{
 *   plan: object,
 *   bus: (event: object) => void,
 *   bridge: { readVisible: Function },
 *   humanInput?: object,
 *   chromeOffset?: { x: number, y: number },
 *   shouldStop?: () => boolean,
 * }} args
 */
async function runPadLiveCoding(args) {
  const {
    plan,
    bus,
    bridge,
    humanInput,
    chromeOffset = { x: 0, y: 88 },
    shouldStop = () => false,
  } = args;

  const clamped = clampPlanSteps({ ...plan, steps: [...(plan.steps || [])] }, []);
  const input = humanInput || new HumanInput({ target: "browser" });
  const owns = !humanInput;
  if (owns) {
    const ready = await input.start();
    if (!ready) {
      const info = input.unavailable || HumanInput.describeInputUnavailable(process.platform, process.env);
      bus({ type: "error", message: `OS input unavailable: ${info.reason}` });
      bus({ type: "job.done", status: "failed", summary: info.note });
      return { ok: false };
    }
  } else {
    input.setTarget("browser");
  }

  try {
    await input.focus();
    let snapshot;
    try {
      snapshot = await bridge.readVisible();
    } catch (err) {
      bus({ type: "error", message: String(err.message || err) });
      bus({ type: "job.done", status: "failed", summary: "Could not read pad editor" });
      return { ok: false };
    }
    if (!snapshot || snapshot.error === "no_editor_adapter" || !(snapshot.lines || []).length) {
      bus({
        type: "error",
        message: "No pad editor adapter could read line positions (tried Monaco, CodeMirror, Ace).",
      });
      bus({ type: "job.done", status: "failed", summary: "pad editor unavailable" });
      return { ok: false };
    }

    const first = snapshot.lines[0];
    const rect = await input.windowRect({ fresh: true });
    if (!rect) {
      bus({ type: "error", message: "Browser window rect is empty; refusing to aim." });
      bus({ type: "job.done", status: "failed", summary: "no browser window" });
      return { ok: false };
    }
    const focusPoint = input.pageToScreen(
      { x: Number(first.left || 80), y: Number(first.top || 120) },
      rect,
      chromeOffset
    );
    if (focusPoint) {
      await input.moveTo(focusPoint.x, focusPoint.y);
      await input.click();
      await sleep(80);
    }

    bus({
      type: "plan",
      thinking: plan.commentary || "",
      steps: clamped.steps.length,
      done: !!plan.done,
      surface: "pad-editor",
    });

    for (const step of clamped.steps) {
      if (shouldStop()) break;
      bus({
        type: "typing.start",
        file: "pad-editor",
        reason: step.reason || "",
        chars: String(step.text || "").length,
      });
      const text = String(step.text || "");
      for (const ch of text) {
        if (shouldStop()) break;
        await input.typeChar(ch);
        await sleep(12);
      }
      bus({ type: "typing.end", file: "pad-editor" });
    }

    bus({
      type: "job.done",
      status: "success",
      summary: plan.finalMessage || "Pad live coding finished.",
    });
    return { ok: true };
  } finally {
    if (owns) input.stop();
  }
}

module.exports = { runPadLiveCoding };
