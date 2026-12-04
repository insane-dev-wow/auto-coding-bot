/*
 * STEP 3A — UML sources already come from analyze(); this stage attaches view links.
 */
const { plantumlViewLinks } = require("../renderers/plantuml");

const UML_KEYS = [
  { key: "umlHighLevel", title: "High-level" },
  { key: "umlSequence", title: "Sequence" },
  { key: "umlEr", title: "ER" },
  { key: "umlDeployment", title: "Deployment" },
];

function attachUmlViews(pack) {
  const diagrams = [];
  for (const item of UML_KEYS) {
    const source = pack && pack[item.key];
    if (!source || typeof source !== "string" || !source.trim()) continue;
    try {
      const links = plantumlViewLinks(source);
      diagrams.push({
        key: item.key,
        title: item.title,
        ...links,
      });
    } catch (_) {
      diagrams.push({
        key: item.key,
        title: item.title,
        source,
        implemented: false,
        error: "could not encode PlantUML",
      });
    }
  }
  return diagrams;
}

async function generateUml(ctx) {
  return attachUmlViews(ctx.package);
}

module.exports = { generateUml, attachUmlViews, UML_KEYS };
