# Architecture

## Intent

Remote Typist is a **two-machine** coding agent:

- **Operator PC** — sends the problem, steers the job, watches live EN/FR narration (web UI or Electron).
- **Friend PC** — runs a runtime bot that plans with an LLM and realizes the plan (today: VS Code typing).

Do not collapse this into a single-machine app unless explicitly requested.

```
[Operator PC]
  web UI  ──┐
  Electron ─┼── ui-server (:8790) ──proxy──▶ [Friend runtime :8787]
  CLI / chat┘         ▲                           │
                      └──── SSE + narration ───────┘

[Friend]
  @remote-typist/code-generator  →  JSON plan
           │
           ├─ vscode-bot  → type in VS Code
           └─ chrome-bot  → browser actuators (stub)
```

## Monorepo layout (clear map)

| Path | Role | Status |
|---|---|---|
| `packages/core/` | Protocol: `bot` kinds, ports, job envelope | Active |
| `packages/code-generator/` | Shared LLM plan / code generation | Active |
| `local-sender/` | Operator: UI, ui-server, CLI, narration, mock | Active |
| `local-sender/desktop/` | Electron shell (same ui-server) | Active |
| `runtimes/vscode-bot/` | **VS Code / Black Rabbit friend bot** | Active |
| `runtimes/chrome-bot/` | Chrome bot (uses code-generator; no actuators yet) | Stub |
| `runtimes/review-bot/` | Review bot | Empty stub |
| `runtimes/architecture-bot/` | System design interview (LLM → PlantUML → Excalidraw) | Operator assist ready |
| `remote-extension/` | Pointer only → use `runtimes/vscode-bot/` | Redirect |
| `scripts/` | Deploy, diagnose, LLM check | Active |
| `docs/` | Architecture docs (keep in sync with code) | Active |

## Module boundaries

1. **Protocol** (`packages/core`) — no VS Code / Electron / Chrome APIs.
2. **Code generator** (`packages/code-generator`) — LLM + JSON plan only; no actuation.
3. **Operator** (`local-sender`) — control + narration; no friend LLM key.
4. **Desktop** (`local-sender/desktop`) — thin Electron window over ui-server.
5. **Runtimes** — one package per bot; share generator + Job/SSE API; private actuators.

## Bots

| `bot` | Package | Realization |
|---|---|---|
| `vscode` (default) | `runtimes/vscode-bot/` | Editor, Explorer, terminal, OS mouse |
| `chrome` | `runtimes/chrome-bot/` | Tabs / DOM (not implemented) |
| `review` | `runtimes/review-bot/` | Analyze / comment (empty) |
| `architecture` | `runtimes/architecture-bot/` | Interview package: analyze → PlantUML → narration (see [architecture-bot.md](./architecture-bot.md)) |

Operator UI stays **one Prompt box** and Start / Send now / Pause / Resume / Cancel / Ask.

## Security

- Loopback by default; SSH tunnel / VPN to friend.
- Shared Bearer token; VS Code bot LLM key on friend `SecretStorage`.
- Architecture operator assist: `ARCHITECTURE_LLM_*` in `local-sender/.env` (see AGENT.md §8).
