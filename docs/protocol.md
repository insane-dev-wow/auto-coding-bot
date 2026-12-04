# Protocol

Source of truth for constants: `packages/core/protocol.js` (`@remote-typist/core`).

## Ports

| Name | Default | Purpose |
|---|---|---|
| Friend listener | `8787` | Runtime HTTP + SSE on the friend PC |
| Operator UI | `8790` | Shared web/desktop control UI |
| Mock friend | `8788` | Local protocol mock (`local-sender/mock-server.js`) |

## Bot kinds

```text
vscode | chrome | review | architecture
```

Default: `vscode`. Unknown values normalize to `vscode` via `normalizeJob()`.

## Job envelope

Minimum field the operator requires today:

```json
{
  "bot": "vscode",
  "problem": "…",
  "options": {}
}
```

Additional fields (`setup`, `build`, `test`, context files, etc.) remain valid for the VS Code runtime. New bots should keep `problem` + `options` and document their own option keys in `docs/runtimes.md`.

## Friend control API

All runtimes should expose the same surface (VS Code extension already does):

| Method | Path | Role |
|---|---|---|
| `GET` | `/health` | Token-gated status |
| `POST` | `/api/job` | Start one job (second job → `409`) |
| `POST` | `/api/job/:id/steer` | Interrupt and re-plan with a new prompt |
| `POST` | `/api/job/:id/pause` | Pause |
| `POST` | `/api/job/:id/resume` | Resume |
| `POST` | `/api/job/:id/cancel` | Hard stop at next safe point |
| `POST` | `/api/job/:id/ask` | Question → narration + highlights (no edits) |
| `POST` | `/api/job/:id/options` | Live options (e.g. typing speed) |
| `GET` | `/api/job/:id/events` | SSE event stream |

Auth: `Authorization: Bearer <token>` matching `remoteTypist.token` (or the runtime’s equivalent).

## Operator proxy API

`local-sender/ui-server.js` serves the UI and proxies:

- `POST /api/proxy/health`
- `POST /api/proxy/job`
- `POST /api/proxy/job/:id/{steer,pause,resume,cancel,ask,options}`
- `POST /api/proxy/job/:id/events` — SSE, each event enriched with `narration: { en, fr }`

UI code must keep using **relative** `/api/...` paths so web and Electron share one client.

## Common event types

Every bot should emit (as applicable):

- `job.started`, `job.paused`, `job.resumed`, `job.done`
- `prompt.steering`
- `options.updated`, `options.ignored`
- `answer.done`

Bot-specific events (typing, setup, review findings, chrome navigation, …) use a clear prefix and must register EN/FR narration lines in `local-sender/narration.js` (or a future narration plugin table).

## Narration rules

- Full first-person senior prose in **English and French**.
- Synchronized to real friend events — do not invent progress.
- Prefer the Live narration UI over chat relay for real-time speech.
