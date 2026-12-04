# Code generator (`@remote-typist/code-generator`)

Shared **LLM planning / code generation** used by actuation bots:

| Runtime | Plan | Realization |
|---|---|---|
| `runtimes/vscode-bot` | `generatePlan({ surface: "vscode" })` | Type into VS Code, Explorer, terminal |
| `runtimes/chrome-bot` | `generatePlan({ surface: "chrome" })` | Browser/DOM actuators (**stub**) |

The generator returns a JSON **plan** (`commentary`, `steps[]`, `done`, …).  
It does **not** move the mouse or type keys — that stays in each runtime.

## Package layout

```text
packages/code-generator/
  prompts.js      # system prompts (shared + surface lines)
  json-plan.js    # extractJson / repair loose model JSON
  llm-client.js   # chatOnce / chatText / buildChatPayload
  plan.js         # generatePlan, draftSolutionFiles, repo summaries
  index.js
```

## API (main)

```js
const {
  generatePlan,
  draftSolutionFiles,
  buildSystemPrompt,
  buildChatPayload,
  extractJson,
} = require("@remote-typist/code-generator");

const plan = await generatePlan({
  problem,
  files,
  apiKey,
  baseUrl,
  model,
  scriptedFailure: true,
  surface: "vscode", // or "chrome"
});
// plan.steps → runtime applies each edit
```

## Friend deploy

`scripts/deploy-to-friend.ps1` stages `vendor/code-generator` next to the VS Code extension so the friend PC does not need the full monorepo.  
`extension.js` loads `@remote-typist/code-generator` in the workspace, or `./vendor/code-generator` after install.
