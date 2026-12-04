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
| Helpers | `toolchains.js`, `typing-rhythm.js`, `typing-plan.js`, `human-input.js` |

Default solve arc: AGENT.md §5–6.

Deploy: `scripts/deploy-to-friend.ps1` (ships extension + `vendor/code-generator`).

## Chrome (`bot: "chrome"`) — stub

Path: `runtimes/chrome-bot/`

- Already depends on `@remote-typist/code-generator` (`surface: "chrome"`).
- Actuators (tabs, DOM, forms) **not implemented**.
- Do not add Chrome branches inside `vscode-bot/extension.js`.

## Review (`bot: "review"`) — empty stub

Path: `runtimes/review-bot/` — `implemented: false`.

## Architecture (`bot: "architecture"`) — empty stub

Path: `runtimes/architecture-bot/` — `implemented: false`.

## Adding a runtime

1. Confirm `bot` in `packages/core/protocol.js`.
2. Implement Job/SSE control API.
3. If it generates code, call `code-generator` — do not fork prompts into the runtime.
4. Keep actuators private to the runtime package.
5. Update this file + [architecture.md](./architecture.md) + [code-generator.md](./code-generator.md) if the generator API changes.
