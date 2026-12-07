(() => {
  const $ = (id) => document.getElementById(id);
  const PROMPT_KEY = "remoteTypist.prompt";
  const SPEED_KEY = "remoteTypist.speed";
  const SCRIPTED_KEY = "remoteTypist.scripted";
  const PAGE_KEY = "remoteTypist.uiPage";

  const PAGE_COPY = {
    vscode: {
      tagline: "Remote senior coding — live on the friend PC",
      title: "Black Rabbit — VS Code bot",
    },
    architecture: {
      tagline: "System design interview — LLM, PlantUML, Excalidraw",
      title: "Black Rabbit — System design",
    },
  };

  const DEFAULT_OPTIONS = {
    typingDelayMs: 96,
    chunkChars: 1,
    humanize: true,
    forceTypoOnce: true,
    requireFailThenPass: true,
    autoSetup: true,
    maxRounds: 5,
  };

  const els = {
    server: $("server"),
    token: $("token"),
    promptText: $("promptText"),
    promptNote: $("promptNote"),
    health: $("health"),
    state: $("state"),
    jobId: $("jobId"),
    feed: $("feed"),
    btnHealth: $("btnHealth"),
    btnLoadExample: $("btnLoadExample"),
    btnSendNow: $("btnSendNow"),
    btnAsk: $("btnAsk"),
    btnStart: $("btnStart"),
    btnPause: $("btnPause"),
    btnResume: $("btnResume"),
    btnCancel: $("btnCancel"),
    btnClear: $("btnClear"),
    btnCopyNarration: $("btnCopyNarration"),
    btnCopySolution: $("btnCopySolution"),
    speedDelay: $("speedDelay"),
    speedChunk: $("speedChunk"),
    speedValue: $("speedValue"),
    speedNote: $("speedNote"),
    optFailFirst: $("optFailFirst"),
    optTypo: $("optTypo"),
    scriptedNote: $("scriptedNote"),
    solutionNote: $("solutionNote"),
    solutionTabs: $("solutionTabs"),
    solutionCode: $("solutionCode"),
    diagramSource: $("diagramSource"),
    diagramNote: $("diagramNote"),
    diagramPreviewWrap: $("diagramPreviewWrap"),
    diagramPreview: $("diagramPreview"),
    diagramToolbar: $("diagramToolbar"),
    diagramZoomLabel: $("diagramZoomLabel"),
    btnZoomOut: $("btnZoomOut"),
    btnZoomFit: $("btnZoomFit"),
    btnZoom100: $("btnZoom100"),
    btnZoomIn: $("btnZoomIn"),
    btnDiagramPreview: $("btnDiagramPreview"),
    btnDiagramOpen: $("btnDiagramOpen"),
    btnDiagramDownload: $("btnDiagramDownload"),
    shell: document.querySelector(".shell"),
    archBaseUrl: $("archBaseUrl"),
    archModel: $("archModel"),
    archCredStatus: $("archCredStatus"),
    archProblem: $("archProblem"),
    archNote: $("archNote"),
    archTabs: $("archTabs"),
    archNarration: $("archNarration"),
    archBeatPanel: $("archBeatPanel"),
    archBeatMeta: $("archBeatMeta"),
    archBeatPhase: $("archBeatPhase"),
    archBeatSpeak: $("archBeatSpeak"),
    archBeatAsk: $("archBeatAsk"),
    archBeatPoint: $("archBeatPoint"),
    btnBeatPrev: $("btnBeatPrev"),
    btnBeatNext: $("btnBeatNext"),
    btnBeatRestart: $("btnBeatRestart"),
    btnArchRun: $("btnArchRun"),
    btnExcalidrawOpen: $("btnExcalidrawOpen"),
    btnExcalidrawDownload: $("btnExcalidrawDownload"),
    diagramKindTabs: $("diagramKindTabs"),
    tagline: $("tagline"),
    metaChip: $("metaChip"),
    navVscode: $("navVscode"),
    navArchitecture: $("navArchitecture"),
    pageVscode: $("pageVscode"),
    pageArchitecture: $("pageArchitecture"),
  };

  let architectureSampleLoaded = false;

  let diagramLinks = null;
  let architectureDiagrams = [];
  let narrationBeats = [];
  let narrationBeatIndex = 0;
  let excalidrawBoard = null;
  /** @type {"fit"|number} */
  let diagramZoom = "fit";

  let jobId = null;
  let running = false;
  let paused = false;
  let abortStream = null;
  let saveTimer = null;
  let speedTimer = null;
  let eventsSeen = 0;
  let lastNarrationText = "";
  let solutionFiles = [];
  let solutionIndex = 0;

  function setState(name) {
    els.state.textContent = name;
    els.state.className = `state-${name}`;
  }

  function showPage(page) {
    const next = page === "architecture" ? "architecture" : "vscode";
    const copy = PAGE_COPY[next];
    els.pageVscode.hidden = next !== "vscode";
    els.pageArchitecture.hidden = next !== "architecture";
    els.navVscode.classList.toggle("active", next === "vscode");
    els.navArchitecture.classList.toggle("active", next === "architecture");
    els.navVscode.setAttribute("aria-current", next === "vscode" ? "page" : "false");
    els.navArchitecture.setAttribute("aria-current", next === "architecture" ? "page" : "false");
    els.metaChip.hidden = next !== "vscode";
    if (els.shell) els.shell.classList.toggle("shell-wide", next === "architecture");
    if (els.tagline) els.tagline.textContent = copy.tagline;
    document.title = copy.title;
    try { localStorage.setItem(PAGE_KEY, next); } catch (_) { /* ignore */ }
    if (location.hash.replace(/^#/, "") !== next) {
      history.replaceState(null, "", `#${next}`);
    }
    if (next === "architecture") {
      loadArchitectureConfig().catch(() => { /* status text already set */ });
      if (!architectureSampleLoaded) {
        architectureSampleLoaded = true;
        loadDiagramSample().catch((err) => {
          if (els.diagramNote) els.diagramNote.textContent = err.message;
        });
      }
    }
  }

  function applyDiagramZoom() {
    const img = els.diagramPreview;
    const stage = els.diagramPreviewWrap;
    if (!img || !stage) return;
    const fit = diagramZoom === "fit";
    stage.classList.toggle("mode-fit", fit);
    img.style.transform = "";
    if (fit) {
      img.style.width = "";
      img.style.height = "";
      img.style.maxWidth = "";
      img.style.maxHeight = "";
      if (els.diagramZoomLabel) els.diagramZoomLabel.textContent = "Fit";
      return;
    }
    const scale = Math.max(0.4, Math.min(3, Number(diagramZoom) || 1));
    diagramZoom = scale;
    const naturalW = img.naturalWidth || 0;
    // Size from intrinsic width so wide/tall UML scrolls inside the stage (X + Y).
    if (naturalW > 0) {
      img.style.width = `${Math.round(naturalW * scale)}px`;
      img.style.height = "auto";
      img.style.maxWidth = "none";
      img.style.maxHeight = "none";
    } else {
      img.style.width = `${Math.round(scale * 100)}%`;
      img.style.height = "auto";
    }
    if (els.diagramZoomLabel) els.diagramZoomLabel.textContent = `${Math.round(scale * 100)}%`;
  }

  function setDiagramZoom(next) {
    diagramZoom = next;
    applyDiagramZoom();
  }

  function pageFromLocation() {
    const hash = (location.hash || "").replace(/^#/, "");
    if (hash === "architecture" || hash === "vscode") return hash;
    try {
      const saved = localStorage.getItem(PAGE_KEY);
      if (saved === "architecture" || saved === "vscode") return saved;
    } catch (_) { /* ignore */ }
    return "vscode";
  }

  function syncButtons() {
    els.btnStart.disabled = running;
    els.btnPause.disabled = !running || paused;
    els.btnResume.disabled = !running || !paused;
    els.btnCancel.disabled = !running;
    els.optFailFirst.disabled = running;
    els.optTypo.disabled = running;
    describeScripted();
    els.promptNote.textContent = running
      ? "Job live — edit the prompt and Send now to steer immediately."
      : "Edit the prompt, then Start (or Send now after a job is running).";
  }

  function toneFor(type) {
    if (type === "job.done" || type === "solution") return "tone-ok";
    if (type === "problem.updated" || type === "prompt.steering" || type === "prompt.applied") return "tone-info";
    if (type === "options.updated") return "tone-info";
    if (type === "options.ignored" || type === "tools.missing" || type === "tools.install.blocked") return "tone-warn";
    if (type.includes("failed") || type === "error" || type === "typing.typo") return "tone-bad";
    if (type === "job.paused" || type === "job.cancel.requested") return "tone-warn";
    if (type.includes("typing") || type.includes("mouse") || type === "save") return "tone-info";
    return "";
  }

  async function copyText(text) {
    const value = String(text || "");
    if (!value) return false;
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch (_) {
      const area = document.createElement("textarea");
      area.value = value;
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    }
  }

  function appendEvent(event) {
    const pair = event.narration || { en: event.type, fr: event.type };
    if (!pair.en && !pair.fr) return;

    lastNarrationText = [pair.en, pair.fr].filter(Boolean).join("\n\n");

    const card = document.createElement("article");
    card.className = `card ${toneFor(event.type || "")}`.trim();
    if (event.type === "job.done" && event.status !== "success") {
      card.className = "card tone-bad";
    }
    const time = (event.at || "").slice(11, 19) || "--:--:--";
    card.innerHTML = `
      <div class="top">
        <span>${time} · ${escapeHtml(event.type || "")}</span>
        <button type="button" class="ghost copy-mini" data-copy="card">Copy</button>
      </div>
      <div class="lines">
        <div class="line en"><span class="lang">EN</span><span>${escapeHtml(pair.en)}</span></div>
        <div class="line fr"><span class="lang">FR</span><span>${escapeHtml(pair.fr)}</span></div>
      </div>
    `;

    const showsOutput = event.type === "build.end" || event.type === "test.end"
      || ((event.type === "setup.end" || event.type === "install.end") && event.exitCode !== 0);
    if (showsOutput && event.output) {
      const extra = document.createElement("pre");
      extra.className = "extra";
      extra.textContent = String(event.output).split("\n").slice(-10).join("\n");
      card.appendChild(extra);
    }

    card.querySelector("[data-copy=card]").addEventListener("click", async () => {
      const ok = await copyText([pair.en, pair.fr].filter(Boolean).join("\n\n"));
      const btn = card.querySelector("[data-copy=card]");
      if (btn) btn.textContent = ok ? "Copied" : "Failed";
      setTimeout(() => { if (btn) btn.textContent = "Copy"; }, 1200);
    });

    els.feed.appendChild(card);
    trimFeed();
  }

  /* ---------------- live narration ---------------- */

  // Spoken steps of the work. Cursor noise and per-keystroke counts stay off the feed.
  const WEIGHT = {
    "job.done": 5, solution: 5, error: 5, "tools.install.blocked": 5, "job.paused": 5, "job.resumed": 5,
    "job.cancel.requested": 5, "prompt.steering": 5, "prompt.applied": 5,
    "question.received": 5, answer: 5, "answer.highlight": 5, "answer.failed": 5,

    "job.started": 4, "explore.scan": 4, planning: 4, "round.start": 4, plan: 4, narrate: 4, "file.open": 4,
    "typing.section": 4, "review.start": 4, "review.held": 4, "review.done": 4, "setup.start": 4, "build.start": 4,
    "build.end": 4, "test.start": 4, "test.end": 4, "round.failed": 4, "setup.recovery": 4,
    "tools.missing": 4, "tools.install.done": 4, "problem.updated": 4, "options.ignored": 4,
    "serve.started": 4, "serve.failed": 4, "diagnostic.look": 4,

    "file.create.start": 3, "file.create.naming": 3, "folder.create.naming": 3, "folder.create.done": 3,
    "file.create.retry": 3, "file.create.fallback": 3, "file.backup": 3, "file.backup.failed": 3,
    "review.fix": 3, "setup.end": 3, "setup.skip": 3, "build.skip": 3, "test.skip": 3,
    "install.start": 3, "install.end": 3, "options.updated": 3, "demo.notice": 3,
    "typing.delete": 3, "typing.undo": 3,
    "human.input.ready": 3, "human.input.unavailable": 3,
    "typing.syntax": 3,
    "typing.typo": 2, "typing.typo.fixed": 2,

    "mouse.move": 0, "mouse.click": 0, "mouse.drag": 0, "mouse.scroll": 0, "mouse.decision": 0, "mouse.idle": 0,
    "mouse.miss": 0, "typing.key.missed": 0,
    "typing.progress": 0, "typing.reconciled": 0, save: 0, "options.applied": 0,
    "file.create.done": 0, "file.initial": 0, "answer.done": 0,
  };
  const weightOf = (event) => (event.type in WEIGHT ? WEIGHT[event.type] : 2);

  function queueNarration(event) {
    const pair = event.narration || {};
    if (!pair.en && !pair.fr) return;
    if (weightOf(event) < 3) return;
    appendEvent(event);
  }

  function resetNarration() {
    lastNarrationText = "";
  }

  function trimFeed() {
    while (els.feed.childElementCount > 2) {
      els.feed.removeChild(els.feed.firstElementChild);
    }
    const cards = els.feed.children;
    for (let i = 0; i < cards.length; i++) {
      const isCurrent = i === cards.length - 1;
      cards[i].classList.toggle("current", isCurrent);
      cards[i].classList.toggle("previous", !isCurrent);
    }
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function connection() {
    return {
      server: els.server.value.trim().replace(/\/$/, ""),
      token: els.token.value,
    };
  }

  function buildJob() {
    return {
      problem: els.promptText.value,
      files: [],
      repo: "",
      setup: "",
      build: "",
      test: "",
      options: { ...DEFAULT_OPTIONS, ...currentSpeed(), ...currentScripted() },
    };
  }

  /* ---------------- solution panel ---------------- */

  function showSolution(files, summary) {
    solutionFiles = Array.isArray(files) ? files.filter((f) => f && f.path) : [];
    solutionIndex = 0;
    els.btnCopySolution.disabled = !solutionFiles.length;
    if (!solutionFiles.length) {
      els.solutionTabs.hidden = true;
      els.solutionCode.hidden = true;
      els.solutionNote.textContent = summary
        ? `Job finished, but no solution files were attached. ${summary}`
        : "No solution files yet.";
      return;
    }
    els.solutionNote.textContent = summary
      ? `${summary} — ${solutionFiles.length} file(s).`
      : `Precise solution · ${solutionFiles.length} file(s).`;
    els.solutionTabs.hidden = false;
    els.solutionCode.hidden = false;
    els.solutionTabs.innerHTML = "";
    solutionFiles.forEach((file, index) => {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.className = `tab${index === 0 ? " active" : ""}`;
      tab.textContent = file.path;
      tab.addEventListener("click", () => {
        solutionIndex = index;
        for (const child of els.solutionTabs.children) child.classList.remove("active");
        tab.classList.add("active");
        els.solutionCode.textContent = String(file.content || "");
      });
      els.solutionTabs.appendChild(tab);
    });
    els.solutionCode.textContent = String(solutionFiles[0].content || "");
  }

  function formatSolutionCopy() {
    if (!solutionFiles.length) return "";
    return solutionFiles.map((file) => {
      const body = String(file.content || "");
      return `// ===== ${file.path} =====\n${body}`;
    }).join("\n\n");
  }

  function clearSolution() {
    solutionFiles = [];
    solutionIndex = 0;
    els.btnCopySolution.disabled = true;
    els.solutionTabs.hidden = true;
    els.solutionTabs.innerHTML = "";
    els.solutionCode.hidden = true;
    els.solutionCode.textContent = "";
    els.solutionNote.textContent = "The precise solution for the current problem appears here before typing starts.";
  }

  /* ---------------- scripted steps ---------------- */

  function currentScripted() {
    return {
      requireFailThenPass: els.optFailFirst.checked,
      forceTypoOnce: els.optTypo.checked,
    };
  }

  function describeScripted() {
    const { requireFailThenPass, forceTypoOnce } = currentScripted();
    if (running) {
      els.scriptedNote.textContent = "Locked while a job runs — changes apply to the next job.";
      return;
    }
    const parts = [
      requireFailThenPass
        ? "the first build/test run will fail once before the fix passes"
        : "the job finishes on its first passing run",
      forceTypoOnce
        ? "about 5–6 slips per 10 lines are fixed at once; about 1 typo per 10 lines and 1 syntax error per 20 lines wait until the read-back before build"
        : "no typing slips",
    ];
    els.scriptedNote.textContent = `Next job: ${parts.join("; ")}.`;
  }

  function saveScripted() {
    try {
      localStorage.setItem(SCRIPTED_KEY, JSON.stringify(currentScripted()));
    } catch (_) { /* private mode */ }
    describeScripted();
  }

  function restoreScripted() {
    try {
      const saved = JSON.parse(localStorage.getItem(SCRIPTED_KEY) || "null");
      if (saved) {
        els.optFailFirst.checked = saved.requireFailThenPass !== false;
        els.optTypo.checked = saved.forceTypoOnce !== false;
      }
    } catch (_) { /* ignore */ }
    describeScripted();
  }

  /* ---------------- speed ---------------- */

  function clampInt(value, min, max, fallback) {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function currentSpeed() {
    return {
      typingDelayMs: clampInt(els.speedDelay.value, 5, 300, DEFAULT_OPTIONS.typingDelayMs),
      chunkChars: clampInt(els.speedChunk.value, 1, 200, DEFAULT_OPTIONS.chunkChars),
    };
  }

  function showSpeed() {
    els.speedValue.textContent = `${currentSpeed().typingDelayMs} ms / key`;
  }

  function restoreSpeed() {
    try {
      const saved = JSON.parse(localStorage.getItem(SPEED_KEY) || "null");
      if (saved) {
        els.speedDelay.value = clampInt(saved.typingDelayMs, 5, 300, DEFAULT_OPTIONS.typingDelayMs);
        els.speedChunk.value = clampInt(saved.chunkChars, 1, 200, DEFAULT_OPTIONS.chunkChars);
      }
    } catch (_) { /* ignore */ }
    showSpeed();
  }

  async function sendSpeed() {
    const speed = currentSpeed();
    try {
      localStorage.setItem(SPEED_KEY, JSON.stringify(speed));
    } catch (_) { /* private mode */ }
    if (!running || !jobId) {
      els.speedNote.textContent = "Saved — the next job starts at this speed.";
      return;
    }
    const res = await fetch(`/api/proxy/job/${encodeURIComponent(jobId)}/options`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...connection(), ...speed }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "speed change failed");
    const applied = data.options || speed;
    els.speedNote.textContent = `Friend PC is now typing at ${applied.typingDelayMs} ms / key, ${applied.chunkChars || 1} character(s) per keystroke.`;
  }

  function scheduleSpeed() {
    showSpeed();
    clearTimeout(speedTimer);
    speedTimer = setTimeout(() => {
      sendSpeed().catch((err) => {
        els.speedNote.textContent = `Speed change failed: ${err.message}`;
      });
    }, 200);
  }

  function savePrompt() {
    try {
      localStorage.setItem(PROMPT_KEY, els.promptText.value);
    } catch (_) { /* private mode */ }
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(savePrompt, 250);
  }

  function restorePrompt() {
    try {
      const saved = localStorage.getItem(PROMPT_KEY);
      if (saved != null && saved !== "") {
        els.promptText.value = saved;
      }
    } catch (_) { /* ignore */ }
  }

  async function loadExample() {
    const res = await fetch("/api/example-job");
    const job = await res.json();
    els.promptText.value = job.problem || "";
    savePrompt();
    els.promptNote.textContent = "Example loaded.";
  }

  async function sendNow() {
    const prompt = els.promptText.value.trim();
    if (!prompt) {
      alert("Prompt is empty.");
      return;
    }
    savePrompt();

    if (!running || !jobId) {
      els.promptNote.textContent = "No active job yet — press Start first, then Send now to steer.";
      return;
    }

    els.promptNote.textContent = "Steering friend PC…";
    const res = await fetch(`/api/proxy/job/${encodeURIComponent(jobId)}/steer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...connection(),
        problem: prompt,
        prompt,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "steer failed");
    els.promptNote.textContent = "Sent — friend PC is re-planning under this prompt.";
    if (paused) {
      paused = false;
      setState("running");
      syncButtons();
    }
  }

  async function checkHealth() {
    els.health.textContent = "checking…";
    try {
      const res = await fetch("/api/proxy/health", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(connection()),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || res.statusText);
      const llm = [data.model, data.llmHost].filter(Boolean).join(" @ ");
      els.health.textContent = data.mock
        ? "ok (mock)"
        : ["ok", data.root, llm].filter(Boolean).join(" · ") || "ok";
      els.health.className = "status";
    } catch (err) {
      els.health.textContent = `failed: ${err.message}`;
      els.health.className = "status muted";
    }
  }

  async function jobAction(action) {
    if (!jobId) return;
    const res = await fetch(`/api/proxy/job/${encodeURIComponent(jobId)}/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(connection()),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `${action} failed`);
  }

  async function readEvents(id, since, controller, onEvent) {
    const res = await fetch(`/api/proxy/job/${encodeURIComponent(id)}/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...connection(), since }),
      signal: controller.signal,
    });
    if (!res.ok || !res.body) throw new Error(`event stream failed: ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() || "";
      for (const block of blocks) {
        const line = block.split("\n").find((l) => l.startsWith("data: "));
        if (!line) continue;
        eventsSeen += 1;
        if (onEvent(JSON.parse(line.slice(6)))) {
          controller.abort();
          return;
        }
      }
    }
  }

  function handleLiveEvent(event) {
    if (event.type === "solution") {
      showSolution(event.files || [], event.summary || "");
    }
    if (event.type === "job.paused") {
      paused = true;
      setState("paused");
      syncButtons();
    }
    if (event.type === "job.resumed" || event.type === "prompt.steering") {
      paused = false;
      setState("running");
      syncButtons();
    }
    queueNarration(event);
    if (event.type === "job.done") {
      running = false;
      paused = false;
      setState(event.status === "success" ? "success" : "failed");
      syncButtons();
      return true;
    }
    return false;
  }

  async function askNow() {
    const question = els.promptText.value.trim();
    if (!question) {
      alert("Type the question in the prompt box first.");
      return;
    }
    if (!jobId) {
      els.promptNote.textContent = "Start a job first: a question is answered about that job's project.";
      return;
    }
    els.promptNote.textContent = "Asking…";
    const res = await fetch(`/api/proxy/job/${encodeURIComponent(jobId)}/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...connection(), question }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "question was not accepted");
    els.promptNote.textContent = "Question sent. The answer appears in the narration below.";
    if (running) return;

    const controller = new AbortController();
    const since = Number.isFinite(Number(data.events)) ? Number(data.events) : eventsSeen;
    try {
      await readEvents(jobId, since, controller, (event) => {
        queueNarration(event);
        return event.type === "answer.done";
      });
    } catch (err) {
      if (err.name !== "AbortError") throw err;
    }
  }

  async function startJob() {
    const job = buildJob();
    if (!job.problem || !String(job.problem).trim()) {
      alert("Prompt is empty.");
      return;
    }
    savePrompt();

    running = true;
    paused = false;
    setState("running");
    syncButtons();
    resetNarration();
    clearSolution();

    try {
      const res = await fetch("/api/proxy/job", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...connection(), job }),
      });
      const created = await res.json();
      if (!res.ok) throw new Error(created.error || "job rejected");
      jobId = created.jobId;
      els.jobId.textContent = jobId;
      syncButtons();

      abortStream = new AbortController();
      eventsSeen = 0;
      await readEvents(jobId, 0, abortStream, handleLiveEvent);
    } catch (err) {
      if (err.name !== "AbortError") {
        appendEvent({
          type: "error",
          at: new Date().toISOString(),
          message: err.message,
          narration: {
            en: `Something broke on my side: ${err.message}`,
            fr: `Quelque chose a cassé de mon côté : ${err.message}`,
          },
        });
        setState("failed");
      }
    } finally {
      running = false;
      syncButtons();
    }
  }

  els.promptText.addEventListener("input", () => {
    scheduleSave();
  });

  els.btnHealth.addEventListener("click", () => checkHealth().catch(console.error));
  els.btnLoadExample.addEventListener("click", () => loadExample().catch(console.error));
  els.btnSendNow.addEventListener("click", () => sendNow().catch((e) => alert(e.message)));
  els.btnAsk.addEventListener("click", () => askNow().catch((e) => alert(e.message)));
  els.btnStart.addEventListener("click", () => startJob().catch(console.error));
  els.btnPause.addEventListener("click", () => jobAction("pause").catch((e) => alert(e.message)));
  els.btnResume.addEventListener("click", () => jobAction("resume").catch((e) => alert(e.message)));
  els.btnCancel.addEventListener("click", () => jobAction("cancel").catch((e) => alert(e.message)));
  els.btnClear.addEventListener("click", () => {
    els.feed.innerHTML = "";
    resetNarration();
  });
  els.btnCopyNarration.addEventListener("click", async () => {
    const ok = await copyText(lastNarrationText);
    els.btnCopyNarration.textContent = ok ? "Copied" : "Nothing yet";
    setTimeout(() => { els.btnCopyNarration.textContent = "Copy"; }, 1200);
  });
  els.btnCopySolution.addEventListener("click", async () => {
    const ok = await copyText(formatSolutionCopy());
    els.btnCopySolution.textContent = ok ? "Copied" : "Copy failed";
    setTimeout(() => { els.btnCopySolution.textContent = "Copy solution"; }, 1200);
  });
  function setDiagramLinks(links) {
    diagramLinks = links && links.svgUrl ? links : null;
    els.btnDiagramOpen.disabled = !diagramLinks;
    els.btnDiagramDownload.disabled = !diagramLinks;
    if (els.diagramToolbar) els.diagramToolbar.hidden = !diagramLinks;
    if (!diagramLinks) {
      els.diagramPreviewWrap.hidden = true;
      els.diagramPreview.removeAttribute("src");
      els.diagramPreview.style.transform = "";
      return;
    }
    els.diagramSource.value = links.source || els.diagramSource.value;
    // Prefer SVG for crisp scaling; PNG fallback if SVG URL missing.
    const url = links.svgUrl || links.pngUrl;
    els.diagramPreview.onload = () => {
      setDiagramZoom("fit");
      els.diagramPreviewWrap.scrollTop = 0;
      els.diagramPreviewWrap.scrollLeft = 0;
    };
    els.diagramPreview.onerror = () => {
      if (links.pngUrl && els.diagramPreview.src !== links.pngUrl) {
        els.diagramPreview.src = links.pngUrl;
        return;
      }
      els.diagramNote.textContent = "Preview failed to load. Try Open in PlantUML.";
    };
    els.diagramPreview.src = url;
    els.diagramPreviewWrap.hidden = false;
    els.diagramNote.textContent = "Preview below — scroll / zoom inside the viewer, or Open in PlantUML.";
    els.diagramPreviewWrap.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function renderDiagramKindTabs() {
    els.diagramKindTabs.innerHTML = "";
    if (!architectureDiagrams.length) {
      els.diagramKindTabs.hidden = true;
      return;
    }
    els.diagramKindTabs.hidden = false;
    architectureDiagrams.forEach((d, index) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tab" + (index === 0 ? " active" : "");
      btn.textContent = d.title || d.key;
      btn.addEventListener("click", () => {
        [...els.diagramKindTabs.querySelectorAll(".tab")].forEach((t) => t.classList.remove("active"));
        btn.classList.add("active");
        setDiagramLinks(d);
      });
      els.diagramKindTabs.appendChild(btn);
    });
    setDiagramLinks(architectureDiagrams[0]);
  }

  function diagramKeyForBeat(diagram) {
    const raw = String(diagram || "").toLowerCase();
    if (!raw) return null;
    if (raw.includes("seq") || raw.includes("flow")) return "sequence";
    if (raw.includes("er") || raw.includes("data") || raw.includes("db")) return "er";
    if (raw.includes("deploy")) return "deployment";
    if (raw.includes("high") || raw.includes("arch")) return "high-level";
    return raw;
  }

  function selectDiagramForBeat(diagram) {
    const want = diagramKeyForBeat(diagram);
    if (!want || !architectureDiagrams.length) return;
    const index = architectureDiagrams.findIndex((d) => {
      const key = String(d.key || d.title || "").toLowerCase();
      if (want === "high-level") return /high|overview|arch/.test(key);
      if (want === "sequence") return /seq|flow/.test(key);
      if (want === "er") return /er|entity|data|db|schema/.test(key);
      if (want === "deployment") return /deploy/.test(key);
      return key.includes(want);
    });
    if (index < 0) return;
    const tabs = els.diagramKindTabs ? [...els.diagramKindTabs.querySelectorAll(".tab")] : [];
    tabs.forEach((t, i) => t.classList.toggle("active", i === index));
    setDiagramLinks(architectureDiagrams[index]);
  }

  function paintNarrationBeat() {
    if (!els.archBeatPanel) return;
    if (!narrationBeats.length) {
      els.archBeatPanel.hidden = true;
      return;
    }
    els.archBeatPanel.hidden = false;
    const i = Math.max(0, Math.min(narrationBeatIndex, narrationBeats.length - 1));
    narrationBeatIndex = i;
    const beat = narrationBeats[i];
    if (els.archBeatMeta) {
      els.archBeatMeta.textContent = `${i + 1} / ${narrationBeats.length} · ~${beat.seconds || 18}s`;
    }
    if (els.archBeatPhase) {
      els.archBeatPhase.textContent = `${beat.phase || "beat"}${beat.section ? ` — ${beat.section}` : ""}`;
    }
    if (els.archBeatSpeak) els.archBeatSpeak.textContent = beat.speak || "";
    if (els.archBeatAsk) {
      if (beat.ask) {
        els.archBeatAsk.hidden = false;
        els.archBeatAsk.textContent = `Ask interviewer: ${beat.ask}`;
      } else {
        els.archBeatAsk.hidden = true;
        els.archBeatAsk.textContent = "";
      }
    }
    if (els.archBeatPoint) {
      if (beat.pointTo) {
        els.archBeatPoint.hidden = false;
        els.archBeatPoint.textContent = beat.diagram
          ? `Point to: ${beat.pointTo} (${beat.diagram})`
          : `Point to: ${beat.pointTo}`;
      } else {
        els.archBeatPoint.hidden = true;
        els.archBeatPoint.textContent = "";
      }
    }
    if (els.btnBeatPrev) els.btnBeatPrev.disabled = i <= 0;
    if (els.btnBeatNext) els.btnBeatNext.disabled = i >= narrationBeats.length - 1;
    selectDiagramForBeat(beat.diagram);
  }

  function setNarrationBeats(beats) {
    narrationBeats = Array.isArray(beats) ? beats.filter((b) => b && b.speak) : [];
    narrationBeatIndex = 0;
    paintNarrationBeat();
  }

  function showArchitecturePackage(result) {
    const pack = result.package || {};
    architectureDiagrams = Array.isArray(result.diagrams) ? result.diagrams.filter((d) => d.svgUrl) : [];
    excalidrawBoard = result.whiteboard || null;
    els.btnExcalidrawDownload.disabled = !(excalidrawBoard && excalidrawBoard.scene);

    const beats = result.narrationBeats || pack.narrationBeats || [];
    setNarrationBeats(beats);

    const sections = [
      ["Full script", result.narration || pack.interviewNarration],
      ["Overview", pack.architectureOverview],
      ["Trade-offs", pack.tradeoffs],
      ["Summary", pack.summary],
    ].filter(([, text]) => text && String(text).trim());

    els.archTabs.innerHTML = "";
    if (!sections.length) {
      els.archTabs.hidden = true;
      els.archNarration.hidden = true;
    } else {
      els.archTabs.hidden = false;
      els.archNarration.hidden = false;
      let active = 0;
      const paint = () => {
        els.archNarration.textContent = sections[active][1];
        [...els.archTabs.querySelectorAll(".tab")].forEach((t, i) => {
          t.classList.toggle("active", i === active);
        });
      };
      sections.forEach(([title], index) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tab" + (index === 0 ? " active" : "");
        btn.textContent = title;
        btn.addEventListener("click", () => {
          active = index;
          paint();
        });
        els.archTabs.appendChild(btn);
      });
      paint();
    }

    renderDiagramKindTabs();
    // Re-apply beat diagram after tabs render.
    if (narrationBeats.length) paintNarrationBeat();
    els.archNote.textContent = narrationBeats.length
      ? `Package ready — ${narrationBeats.length} interview beat(s), ${architectureDiagrams.length} diagram(s). Step through beats while you speak.`
      : architectureDiagrams.length
        ? `Package ready — ${architectureDiagrams.length} diagram(s). Open PlantUML / Excalidraw to present.`
        : "Package ready, but no PlantUML diagrams were returned.";
  }

  async function previewDiagram() {
    const source = els.diagramSource.value.trim();
    if (!source) {
      els.diagramNote.textContent = "Paste PlantUML source first.";
      return;
    }
    els.diagramNote.textContent = "Rendering…";
    const res = await fetch("/api/diagrams/plantuml", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `preview failed (${res.status})`);
    setDiagramLinks(data);
  }

  async function loadDiagramSample() {
    els.diagramNote.textContent = "Loading sample…";
    const res = await fetch("/api/diagrams/plantuml/sample");
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `sample failed (${res.status})`);
    architectureDiagrams = [{ title: "Sample", ...data }];
    renderDiagramKindTabs();
    els.diagramNote.textContent = "Sample UML loaded (no LLM). Zoom or Open in PlantUML.";
  }

  function openDiagramInPlantuml() {
    if (!diagramLinks || !diagramLinks.editUrl) return;
    window.open(diagramLinks.editUrl, "_blank", "noopener,noreferrer");
  }

  function downloadDiagramPuml() {
    if (!diagramLinks || !diagramLinks.source) return;
    const blob = new Blob([diagramLinks.source], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "architecture.puml";
    a.click();
    URL.revokeObjectURL(url);
  }

  async function loadArchitectureConfig() {
    if (!els.archCredStatus) return;
    try {
      const res = await fetch("/api/architecture/config");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `config failed (${res.status})`);
      if (data.baseUrl && els.archBaseUrl && !els.archBaseUrl.dataset.touched) {
        els.archBaseUrl.value = data.baseUrl;
      }
      if (data.model && els.archModel && !els.archModel.dataset.touched) {
        els.archModel.value = data.model;
      }
      els.archCredStatus.textContent = data.configured
        ? "LLM key loaded from local-sender/.env."
        : "Set ARCHITECTURE_LLM_API_KEY in local-sender/.env (copy from .env.example), then restart npm run ui.";
    } catch (err) {
      els.archCredStatus.textContent = err.message || "Could not read architecture config.";
    }
  }

  async function runArchitecture() {
    const problem = els.archProblem.value.trim();
    if (!problem) {
      els.archNote.textContent = "Paste a system design problem first.";
      return;
    }
    els.btnArchRun.disabled = true;
    els.archNote.textContent = "Generating architecture package (can take 1–2 minutes)…";
    try {
      const res = await fetch("/api/architecture/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          problem,
          baseUrl: els.archBaseUrl.value.trim(),
          model: els.archModel.value.trim(),
          options: { difficulty: "intermediate" },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `architecture run failed (${res.status})`);
      showArchitecturePackage(data);
    } finally {
      els.btnArchRun.disabled = false;
    }
  }

  function openExcalidraw() {
    const url = (excalidrawBoard && excalidrawBoard.openUrl) || "https://excalidraw.com/";
    window.open(url, "_blank", "noopener,noreferrer");
  }

  function downloadExcalidraw() {
    if (!excalidrawBoard || !excalidrawBoard.scene) return;
    const blob = new Blob([JSON.stringify(excalidrawBoard.scene, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = excalidrawBoard.fileName || "architecture-whiteboard.excalidraw";
    a.click();
    URL.revokeObjectURL(url);
  }

  els.btnDiagramPreview.addEventListener("click", () => {
    previewDiagram().catch((err) => {
      els.diagramNote.textContent = err.message;
    });
  });
  els.btnDiagramOpen.addEventListener("click", openDiagramInPlantuml);
  els.btnDiagramDownload.addEventListener("click", downloadDiagramPuml);
  if (els.btnZoomFit) els.btnZoomFit.addEventListener("click", () => setDiagramZoom("fit"));
  if (els.btnZoom100) els.btnZoom100.addEventListener("click", () => setDiagramZoom(1));
  if (els.btnZoomIn) {
    els.btnZoomIn.addEventListener("click", () => {
      const base = diagramZoom === "fit" ? 1 : Number(diagramZoom) || 1;
      setDiagramZoom(Math.min(3, Math.round((base + 0.25) * 100) / 100));
    });
  }
  if (els.btnZoomOut) {
    els.btnZoomOut.addEventListener("click", () => {
      const base = diagramZoom === "fit" ? 1 : Number(diagramZoom) || 1;
      setDiagramZoom(Math.max(0.4, Math.round((base - 0.25) * 100) / 100));
    });
  }
  if (els.archBaseUrl) {
    els.archBaseUrl.addEventListener("input", () => {
      els.archBaseUrl.dataset.touched = "1";
    });
  }
  if (els.archModel) {
    els.archModel.addEventListener("input", () => {
      els.archModel.dataset.touched = "1";
    });
  }
  els.btnArchRun.addEventListener("click", () => {
    runArchitecture().catch((err) => {
      els.archNote.textContent = err.message;
    });
  });
  if (els.btnBeatPrev) {
    els.btnBeatPrev.addEventListener("click", () => {
      narrationBeatIndex -= 1;
      paintNarrationBeat();
    });
  }
  if (els.btnBeatNext) {
    els.btnBeatNext.addEventListener("click", () => {
      narrationBeatIndex += 1;
      paintNarrationBeat();
    });
  }
  if (els.btnBeatRestart) {
    els.btnBeatRestart.addEventListener("click", () => {
      narrationBeatIndex = 0;
      paintNarrationBeat();
    });
  }
  window.addEventListener("keydown", (e) => {
    if (!els.pageArchitecture || els.pageArchitecture.hidden) return;
    if (!narrationBeats.length) return;
    const tag = (e.target && e.target.tagName) || "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key === "ArrowRight" || e.key === "n") {
      e.preventDefault();
      narrationBeatIndex += 1;
      paintNarrationBeat();
    } else if (e.key === "ArrowLeft" || e.key === "p") {
      e.preventDefault();
      narrationBeatIndex -= 1;
      paintNarrationBeat();
    }
  });
  els.btnExcalidrawOpen.addEventListener("click", openExcalidraw);
  els.btnExcalidrawDownload.addEventListener("click", downloadExcalidraw);

  els.navVscode.addEventListener("click", () => showPage("vscode"));
  els.navArchitecture.addEventListener("click", () => showPage("architecture"));
  window.addEventListener("hashchange", () => showPage(pageFromLocation()));

  els.speedDelay.addEventListener("input", scheduleSpeed);
  els.speedChunk.addEventListener("input", scheduleSpeed);
  els.optFailFirst.addEventListener("change", saveScripted);
  els.optTypo.addEventListener("change", saveScripted);

  els.promptText.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      if (running) sendNow().catch((err) => alert(err.message));
      else startJob().catch((err) => alert(err.message));
    }
  });

  (async () => {
    showPage(pageFromLocation());
    restorePrompt();
    restoreSpeed();
    restoreScripted();
    try {
      localStorage.removeItem("remoteTypist.telegram");
      localStorage.removeItem("remoteTypist.readMsPerWord");
    } catch (_) { /* ignore */ }
    if (!els.promptText.value.trim()) {
      await loadExample().catch(console.error);
    }
    syncButtons();
    setState("idle");
  })();
})();
