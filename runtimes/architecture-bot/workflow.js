/*
 * System Design Interview workflow steps (guide STEPs 1–5).
 * Realization is not implemented yet — constants only.
 */

const STEPS = Object.freeze({
  INPUT: "step1.input",
  ANALYZE: "step2.analyze",
  UML: "step3a.uml",
  NARRATION: "step3b.narration",
  RENDER_PLANTUML: "step4a.plantuml",
  RENDER_EXCALIDRAW: "step4b.excalidraw",
  PACKAGE: "step5.package",
});

const DIAGRAM_KINDS = Object.freeze([
  "high-level",
  "sequence",
  "er",
  "deployment",
]);

const PRACTICE_PROBLEMS = Object.freeze([
  { difficulty: "beginner", title: "URL Shortener" },
  { difficulty: "beginner", title: "Notification System" },
  { difficulty: "intermediate", title: "Chat Application" },
  { difficulty: "intermediate", title: "E-commerce Platform" },
  { difficulty: "intermediate", title: "Ride-sharing Application" },
  { difficulty: "advanced", title: "Video Streaming Platform" },
  { difficulty: "advanced", title: "Distributed File Storage" },
  { difficulty: "advanced", title: "Real-time Analytics Platform" },
]);

/** Operating principle from the guide. */
const OPERATING_RULE =
  "One problem → one consistent architecture → multiple UML diagrams → cue-card narration beats → interview-ready presentation. UML and narration must never contradict each other.";

module.exports = {
  STEPS,
  DIAGRAM_KINDS,
  PRACTICE_PROBLEMS,
  OPERATING_RULE,
};
