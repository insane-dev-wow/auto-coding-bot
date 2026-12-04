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

## Control UX (must keep)

One Prompt box; Start / Send now / Pause / Resume / Cancel / Ask; Live EN+FR narration.
