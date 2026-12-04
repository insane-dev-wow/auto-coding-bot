# Docs

English project docs for Black Rabbit / Remote Typist.

Product behavior rules for agents live in root **[AGENT.md](../AGENT.md)**.  
Operator how-to and friend setup live in root **[README.md](../README.md)**.

This folder holds **architecture and module docs**. When you add or change a package, runtime, or operator surface, update the matching doc here in the same change.

| Doc | Topic |
|---|---|
| [architecture.md](./architecture.md) | Two-machine model, packages, bots |
| [protocol.md](./protocol.md) | Shared Job / control API / events / `bot` kinds |
| [code-generator.md](./code-generator.md) | Shared LLM plan module for vscode + chrome |
| [operator.md](./operator.md) | Shared UI server, web vs Electron desktop |
| [runtimes.md](./runtimes.md) | Friend runtimes (`vscode-bot` active; others stubs) |
| [architecture-bot.md](./architecture-bot.md) | System design interview bot workflow (UML + narration) |

## Conventions

- English only in docs (same as code and UI).
- Prefer short, actionable pages over long essays.
- Link to source paths instead of duplicating large code blocks.
- Do not invent friend-PC progress in examples; narration samples must match real event types.
