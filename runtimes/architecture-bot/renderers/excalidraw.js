/*
 * STEP 4B — Excalidraw whiteboard for live interview drawing practice.
 * Opens https://excalidraw.com/ and can download a .excalidraw scene with labeled boxes.
 */

const EXCALIDRAW_URL = "https://excalidraw.com/";

function boxElement(id, x, y, width, height, label) {
  return {
    id: `rect-${id}`,
    type: "rectangle",
    x,
    y,
    width,
    height,
    angle: 0,
    strokeColor: "#1e1e1e",
    backgroundColor: "#a5d8ff",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roughness: 1,
    opacity: 100,
    groupIds: [],
    roundness: { type: 3 },
    seed: id * 97,
    versionNonce: id * 13,
    isDeleted: false,
    boundElements: [{ id: `text-${id}`, type: "text" }],
    updated: 1,
    link: null,
    locked: false,
  };
}

function textElement(id, x, y, width, height, label) {
  return {
    id: `text-${id}`,
    type: "text",
    x: x + 12,
    y: y + height / 2 - 12,
    width: width - 24,
    height: 24,
    angle: 0,
    strokeColor: "#1e1e1e",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 1,
    strokeStyle: "solid",
    roughness: 0,
    opacity: 100,
    groupIds: [],
    roundness: null,
    seed: id * 91,
    versionNonce: id * 17,
    isDeleted: false,
    boundElements: null,
    updated: 1,
    link: null,
    locked: false,
    text: label,
    fontSize: 18,
    fontFamily: 1,
    textAlign: "center",
    verticalAlign: "middle",
    containerId: `rect-${id}`,
    originalText: label,
    lineHeight: 1.25,
  };
}

/**
 * Build a simple Excalidraw scene from whiteboard box labels.
 * @param {string[]|object} architecture labels or package with whiteboardBoxes
 */
async function toExcalidraw(architecture) {
  const boxes = Array.isArray(architecture)
    ? architecture
    : (architecture && architecture.whiteboardBoxes) || [];
  const labels = (boxes || []).map((x) => String(x || "").trim()).filter(Boolean).slice(0, 12);

  const elements = [];
  const cols = 3;
  const boxW = 200;
  const boxH = 72;
  const gapX = 40;
  const gapY = 36;
  const originX = 80;
  const originY = 80;

  labels.forEach((label, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const x = originX + col * (boxW + gapX);
    const y = originY + row * (boxH + gapY);
    const id = index + 1;
    elements.push(boxElement(id, x, y, boxW, boxH, label));
    elements.push(textElement(id, x, y, boxW, boxH, label));
  });

  const scene = {
    type: "excalidraw",
    version: 2,
    source: EXCALIDRAW_URL,
    elements,
    appState: {
      viewBackgroundColor: "#ffffff",
      gridSize: null,
    },
    files: {},
  };

  return {
    implemented: true,
    openUrl: EXCALIDRAW_URL,
    fileName: "architecture-whiteboard.excalidraw",
    scene,
    mimeType: "application/json",
  };
}

module.exports = {
  EXCALIDRAW_URL,
  toExcalidraw,
};
