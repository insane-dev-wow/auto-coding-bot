# Protocol

Source of truth for constants: `packages/core/protocol.js` (`@remote-typist/core`).

## Ports

| Name | Default | Purpose |
|---|---|---|
| Friend listener | `8787` | Runtime HTTP + SSE on the friend PC |
| Operator UI | `8790` | Shared web/desktop control UI |
| Mock friend | `8788` | Local protocol mock (`local-sender/mock-server.js`) |

## Bot kinds (runtime)

```text
vscode | chrome | review | architecture
```

Legacy `bot` field: unknown values still normalize to `vscode`. Prefer operator `kind` below.

## Operator job kinds

```text
vscode-coding | github-review | architecture | pad-live-coding | pad-review
```

| kind | runtime bot |
|---|---|
| `vscode-coding` | `vscode` |
| `github-review` | `review` |
| `architecture` | `architecture` |
| `pad-live-coding` | `chrome` |
| `pad-review` | `review` |

Unknown `kind` is **rejected** (`400` / `unknown_kind`). It never falls back to `vscode`.

A job with no `kind` and only `problem` / `prompt` is treated as `vscode-coding` (backward compatible).

## Job envelope

```json
{
  "kind": "vscode-coding",
  "prompt": "the operator's original words",
  "planSource": "operator",
  "plan": {},
  "options": {}
}
```

- `problem` is an accepted alias of `prompt` (existing UI / chat-bridge).
- When `plan` is present, the runtime executes it and must not call its own LLM to re-plan.
- When `plan` is absent and `kind` is `vscode-coding`, friend-side planning stays as today.
- When `plan` is absent for `github-review`, `pad-review`, `pad-live-coding`, or `architecture`, validation returns `plan_required` (architecture may self-plan only from the System design tab with `requirePlanForArchitecture: false`).

Helpers: `validateJob`, `validatePlan`, `resolveKind`, `normalizeJob` in `packages/core/protocol.js`. Fixtures: `operator-plan-examples.json`.

Additional fields (`setup`, `build`, `test`, context files, etc.) remain valid for the VS Code runtime. New bots should keep `prompt`/`problem` + `options` and document their own option keys in `docs/runtimes.md`.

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

## Operator control door

Planner API (token from `.env`, not the request body):

- `POST /api/control/observe`
- `POST /api/control/start`
- `POST /api/control/steer|pause|resume|cancel|guideline`
- `GET /api/control/status`

Friend observe: `POST /api/observe` on the friend listener (kind + optional paths).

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
