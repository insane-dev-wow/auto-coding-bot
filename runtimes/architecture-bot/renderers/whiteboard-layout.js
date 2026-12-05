/*
 * Tool-neutral whiteboard layout: boxes, arrows, labels.
 * Renderers convert this scene without the pipeline knowing about Excalidraw/etc.
 */

/**
 * @typedef {{ id: string, label: string, x: number, y: number, w: number, h: number }} WhiteboardBox
 * @typedef {{ from: string, to: string, label?: string }} WhiteboardArrow
 * @typedef {{ boxes: WhiteboardBox[], arrows: WhiteboardArrow[], labels: { id: string, text: string, x: number, y: number }[] }} WhiteboardScene
 */

/**
 * Build a neutral scene from package.whiteboardBoxes (and optional overview).
 * @returns {WhiteboardScene}
 */
function buildWhiteboardScene(pack) {
  const names = Array.isArray(pack && pack.whiteboardBoxes)
    ? pack.whiteboardBoxes.map((x) => String(x || "").trim()).filter(Boolean)
    : [];
  const boxes = names.map((label, i) => {
    const col = i % 3;
    const row = Math.floor(i / 3);
    return {
      id: `box-${i + 1}`,
      label,
      x: 80 + col * 260,
      y: 80 + row * 160,
      w: 200,
      h: 90,
    };
  });
  const arrows = [];
  for (let i = 0; i < boxes.length - 1; i++) {
    arrows.push({ from: boxes[i].id, to: boxes[i + 1].id, label: "" });
  }
  const labels = boxes.map((box) => ({
    id: `label-${box.id}`,
    text: box.label,
    x: box.x + 12,
    y: box.y + 32,
  }));
  return { boxes, arrows, labels };
}

module.exports = { buildWhiteboardScene };
