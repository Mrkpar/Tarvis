const { Ollama } = require("ollama");

const host = process.env.TARVIS_OLLAMA_HOST || "http://127.0.0.1:11434";
const MODEL = process.env.TARVIS_MODEL || process.env.TARVIS_CODY_MODEL || "qwen3:8b";
const ollama = new Ollama({ host });

function fallbackSpec(task, mode, workspace) {
  const development = mode === "development" || mode === "self-development";
  return {
    goal: task,
    mode,
    workspace,
    acceptanceCriteria: development
      ? ["The requested behavior is implemented.", "The project remains syntactically valid.", "Relevant verification passes.", "Changed files are reviewed and verified."]
      : ["The requested question is answered from evidence actually inspected."],
    investigationQuestions: development
      ? ["Which files and symbols implement the requested behavior?", "What dependencies and callers are involved?", "What existing patterns should the change follow?"]
      : ["What concrete source evidence is required to answer the user's request?"],
    verificationCommands: [],
    constraints: ["Stay within the approved workspace.", "Do not invent file contents or test results.", "Do not modify unrelated code."]
  };
}

function extractJson(text) {
  const raw = String(text || "").trim();
  try { return JSON.parse(raw); } catch {}
  const fenced = raw.match(/\`\`\`(?:json)?\s*([\s\S]*?)\s*\`\`\`/i);
  if (fenced) {
    try { return JSON.parse(fenced[1]); } catch {}
  }
  const first = raw.indexOf("{");
  const last = raw.lastIndexOf("}");
  if (first >= 0 && last > first) {
    try { return JSON.parse(raw.slice(first, last + 1)); } catch {}
  }
  return null;
}

async function buildTaskSpec(task, mode, workspace) {
  const fallback = fallbackSpec(task, mode, workspace);
  try {
    const response = await ollama.chat({
      model: MODEL,
      think: false,
      format: "json",
      options: { temperature: 0.1, num_predict: 900, num_ctx: 8192 },
      messages: [
        {
          role: "system",
          content:
            "You are the planning component of an autonomous coding agent. " +
            "Turn the user's request into a precise, minimal engineering objective. " +
            "Do not solve the task. Return JSON only with keys: goal, mode, workspace, " +
            "acceptanceCriteria (array), investigationQuestions (array), verificationCommands (array), constraints (array). " +
            "Acceptance criteria must describe observable success, not implementation preferences. " +
            "For development requests, make it explicit that the requested behavior must be implemented in the real repository and verified; do not turn the task into a design suggestion or code example. " +
            "Never invent paths or commands; verificationCommands may be empty."
        },
        {
          role: "user",
          content: JSON.stringify({ task, detectedMode: mode, approvedWorkspace: workspace })
        }
      ]
    });
    const parsed = extractJson(response.message?.content);
    if (!parsed || typeof parsed !== "object") return fallback;
    return {
      ...fallback,
      ...parsed,
      goal: typeof parsed.goal === "string" && parsed.goal.trim() ? parsed.goal.trim() : fallback.goal,
      mode: parsed.mode || mode,
      workspace: parsed.workspace || workspace,
      acceptanceCriteria: Array.isArray(parsed.acceptanceCriteria) && parsed.acceptanceCriteria.length ? parsed.acceptanceCriteria : fallback.acceptanceCriteria,
      investigationQuestions: Array.isArray(parsed.investigationQuestions) ? parsed.investigationQuestions : fallback.investigationQuestions,
      verificationCommands: Array.isArray(parsed.verificationCommands) ? parsed.verificationCommands : [],
      constraints: Array.isArray(parsed.constraints) && parsed.constraints.length ? parsed.constraints : fallback.constraints
    };
  } catch (error) {
    console.warn("[TARVIS] Planner unavailable; using deterministic fallback:", error.message);
    return fallback;
  }
}

module.exports = { buildTaskSpec, fallbackSpec };
