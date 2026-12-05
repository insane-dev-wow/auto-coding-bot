# Friend runtimes

A **runtime** accepts a Job, may call `@remote-typist/code-generator`, realizes work, and streams SSE events ([protocol.md](./protocol.md)).

## VS Code (`bot: "vscode"`) — active

| Item | Detail |
|---|---|
| Path | **`runtimes/vscode-bot/`** (was `remote-extension/`) |
| Display name | Black Rabbit |
| Settings | `remoteTypist.*` |
| Listener | `127.0.0.1:8787` |
| Planner | `@remote-typist/code-generator` (`surface: "vscode"`) |
| Actuation | Explorer, editor typing, OS mouse, terminal setup/build/test |
| Helpers | `toolchains.js`, `typing-rhythm.js`, `typing-plan.js`; OS input via `@remote-typist/human-input` |

Default solve arc: AGENT.md §5–6.

Deploy: `scripts/deploy-to-friend.ps1` (ships extension + `vendor/code-generator`).

## Chrome (`bot: "chrome"`) — pad live coding

Path: `runtimes/chrome-bot/`

- Shares `@remote-typist/code-generator` (`surface: "chrome"` / pad-editor).
- Browser connection helper for `pad-live-coding` (types into the open pad via human-input).
- Do not add Chrome branches inside `vscode-bot/extension.js`.

## Review (`bot: "review"`) — implemented

Path: `runtimes/review-bot/` — `github-review` / `pad-review`.

- Job/SSE API (default `:8789`)
- Chrome extension eyes: `chrome-extension/` ↔ WebSocket `:8791`
- OS mouse hand: `@remote-typist/human-input` with `target: "browser"`
- Guideline ledger: `~/.remote-typist/review-sessions/<jobId>/guidelines.json`

## Architecture (`bot: "architecture"`) — interview assist

Path: `runtimes/architecture-bot/` — `implemented: true` (operator assist).

- LLM package → PlantUML view links → Excalidraw scene.
- Uses `@remote-typist/code-generator` **only** as the chat HTTP client (not edit `steps[]`).
- Operator UI: **System design interview** panel.
- Design: [architecture-bot.md](./architecture-bot.md).

## Adding a runtime

1. Confirm `bot` in `packages/core/protocol.js`.
2. Implement Job/SSE control API.
3. Code-edit bots (vscode/chrome): use `code-generator`. Design/interview bot: own planner (see architecture-bot).
4. Keep actuators private to the runtime package.
5. Update this file + matching docs under `docs/`.
