/*
 * STEP 5 — Assemble the 1–17 interview package from prior stages.
 */
const { emptyPackage, DELIVERABLES } = require("../deliverables");

function assemblePackage(parts = {}) {
  const pack = emptyPackage();
  for (const item of DELIVERABLES) {
    if (parts[item.key] != null) pack[item.key] = parts[item.key];
  }
  return pack;
}

module.exports = { assemblePackage };
