# Operator (web + Windows / Electron)

Operator code lives under **`local-sender/`**.

One shared UI (`ui/`) + one shared server (`ui-server.js`). Electron is only a shell.

## Run

```powershell
npm run ui        # browser → http://127.0.0.1:8790
npm run desktop   # Electron window → same server/UI
```

## How Electron is set up

Path: `local-sender/desktop/` (`@remote-typist/desktop`)

| File | Role |
|---|---|
| `main.js` | Single-instance lock → `startUiServer()` → `BrowserWindow.loadURL(http://127.0.0.1:8790)` |
| `preload.js` | `contextIsolation`; exposes `window.remoteTypistDesktop` (`isDesktop`, `platform`) |
| `package.json` | Electron dependency; starts with `npm run desktop` |

Flow:

1. App ready → start shared `ui-server` (same module as `npm run ui`).
2. Open a BrowserWindow with **no** `nodeIntegration`, sandbox on.
3. Load the loopback UI URL (not `file://`) so Host/Origin checks and `/api/...` keep working.
4. On quit → `stopUiServer()`.

There is **no second UI** and **no second API** for desktop. Web and Windows share:

- `local-sender/ui/`
- `local-sender/ui-server.js`
- `local-sender/narration.js`

## ui-server library API

```js
const { startUiServer, stopUiServer } = require("./ui-server");
const { url } = await startUiServer();
await stopUiServer();
```

## Operator control door

Planner-facing API on the operator UI server (`local-sender/control-door.js`). Friend bearer token comes from `local-sender/.env` (`REMOTE_TYPIST_TOKEN`), never from chat.

| Method | Path | Role |
|---|---|---|
| `POST` | `/api/control/observe` | Repo tree / visible code for planning |
| `POST` | `/api/control/start` | Validate envelope; `architecture` local, others → friend |
| `POST` | `/api/control/steer` | Steer running friend job (prompt and/or plan) |
| `POST` | `/api/control/pause` | Pause |
| `POST` | `/api/control/resume` | Resume |
| `POST` | `/api/control/cancel` | Cancel |
| `POST` | `/api/control/guideline` | `{ mode: "replace"\|"append", text }` for review jobs |
| `GET` | `/api/control/status` | Current kind, step, last event |

`chat-bridge.js` flags: `--kind`, `--plan-file`, `--observe`, `--guideline-replace`, `--guideline-append`, optional `--control-url`.

## Control UX (must keep)

Top **navigator tabs** separate the two operator surfaces:

| Tab | URL hash | Purpose |
|---|---|---|
| **VS Code bot** | `#vscode` | Friend PC coding: Prompt, Start / Send now / Pause / Resume / Cancel / Ask, Live EN+FR narration |
| **Review** | `#review` | Review explanation pane: KO/EN/FR selector, per-language Copy, accumulated stream |
| **System design** | `#architecture` | Interview assist: LLM package → PlantUML → Excalidraw (no friend PC) |

### VS Code bot tab

One Prompt box; Start / Send now / Pause / Resume / Cancel / Ask; Live EN+FR narration.

### System design tab

1. Tab open auto-loads a simple UML sample (no LLM)  
2. Credentials: `local-sender/.env` (`ARCHITECTURE_LLM_API_KEY`, optional `ARCHITECTURE_LLM_BASE_URL` / `ARCHITECTURE_LLM_MODEL`)  
3. Optional: paste problem → **Generate package**  
4. **Open in PlantUML** / Preview / Download `.puml`  
5. **Open Excalidraw** + **Download .excalidraw**

APIs:

- `GET /api/diagrams/plantuml/sample`
- `GET /api/architecture/config` (whether `.env` key is set; never returns the key)
- `POST /api/architecture/run` `{ problem, baseUrl?, model? }`
- `POST /api/diagrams/plantuml` `{ source }`

See [architecture-bot.md](./architecture-bot.md).
