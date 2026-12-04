# Architecture bot design

Runtime: `runtimes/architecture-bot/` (`bot: "architecture"`).  
Status: **interview assist implemented** on the operator (`implemented: true`) — LLM package → PlantUML views → Excalidraw download. Friend Job/SSE listener still optional later.

This bot follows the **System Design Interview – Complete Workflow** guide: one problem → one consistent architecture → UML + interview narration → interview-ready package.

It is **not** a code-edit bot. Do **not** route it through `@remote-typist/code-generator` (that module returns file `steps[]` for vscode/chrome). Architecture uses its own planner prompts and deliverable schema.

## Product requirement — you must see the diagrams

UML is useless if it only lives as text in a job log. The operator must be able to:

1. **Preview** the rendered diagram in the Black Rabbit UI (`UML diagrams` panel).  
2. **Open in PlantUML** (official web editor / renderer) via one click.  
3. **Download `.puml`** and open it in a professional desktop tool (VS Code PlantUML plugin, IntelliJ, PlantUML jar, etc.).

PlantUML encode + view URLs: `renderers/plantuml.js` → `plantumlViewLinks()`.  
Operator API: `GET /api/diagrams/plantuml/sample`, `POST /api/diagrams/plantuml` `{ source }`.

## Goal

When the operator sends a system-design problem, the bot produces a package ready to present in an interview:

- Architecture reasoning (requirements, capacity, tech choices)
- PlantUML sources **and human-visible renders** for the required diagrams
- Spoken interview narration (aligned with those diagrams)
- Open-in-tool + `.puml` download (Excalidraw export still stub)

## Workflow (maps to guide STEPs)

```text
STEP 1  Input problem          ← job.problem (+ optional constraints in options)
STEP 2  LLM architecture       ← stages/analyze.js
STEP 3A UML (PlantUML source)  ← stages/uml.js
STEP 3B Narration script       ← stages/narration.js  (same architecture as UML)
STEP 4A PlantUML view URLs     ← renderers/plantuml.js (encode + svg/png/uml links) ✓
STEP 4B Excalidraw export      ← renderers/excalidraw.js (open URL + .excalidraw scene) ✓
STEP 5  Final package          ← stages/package.js → job.done + solution-like artifact
```

**Operating rule:** One problem → one architecture → multiple UML diagrams → one narration → no contradictions between UML and speech.

## Required UML set (per problem, as applicable)

1. High-level architecture  
2. Sequence diagram  
3. Database ER diagram  
4. Deployment diagram  

Skip a diagram only when the problem truly does not need it; say so in assumptions.

## Final LLM deliverables (ordered 1–17)

| # | Deliverable |
|---|---|
| 1 | Problem Understanding |
| 2 | Clarification Questions & Assumptions |
| 3 | Functional & Non-functional Requirements |
| 4 | Capacity Estimation |
| 5 | Architecture Overview |
| 6 | Technology Selection & Justification |
| 7 | High-Level Architecture UML (PlantUML) |
| 8 | Sequence UML (PlantUML) |
| 9 | Database ER UML (PlantUML) |
| 10 | Deployment UML (PlantUML) |
| 11 | API Design |
| 12 | Database Design |
| 13 | Complete Interview Narration |
| 14 | Scalability & Reliability |
| 15 | Architectural Trade-offs |
| 16 | 10 Interview Questions & Answers |
| 17 | Final Architecture Summary |

Source of truth for ids: `runtimes/architecture-bot/deliverables.js`.

## Narration rules (interview script)

Distinct from operator Live EN/FR event narration, but both must stay consistent with the same architecture.

Interview narration (deliverable 13) must:

- Be natural, conversational professional **English** (interview speech)
- Walk the diagrams step by step
- Explain what each component does and why each technology was chosen
- Describe request/data flow, scalability, fault tolerance, bottlenecks, trade-offs
- Include **pointer cues** (which diagram / box to point at while speaking)

Operator Live feed (when implemented) should still emit bilingual first-person lines for progress events (`architecture.analyze.start`, `architecture.uml.ready`, …) via `local-sender/narration.js` — progress chips only, not a second conflicting architecture story.

## Tools (external)

| Tool | Role in this bot |
|---|---|
| LLM (OpenAI-compatible, friend key) | STEPs 2–3 (analyze, UML source, narration, Q&A) |
| PlantUML | STEP 4A render PlantUML → SVG/PNG (URL or local jar later) |
| Excalidraw | STEP 4B presentation / whiteboard export (optional) |

Default PlantUML public renderer (optional, offline-safe stub first): `https://www.plantuml.com/plantuml/`  
Excalidraw: export scene JSON or link — no account required for local files.

## Job shape

```json
{
  "bot": "architecture",
  "problem": "Design a URL shortener for an interview.",
  "options": {
    "difficulty": "beginner",
    "diagrams": ["high-level", "sequence", "er", "deployment"],
    "renderPlantuml": false,
    "excalidraw": false
  }
}
```

Practice problems (from the guide): URL Shortener, Notification System, Chat, E-commerce, Ride-sharing, Video Streaming, Distributed File Storage, Real-time Analytics.

## Package layout

```text
runtimes/architecture-bot/
  package.json
  index.js              # bot entry + implemented: false
  workflow.js           # STEP constants
  deliverables.js       # ordered 1–17 schema
  pipeline.js           # runPipeline stub (throws / returns not-implemented)
  stages/
    analyze.js
    uml.js
    narration.js
    package.js
  renderers/
    plantuml.js
    excalidraw.js
```

## SSE events (planned)

| Event | When |
|---|---|
| `architecture.analyze.start` / `.end` | STEP 2 |
| `architecture.uml.start` / `.ready` | STEP 3A (per diagram or batch) |
| `architecture.narration.ready` | STEP 3B |
| `architecture.render.plantuml` | STEP 4A |
| `architecture.render.excalidraw` | STEP 4B |
| `architecture.package.ready` | STEP 5 (full 1–17 artifact) |
| `job.done` | success with package summary |

## Operator interview assist (ready now)

Operator UI tab **System design** (`npm run ui` → `#architecture`):

1. Opening the tab auto-loads a tiny PlantUML sample (`GET /api/diagrams/plantuml/sample`) — no LLM.  
2. Put `ARCHITECTURE_LLM_API_KEY` (and optional base URL / model) in `local-sender/.env` — see `.env.example`. Restart `npm run ui` after edits.  
3. Paste a problem → **Generate package** → `POST /api/architecture/run` (server reads the key from `.env`; the browser never sends it).  
4. Preview UML tabs → **Open in PlantUML**.  
5. **Open Excalidraw** + **Download .excalidraw** (import the file into Excalidraw).

VS Code coding controls live on the separate **VS Code bot** tab (`#vscode`). Friend SecretStorage is unchanged for that bot.

Matches the three-window guide: LLM assistant + PlantUML renderer + whiteboard.

## What not to do

- Generate conflicting UML vs narration  
- Use `code-generator` edit `steps[]` for this bot  
- Commit `local-sender/.env` with a real key  
- Fake vscode typing for architecture output  
