const { Ollama } = require("ollama");

const host = process.env.TARVIS_OLLAMA_HOST || "http://127.0.0.1:11434";
const MODEL =
  process.env.TARVIS_MUSIC_MODEL ||
  process.env.TARVIS_MODEL ||
  process.env.TARVIS_CODY_MODEL ||
  "qwen3:8b";

const ollama = new Ollama({ host });

const MAX_PROMPT_LENGTH = 400;
const DEFAULT_DURATION_MINUTES = 60;
const DEFAULT_TRACK_MINUTES = 3;

function parseDuration(request) {
  const text = String(request || "").toLowerCase();

  const hourMatch = text.match(/(\d+(?:[.,]\d+)?)\s*(?:hours?|hrs?|h)\b/);
  if (hourMatch) return Math.max(1, Math.round(Number(hourMatch[1].replace(",", ".")) * 60));

  const minuteMatch = text.match(/(\d+)\s*(?:minutes?|mins?|min)\b/);
  if (minuteMatch) return Math.max(1, Number(minuteMatch[1]));

  return DEFAULT_DURATION_MINUTES;
}

function calculatePlan(request, options = {}) {
  const durationMinutes = Number.isFinite(options.durationMinutes)
    ? Math.max(1, Math.round(options.durationMinutes))
    : parseDuration(request);

  const trackMinutes = Number.isFinite(options.trackMinutes)
    ? Math.max(1, Number(options.trackMinutes))
    : DEFAULT_TRACK_MINUTES;

  const tracksNeeded = Math.max(1, Math.ceil(durationMinutes / trackMinutes));
  const generationsNeeded = Math.max(1, Math.ceil(tracksNeeded / 2));

  return {
    durationMinutes,
    trackMinutes,
    tracksNeeded,
    generationsNeeded,
  };
}

function cleanPrompt(value) {
  return String(value || "")
    .replace(/\\n/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function validatePrompts(prompts, expectedCount) {
  if (!Array.isArray(prompts) || prompts.length !== expectedCount) {
    throw new Error(
      `Music Director returned ${Array.isArray(prompts) ? prompts.length : 0} prompts; expected ${expectedCount}.`
    );
  }

  const cleaned = prompts.map(cleanPrompt);

  cleaned.forEach((prompt, index) => {
    if (!prompt) throw new Error(`Music prompt ${index + 1} is empty.`);
    if (prompt.length > MAX_PROMPT_LENGTH) {
      throw new Error(
        `Music prompt ${index + 1} is ${prompt.length} characters; maximum is ${MAX_PROMPT_LENGTH}.`
      );
    }
  });

  const unique = new Set(cleaned.map((p) => p.toLowerCase()));
  if (unique.size < Math.ceil(cleaned.length * 0.8)) {
    throw new Error("Music Director produced too many near-duplicate prompts.");
  }

  return cleaned;
}

function parseJson(text) {
  const raw = String(text || "").trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;

  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error("Music Director returned invalid JSON.");
  }
}

async function createMusicPlan({ request, durationMinutes, trackMinutes } = {}) {
  if (typeof request !== "string" || !request.trim()) {
    throw new Error("Music request must be a non-empty string.");
  }

  const plan = calculatePlan(request, { durationMinutes, trackMinutes });

  const system = [
    "You are Tarvis Music Director.",
    "Turn one user music request into a coherent playlist-generation plan for Brev.ai.",
    "",
    `The target is about ${plan.durationMinutes} minutes.`,
    `Expected average song length is about ${plan.trackMinutes} minutes.`,
    `Brev normally creates TWO different songs from each generation.`,
    `Therefore create exactly ${plan.generationsNeeded} distinct Brev prompts.`,
    "",
    "Every prompt must be 400 characters or fewer.",
    "Every prompt must describe the same overall musical identity while intentionally varying details.",
    "Vary arrangement, instrumentation, rhythm, energy, atmosphere, texture, melodic focus, dynamics, or setting between prompts.",
    "Do NOT merely rewrite the same prompt with synonyms.",
    "The prompts are independent generation instructions, not metadata or explanations.",
    "Do not include numbering in the prompt text.",
    "If the user requests instrumental music, make the prompts instrumental. Otherwise follow the user's vocal/lyrical request.",
    "",
    "Return ONLY valid JSON in this exact shape:",
    '{"prompts":["prompt 1","prompt 2"]}',
  ].join("\n");

  const response = await ollama.chat({
    model: MODEL,
    think: false,
    options: {
      temperature: 0.8,
      num_predict: Math.min(5000, 350 + plan.generationsNeeded * 120),
      num_ctx: 8192,
    },
    messages: [
      { role: "system", content: system },
      {
        role: "user",
        content:
          String(request).trim() +
          `\n\nCreate exactly ${plan.generationsNeeded} varied prompts now.`,
      },
    ],
  });

  const parsed = parseJson(response.message?.content);
  const prompts = validatePrompts(parsed.prompts, plan.generationsNeeded);

  return {
    success: true,
    request: request.trim(),
    durationMinutes: plan.durationMinutes,
    trackMinutes: plan.trackMinutes,
    tracksNeeded: plan.tracksNeeded,
    generationsNeeded: plan.generationsNeeded,
    expectedTracksFromBrev: plan.generationsNeeded * 2,
    prompts,
    promptLengths: prompts.map((p) => p.length),
    arrangementRule:
      "Keep the two songs produced by one prompt separated in the final playlist; do not place a generated pair consecutively.",
  };
}

module.exports = {
  createMusicPlan,
  calculatePlan,
  MAX_PROMPT_LENGTH,
};
