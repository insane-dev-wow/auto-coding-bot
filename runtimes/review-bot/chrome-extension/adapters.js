/*
 * Read-only page adapters. Judgment stays out of adapters.
 * open-tab-host: choose by hostname; unknown hosts try Monaco → CodeMirror → Ace.
 */
(function (root) {
  function lineEntry(line, text, rect) {
    return {
      line,
      text,
      top: rect ? rect.top : null,
      left: rect ? rect.left : null,
      right: rect ? rect.right : null,
      height: rect ? rect.height : null,
    };
  }

  function githubAdapter() {
    const fileName =
      document.querySelector(".final-path")?.textContent?.trim()
      || document.querySelector("[data-path]")?.getAttribute("data-path")
      || document.querySelector(".js-file-header .file-info a")?.textContent?.trim()
      || location.pathname.split("/").pop()
      || "unknown";

    const rows = [
      ...document.querySelectorAll("tr.js-file-line, .js-file-line, td.blob-code-inner, .react-code-text-cell"),
    ];
    const lines = [];
    let lineNo = 0;
    for (const row of rows) {
      const numbered = row.closest("tr")?.querySelector(".blob-num, .js-line-number, [data-line-number]");
      const attr = numbered?.getAttribute("data-line-number") || numbered?.textContent;
      lineNo = Number(attr) || lineNo + 1;
      const text = (row.innerText || row.textContent || "").replace(/\n$/, "");
      const rect = row.getBoundingClientRect();
      lines.push(lineEntry(lineNo, text, rect));
    }

    if (!lines.length) {
      const blob = document.querySelector(".blob-wrapper, .js-blob-code-container, #read-only-cursor-text-area");
      if (blob) {
        const raw = blob.innerText || "";
        raw.split("\n").forEach((text, i) => {
          lines.push(lineEntry(i + 1, text, null));
        });
      }
    }

    return {
      source: "github",
      adapter: "github",
      fileName,
      scrollY: window.scrollY,
      lines,
    };
  }

  function collectMonaco() {
    const lines = [];
    const nodes = document.querySelectorAll(".view-line");
    let line = 1;
    nodes.forEach((node) => {
      const rect = node.getBoundingClientRect();
      lines.push(lineEntry(line++, node.innerText || "", rect));
    });
    return lines.length ? { adapter: "monaco", lines } : null;
  }

  function collectCodeMirror() {
    const lines = [];
    const nodes = document.querySelectorAll(".CodeMirror-line");
    let line = 1;
    nodes.forEach((node) => {
      const rect = node.getBoundingClientRect();
      lines.push(lineEntry(line++, node.innerText || "", rect));
    });
    return lines.length ? { adapter: "codemirror", lines } : null;
  }

  function collectAce() {
    const lines = [];
    const nodes = document.querySelectorAll(".ace_line");
    let line = 1;
    nodes.forEach((node) => {
      const rect = node.getBoundingClientRect();
      lines.push(lineEntry(line++, node.innerText || "", rect));
    });
    return lines.length ? { adapter: "ace", lines } : null;
  }

  function padAdapter() {
    const host = location.hostname;
    const picked = collectMonaco() || collectCodeMirror() || collectAce();
    if (!picked) {
      return {
        source: "pad",
        adapter: "none",
        fileName: "pad-editor",
        scrollY: window.scrollY,
        lines: [],
        error: "no_editor_adapter",
      };
    }
    return {
      source: "pad",
      adapter: picked.adapter,
      host,
      fileName: "pad-editor",
      scrollY: window.scrollY,
      lines: picked.lines,
    };
  }

  function detect() {
    const host = location.hostname;
    if (host === "github.com" || host.endsWith(".github.com")) return githubAdapter();
    return padAdapter();
  }

  function readSelection() {
    const text = String(window.getSelection?.()?.toString() || "");
    return { text };
  }

  function scrollLineIntoView(line) {
    const snapshot = detect();
    const entry = (snapshot.lines || []).find((l) => Number(l.line) === Number(line));
    if (!entry || entry.top == null) return { ok: false };
    window.scrollBy({ top: entry.top - window.innerHeight / 3, behavior: "smooth" });
    return { ok: true };
  }

  root.RemoteTypistAdapters = {
    detect,
    readSelection,
    scrollLineIntoView,
    githubAdapter,
    padAdapter,
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
