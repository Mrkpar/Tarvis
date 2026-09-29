const { Ollama } = require("ollama");

const DEFAULT_PROVIDERS = ["openai", "anthropic", "gemini", "ollama"];
const DEFAULT_OPENAI_MODEL = "gpt-5.6-luna";
const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-4-6";
const DEFAULT_GEMINI_MODEL = "gemini-3.6-flash";
const DEFAULT_OLLAMA_MODEL = process.env.TARVIS_MODEL || "qwen3:8b";

function providers() {
  return String(process.env.TARVIS_ARCHITECT_PROVIDERS || DEFAULT_PROVIDERS.join(","))
    .split(",").map(value => value.trim().toLowerCase()).filter(Boolean);
}

function clip(value, max = 12000) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return text.length > max ? text.slice(0, max) + "\n[architect context clipped]" : text;
}

function parseJson(text) {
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

function normalize(result, provider, model) {
  const parsed = typeof result === "object" ? result : parseJson(result);
  if (!parsed || typeof parsed !== "object") {
    throw new Error(provider + " architect returned invalid JSON.");
  }
  const decision = ["CONTINUE", "NEEDS_OWNER", "STOP"].includes(parsed.decision)
    ? parsed.decision
    : "CONTINUE";
  return {
    provider,
    model,
    decision,
    guidance: String(parsed.guidance || "").trim(),
    actions: Array.isArray(parsed.actions) ? parsed.actions.map(String).slice(0, 12) : [],
    ownerQuestion: String(parsed.ownerQuestion || "").trim(),
    improvement: {
      needed: Boolean(parsed.improvement?.needed),
      candidate: String(parsed.improvement?.candidate || "").trim(),
      reason: String(parsed.improvement?.reason || "").trim()
    },
    raw: parsed
  };
}

function buildPrompt({ task, reason, question, evidence, plan, diff }) {
  return [
    "You are the Architect for Tarvis, an autonomous personal assistant.",
    "Tarvis has reached a blocker while trying to complete a user task.",
    "Your job is to unblock Tarvis with concrete technical guidance, not to take over implementation.",
    "",
    "IMPORTANT:",
    "- Base your answer only on the supplied evidence.",
    "- Do not invent files, APIs, test results, or repository facts.",
    "- Prefer the smallest safe change that resolves the actual blocker.",
    "- If the blocker is a genuine product/owner decision, choose NEEDS_OWNER instead of guessing.",
    "- If Tarvis should stop for safety or ambiguity, choose STOP.",
    "- If the problem reveals a reusable weakness in Tarvis, identify an improvement candidate.",
    "",
    "Return JSON only:",
    '{"decision":"CONTINUE|NEEDS_OWNER|STOP","guidance":"...","actions":["..."],"ownerQuestion":"...","improvement":{"needed":true,"candidate":"...","reason":"..."}}',
    "",
    "USER TASK:",
    task,
    "",
    "WHY TARVIS ESCALATED:",
    reason,
    "",
    "TARVIS QUESTION:",
    question,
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

async function callOpenAI(prompt) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("OPENAI_API_KEY is not configured.");
  const model = process.env.TARVIS_ARCHITECT_OPENAI_MODEL || DEFAULT_OPENAI_MODEL;
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Authorization": "Bearer " + key,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      input: prompt,
      max_output_tokens: 1800
    })
  });
  const data = await response.json();
  if (!response.ok) throw new Error("OpenAI HTTP " + response.status + ": " + (data.error?.message || "request failed"));
  const text = data.output_text || (data.output || [])
    .flatMap(item => item.content || [])
    .map(item => item.text || "")
    .join("");
  return { text, model, usage: data.usage || null };
}

async function callAnthropic(prompt) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("ANTHROPIC_API_KEY is not configured.");
  const model = process.env.TARVIS_ARCHITECT_ANTHROPIC_MODEL || DEFAULT_ANTHROPIC_MODEL;
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      max_tokens: 1800,
      system: "You are Tarvis's technical Architect. Return only the requested JSON.",
      messages: [{ role: "user", content: prompt }]
    })
  });
  const data = await response.json();
  if (!response.ok) throw new Error("Anthropic HTTP " + response.status + ": " + (data.error?.message || "request failed"));
  const text = (data.content || []).map(item => item.text || "").join("");
  return { text, model, usage: data.usage || null };
}

async function callGemini(prompt) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY is not configured.");
  const model = process.env.TARVIS_ARCHITECT_GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  const response = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent",
    {
      method: "POST",
      headers: {
        "x-goog-api-key": key,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: "You are Tarvis's technical Architect. Return only the requested JSON." }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json", maxOutputTokens: 1800 }
      })
    }
  );
  const data = await response.json();
  if (!response.ok) throw new Error("Gemini HTTP " + response.status + ": " + (data.error?.message || "request failed"));
  const text = (data.candidates || [])
    .flatMap(candidate => candidate.content?.parts || [])
    .map(part => part.text || "")
    .join("");
  return { text, model, usage: data.usageMetadata || null };
}

async function callOllama(prompt) {
  const model = process.env.TARVIS_ARCHITECT_OLLAMA_MODEL || DEFAULT_OLLAMA_MODEL;
  const host = process.env.TARVIS_OLLAMA_HOST || "http://127.0.0.1:11434";
  const ollama = new Ollama({ host });
  const response = await ollama.chat({
    model,
    think: false,
    format: "json",
    options: { temperature: 0.1, num_predict: 1800, num_ctx: 8192 },
    messages: [
      { role: "system", content: "You are Tarvis's technical Architect. Return only the requested JSON." },
      { role: "user", content: prompt }
    ]
  });
  return { text: response.message?.content || "", model, usage: null };
}

async function askArchitect(input) {
  const prompt = buildPrompt(input);
  const failures = [];

  for (const provider of providers()) {
    try {
      let result;
      if (provider === "openai") result = await callOpenAI(prompt);
      else if (provider === "anthropic") result = await callAnthropic(prompt);
      else if (provider === "gemini") result = await callGemini(prompt);
      else if (provider === "ollama") result = await callOllama(prompt);
      else continue;

      const answer = normalize(result.text, provider, result.model);
      return { ...answer, usage: result.usage, failures };
    } catch (error) {
      failures.push({ provider, error: error.message });
      console.warn("[TARVIS ARCHITECT] " + provider + " unavailable: " + error.message);
    }
  }

  const error = new Error("No configured Architect provider was available.");
  error.failures = failures;
  throw error;
}

module.exports = { askArchitect, providers };
