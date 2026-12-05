/*
 * WebSocket bridge to the Chrome extension (eyes only — no mouse from the page).
 *
 * Why WebSocket instead of native messaging:
 * - No native-host manifest registration on the friend PC
 * - Works with an unpacked extension talking to ws://127.0.0.1
 * - Same localhost trust model as the job HTTP API
 */
const { WebSocketServer } = require("ws");

function createExtensionBridge(options = {}) {
  const port = Number(options.port || 8791);
  const host = options.host || "127.0.0.1";
  let wss = null;
  let client = null;
  let reqId = 0;
  const pending = new Map();
  let lastSnapshot = null;

  function start() {
    if (wss) return Promise.resolve({ port, host });
    return new Promise((resolve, reject) => {
      wss = new WebSocketServer({ host, port });
      wss.on("connection", (ws) => {
        client = ws;
        ws.on("message", (raw) => {
          let msg;
          try {
            msg = JSON.parse(String(raw));
          } catch (_) {
            return;
          }
          if (msg.type === "snapshot") {
            lastSnapshot = msg.payload || null;
          }
          if (msg.id && pending.has(msg.id)) {
            const wait = pending.get(msg.id);
            pending.delete(msg.id);
            clearTimeout(wait.timer);
            if (msg.error) wait.reject(new Error(msg.error));
            else wait.resolve(msg.payload);
          }
        });
        ws.on("close", () => {
          if (client === ws) client = null;
        });
      });
      wss.on("listening", () => resolve({ port, host }));
      wss.on("error", reject);
    });
  }

  function stop() {
    for (const [, wait] of pending) {
      clearTimeout(wait.timer);
      wait.reject(new Error("extension bridge stopped"));
    }
    pending.clear();
    if (wss) {
      wss.close();
      wss = null;
    }
    client = null;
  }

  function request(type, payload = {}, timeoutMs = 5000) {
    if (!client || client.readyState !== 1) {
      return Promise.reject(new Error("chrome extension is not connected"));
    }
    const id = `req-${++reqId}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`extension request timeout: ${type}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      client.send(JSON.stringify({ id, type, payload }));
    });
  }

  async function readVisible() {
    const payload = await request("readVisible");
    lastSnapshot = payload;
    return payload;
  }

  async function readSelection() {
    return request("readSelection");
  }

  async function scrollLineIntoView(line) {
    return request("scrollLineIntoView", { line });
  }

  function getLastSnapshot() {
    return lastSnapshot;
  }

  function connected() {
    return Boolean(client && client.readyState === 1);
  }

  return {
    start,
    stop,
    request,
    readVisible,
    readSelection,
    scrollLineIntoView,
    getLastSnapshot,
    connected,
    port,
    host,
  };
}

module.exports = { createExtensionBridge };
