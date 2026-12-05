/*
 * Whiteboard renderer interface — add tools without touching the pipeline.
 *
 * Each renderer: { id, title, render(scene, pack) → tool-specific payload }
 */
const { toExcalidraw } = require("./excalidraw");
const { buildWhiteboardScene } = require("./whiteboard-layout");

const RENDERERS = Object.freeze({
  excalidraw: {
    id: "excalidraw",
    title: "Excalidraw",
    async render(scene, pack) {
      // Existing Excalidraw helper still accepts the package; scene is the
      // neutral source of truth for future tools.
      const fromPack = await toExcalidraw(pack);
      return {
        tool: "excalidraw",
        scene,
        ...fromPack,
      };
    },
  },
});

function listWhiteboardRenderers() {
  return Object.values(RENDERERS).map(({ id, title }) => ({ id, title }));
}

function getWhiteboardRenderer(id = "excalidraw") {
  return RENDERERS[id] || RENDERERS.excalidraw;
}

async function renderWhiteboard(pack, rendererId = "excalidraw") {
  const scene = buildWhiteboardScene(pack);
  const renderer = getWhiteboardRenderer(rendererId);
  return renderer.render(scene, pack);
}

module.exports = {
  RENDERERS,
  listWhiteboardRenderers,
  getWhiteboardRenderer,
  renderWhiteboard,
  buildWhiteboardScene,
};
