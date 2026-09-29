const { Ollama } = require("ollama");

const host = process.env.TARVIS_OLLAMA_HOST || "http://127.0.0.1:11434";
const MODEL = process.env.TARVIS_REVIEW_MODEL || process.env.TARVIS_CODY_REVIEW_MODEL || process.env.TARVIS_MODEL || process.env.TARVIS_CODY_MODEL || "qwen3:8b";
const ollama = new Ollama({ host });

function parseJson(text) {
  const raw = String(text || "").trim();
  try { return JSON.parse(raw); } catch {}
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try { return JSON.parse(match[0]); } catch { return null; }
}

async function reviewChanges({ task, plan, diff, baselineDiff, tests, changedFiles }) {
  try {
    const response = await ollama.chat({
      model: MODEL,
      think: false,
      format: "json",
      options: { temperature: 0.1, num_predict: 1000, num_ctx: 8192 },
      messages: [
        {
          role: "system",
          content:
            "You are an independent code reviewer. Review only the supplied task, acceptance criteria, baseline diff, current diff, " +
            "changed files and test evidence. Treat the baseline diff as pre-existing user work and do not blame it on Tarvis. Do not invent repository facts. Look for correctness bugs, missed acceptance " +
            "criteria, regressions, unnecessary scope, missing verification, and unsafe behavior. Return JSON only: " +
            "{approved:boolean, issues:string[], requiredFixes:string[], strengths:string[], improvementCandidates:string[]}. " +
            "Approve only when the evidence supports completion."
        },
        {
          role: "user",
          content: JSON.stringify({
            task,
            acceptanceCriteria: plan?.acceptanceCriteria || [],
            changedFiles,
            tests,
            baselineDiff: String(baselineDiff || "").slice(0, 12000),
            diff: String(diff || "").slice(0, 30000)
          })
        }
      ]
    });
    const parsed = parseJson(response.message?.content);
    if (!parsed) {
      return { approved: false, issues: ["Reviewer returned an unreadable result."], requiredFixes: ["Re-run the review after obtaining a machine-readable result."], strengths: [], improvementCandidates: [] };
    }
    return {
      approved: Boolean(parsed.approved),
      issues: Array.isArray(parsed.issues) ? parsed.issues : [],
      requiredFixes: Array.isArray(parsed.requiredFixes) ? parsed.requiredFixes : [],
      strengths: Array.isArray(parsed.strengths) ? parsed.strengths : [],
      improvementCandidates: Array.isArray(parsed.improvementCandidates) ? parsed.improvementCandidates : []
    };
  } catch (error) {
    console.warn("[TARVIS] Review failed:", error.message);
    return { approved: false, issues: ["Independent review failed: " + error.message], requiredFixes: ["Retry the review before declaring the task complete."], strengths: [], improvementCandidates: [] };
  }
}

async function judgeInvestigation({ task, plan, evidence, inspectedFiles, lastAnswer }) {
  try {
    const response = await ollama.chat({
      model: MODEL,
      think: false,
      format: "json",
      options: { temperature: 0.1, num_predict: 800, num_ctx: 8192 },
      messages: [
        {
          role: "system",
          content:
            "You are an evidence judge for a coding investigation. Decide whether the supplied evidence is sufficient " +
            "to answer the user's exact request. Do not guess. Return JSON only: {complete:boolean, missingEvidence:string[], " +
            "reason:string}. If complete is false, name the most useful next evidence to gather."
        },
        {
          role: "user",
          content: JSON.stringify({ task, plan, inspectedFiles, evidence, lastAnswer })
        }
      ]
    });
    const parsed = parseJson(response.message?.content);
    return parsed || { complete: false, missingEvidence: ["The evidence judge returned no usable result."], reason: "Review required." };
  } catch (error) {
    return { complete: false, missingEvidence: ["Evidence judge failed: " + error.message], reason: "Retry investigation." };
  }
}

module.exports = { reviewChanges, judgeInvestigation };
