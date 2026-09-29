function clip(value, max = 12000) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return text.length > max ? text.slice(0, max) + "\n[architect packet clipped]" : text;
}

function buildManualPacket({ task, reason, question, evidence, plan, diff }) {
  return [
    "TARVIS ARCHITECT CONSULTATION",
    "",
    "Tarvis is blocked and needs external architectural guidance.",
    "There is intentionally NO AI API connection configured. The human operator is the bridge.",
    "",
    "Copy this entire packet into the AI you want to test.",
    "Ask it to return concrete guidance for Tarvis. Then paste the AI's answer back into the Tarvis chat.",
    "",
    "REQUIRED RESPONSE FORMAT:",
    "Decision: CONTINUE | NEEDS_OWNER | STOP",
    "Guidance: <what Tarvis should do next>",
    "Actions:",
    "- <action 1>",
    "- <action 2>",
    "Improvement: <optional reusable Tarvis improvement>",
    "",
    "USER TASK:",
    clip(task, 12000),
    "",
    "WHY TARVIS ESCALATED:",
    clip(reason, 6000),
    "",
    "TARVIS QUESTION:",
    clip(question, 6000),
    "",
    "TASK PLAN:",
    clip(plan, 7000),
    "",
    "EVIDENCE:",
    clip(evidence, 14000),
    "",
    "CURRENT DIFF:",
    clip(diff, 18000)
  ].join("\n");
}

async function askArchitect(input) {
  return {
    manual: true,
    provider: "human_bridge",
    model: "external AI selected by user",
    decision: "NEEDS_HUMAN",
    guidance: "",
    actions: [],
    ownerQuestion: "",
    improvement: { needed: false, candidate: "", reason: "" },
    packet: buildManualPacket(input),
  };
}

module.exports = { askArchitect };
