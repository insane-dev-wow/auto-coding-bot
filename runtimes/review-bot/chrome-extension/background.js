/*
 * Connects to review-bot over localhost WebSocket and relays read requests
 * to the active tab's content script.
 */
const WS_URL = "ws://127.0.0.1:8791";
let socket = null;
let reconnectTimer = null;

function connect() {
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }
  try {
    socket = new WebSocket(WS_URL);
  } catch (_) {
    scheduleReconnect();
    return;
  }

  socket.addEventListener("open", () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  });

  socket.addEventListener("close", () => scheduleReconnect());
  socket.addEventListener("error", () => {
    try { socket.close(); } catch (_) { /* ignore */ }
  });

  socket.addEventListener("message", async (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch (_) {
      return;
    }
    const reply = { id: msg.id, type: msg.type };
    try {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!tab || tab.id == null) throw new Error("no active tab");
      const response = await chrome.tabs.sendMessage(tab.id, {
        type: msg.type,
        payload: msg.payload || {},
      });
      if (!response || !response.ok) throw new Error((response && response.error) || "content script failed");
      reply.payload = response.payload;
    } catch (err) {
      reply.error = String(err && err.message ? err.message : err);
    }
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(reply));
    }
  });
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, 2000);
}

chrome.runtime.onInstalled.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
connect();
