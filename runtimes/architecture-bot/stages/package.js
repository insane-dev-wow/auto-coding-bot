/*
 * STEP 5 — Assemble the 1–17 interview package from prior stages.
 */
const { emptyPackage, DELIVERABLES } = require("../deliverables");

function assemblePackage(parts = {}) {
  const pack = emptyPackage();
  for (const item of DELIVERABLES) {
    if (parts[item.key] != null) pack[item.key] = parts[item.key];
  }
  if (Array.isArray(parts.narrationBeats)) pack.narrationBeats = parts.narrationBeats;
  if (Array.isArray(parts.whiteboardBoxes)) pack.whiteboardBoxes = parts.whiteboardBoxes;
  return pack;
}

module.exports = { assemblePackage };
