/*
 * Content script: eyes only. Never moves the cursor or edits the page.
 */
(function () {
  const adapters = globalThis.RemoteTypistAdapters;
  if (!adapters) return;

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;
    try {
      if (msg.type === "readVisible") {
        sendResponse({ ok: true, payload: adapters.detect() });
      } else if (msg.type === "readSelection") {
        sendResponse({ ok: true, payload: adapters.readSelection() });
      } else if (msg.type === "scrollLineIntoView") {
        sendResponse({ ok: true, payload: adapters.scrollLineIntoView(msg.payload && msg.payload.line) });
      } else {
        sendResponse({ ok: false, error: "unknown type" });
      }
    } catch (err) {
      sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
    }
    return true;
  });
})();
