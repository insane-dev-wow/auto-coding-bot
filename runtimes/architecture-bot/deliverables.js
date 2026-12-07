/*
 * Ordered final output structure (guide section 4).
 * Every successful architecture job should fill these ids.
 */

const DELIVERABLES = Object.freeze([
  { id: 1, key: "problemUnderstanding", title: "Problem Understanding" },
  { id: 2, key: "clarifications", title: "Clarification Questions & Assumptions" },
  { id: 3, key: "requirements", title: "Functional & Non-functional Requirements" },
  { id: 4, key: "capacity", title: "Capacity Estimation" },
  { id: 5, key: "architectureOverview", title: "Architecture Overview" },
  { id: 6, key: "technology", title: "Technology Selection & Justification" },
  { id: 7, key: "umlHighLevel", title: "High-Level Architecture UML" },
  { id: 8, key: "umlSequence", title: "Sequence UML" },
  { id: 9, key: "umlEr", title: "Database ER UML" },
  { id: 10, key: "umlDeployment", title: "Deployment UML" },
  { id: 11, key: "apiDesign", title: "API Design" },
  { id: 12, key: "databaseDesign", title: "Database Design" },
  { id: 13, key: "interviewNarration", title: "Complete Interview Narration (joined beats)" },
  { id: 14, key: "scalability", title: "Scalability & Reliability" },
  { id: 15, key: "tradeoffs", title: "Architectural Trade-offs" },
  { id: 16, key: "interviewQa", title: "10 Interview Questions & Answers" },
  { id: 17, key: "summary", title: "Final Architecture Summary" },
]);

function emptyPackage() {
  const out = {};
  for (const item of DELIVERABLES) {
    out[item.key] = null;
  }
  return out;
}

function deliverableKeys() {
  return DELIVERABLES.map((d) => d.key);
}

module.exports = {
  DELIVERABLES,
  emptyPackage,
  deliverableKeys,
};
