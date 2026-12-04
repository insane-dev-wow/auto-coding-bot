/*
 * STEP 4A — PlantUML encode + view URLs for professional tools and the operator UI.
 *
 * You can:
 *   - open svgUrl / pngUrl in the browser (PlantUML server render)
 *   - open umlUrl in the PlantUML online editor
 *   - download source as a .puml file into VS Code / IntelliJ PlantUML plugins
 *
 * Encoding follows the PlantUML public URL scheme (deflate-raw + custom base64).
 */
const zlib = require("zlib");

const DEFAULT_SERVER = "https://www.plantuml.com/plantuml";

function encode6bit(b) {
  if (b < 10) return String.fromCharCode(48 + b);
  b -= 10;
  if (b < 26) return String.fromCharCode(65 + b);
  b -= 26;
  if (b < 26) return String.fromCharCode(97 + b);
  b -= 26;
  if (b === 0) return "-";
  if (b === 1) return "_";
  return "?";
}

function append3bytes(b1, b2, b3) {
  const c1 = b1 >> 2;
  const c2 = ((b1 & 0x3) << 4) | (b2 >> 4);
  const c3 = ((b2 & 0xf) << 2) | (b3 >> 6);
  const c4 = b3 & 0x3f;
  return (
    encode6bit(c1 & 0x3f) +
    encode6bit(c2 & 0x3f) +
    encode6bit(c3 & 0x3f) +
    encode6bit(c4 & 0x3f)
  );
}

function encode64(data) {
  let r = "";
  for (let i = 0; i < data.length; i += 3) {
    if (i + 2 === data.length) r += append3bytes(data[i], data[i + 1], 0);
    else if (i + 1 === data.length) r += append3bytes(data[i], 0, 0);
    else r += append3bytes(data[i], data[i + 1], data[i + 2]);
  }
  return r;
}

/** Ensure @startuml / @enduml so renderers accept the snippet. */
function normalizePlantumlSource(source) {
  let text = String(source || "").trim();
  if (!text) return "";
  if (!/@startuml/i.test(text)) text = `@startuml\n${text}\n@enduml`;
  return text;
}

function encodePlantuml(source) {
  const text = normalizePlantumlSource(source);
  if (!text) throw new Error("PlantUML source is empty");
  const compressed = zlib.deflateRawSync(Buffer.from(text, "utf8"), { level: 9 });
  return encode64(compressed);
}

/**
 * Build URLs a human can open in a browser or PlantUML tool.
 * @param {string} source
 * @param {{ server?: string }} [options]
 */
function plantumlViewLinks(source, options = {}) {
  const server = String(options.server || DEFAULT_SERVER).replace(/\/$/, "");
  const text = normalizePlantumlSource(source);
  const encoded = encodePlantuml(text);
  return {
    implemented: true,
    source: text,
    encoded,
    svgUrl: `${server}/svg/${encoded}`,
    pngUrl: `${server}/png/${encoded}`,
    umlUrl: `${server}/uml/${encoded}`,
    /** Open this to edit in the official PlantUML web UI. */
    editUrl: `${server}/uml/${encoded}`,
  };
}

/**
 * @param {string} source
 * @param {{ server?: string, format?: "svg"|"png" }} [options]
 */
async function renderPlantuml(source, options = {}) {
  const links = plantumlViewLinks(source, options);
  const format = options.format === "png" ? "png" : "svg";
  return {
    ...links,
    format,
    url: format === "png" ? links.pngUrl : links.svgUrl,
    bytes: null,
  };
}

/** Small sample so the operator UI can show a real diagram immediately. */
const SAMPLE_HIGH_LEVEL = `@startuml
title URL Shortener — High-Level Architecture
skinparam componentStyle rectangle
actor Client
cloud CDN
rectangle "API Gateway" as GW
rectangle "Shorten Service" as SS
rectangle "Redirect Service" as RS
database "URL Store\\n(Primary)" as DB
database "Cache\\n(Redis)" as Cache

Client --> CDN
CDN --> GW
GW --> SS : POST /shorten
GW --> RS : GET /{code}
SS --> DB : write
SS --> Cache : warm
RS --> Cache : lookup
RS --> DB : miss
@enduml`;

module.exports = {
  DEFAULT_SERVER,
  normalizePlantumlSource,
  encodePlantuml,
  plantumlViewLinks,
  renderPlantuml,
  SAMPLE_HIGH_LEVEL,
};
