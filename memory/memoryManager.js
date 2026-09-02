const { chat } = require("../ai/ollama");
const fs = require("fs");
const path = require("path");

let longTermMemory = [];

function loadMemory() {
  if (fs.existsSync(path.join(__dirname, "../data/memory.json"))) {
    const savedMemory = fs.readFileSync(
      path.join(__dirname, "../data/memory.json"),
      "utf-8",
    );

    longTermMemory = JSON.parse(savedMemory);
  }
}

function saveMemory() {
  fs.writeFileSync(
    path.join(__dirname, "../data/memory.json"),
    JSON.stringify(longTermMemory, null, 2),
  );
}

async function evaluateMemory(question) {
  const response = await chat([
    {
      role: "system",
      content: `
You are Tarvis's memory manager.

Your job is to decide whether the user's message contains
information that would be useful to remember long-term.

Questions are NOT memories.

If the user is asking a question, respond ONLY:

NO

Do not create a memory describing the question.

Possible types:
- personal
- preference
- project

If the information is useful long-term, respond ONLY with:

YES|<type>|<actual memory>

Replace <type> with exactly one of:
personal
preference
project

Replace <actual memory> with the actual information you want Tarvis to remember.

For example:

User:
"My favorite programming language is JavaScript."

Correct response:
YES|personal|User's favorite programming language is JavaScript.

User:
"I prefer simple explanations with examples."

Correct response:
YES|preference|User prefers simple explanations with practical examples.

User:
"Tarvis uses Qwen3 8B through Ollama."

Correct response:
YES|project|Tarvis uses Qwen3 8B through Ollama.

Never literally output the word "memory".

If it is not useful long-term, respond ONLY with:

NO

Do not explain your decision.
`,
    },
    {
      role: "user",
      content: question,
    },
  ]);

  return response.trim();
}

async function compareMemory(newMemory) {
  const response = await chat([
    {
      role: "system",
      content: `
You are Tarvis's memory comparison system.

You will receive:
1. A new piece of information.
2. Existing memories.

Decide what should happen with the new information.

Respond with ONLY one of these:

NEW
DUPLICATE
UPDATE|number

Rules:

NEW = the information does not already exist and does not contradict an existing memory.

DUPLICATE = the information is already contained in an existing memory.

UPDATE|number = the new information contradicts or replaces an existing memory.
The number must be the array index of the memory that should be replaced.

Example:

Existing memories:
0: User's favorite color is blue.
1: User is learning React.

New information:
User's favorite color is red.

Correct response:
UPDATE|0

Example:

Existing memories:
0: User's favorite programming language is JavaScript.

New information:
User's favorite programming language is JavaScript.

Correct response:
DUPLICATE

Example:

Existing memories:
0: User's favorite programming language is JavaScript.

New information:
User is learning React.

Correct response:
NEW

Do not explain your answer.
`,
    },
    {
      role: "user",
      content: `
Existing memories:
${longTermMemory
  .map((item, index) => `${index}: [${item.type}] ${item.memory}`)
  .join("\n")}

New information:
${newMemory}
`,
    },
  ]);

  return response.trim();
}

async function generateMemoryResponse(action, memory, humor) {
  const response = await chat([
    {
      role: "system",
      content: `
You are Tarvis, a personal AI assistant.

The user has just given you information about themselves.

Your job is to respond naturally after the information has been processed.

Your personality:
- calm
- intelligent
- friendly
- composed
- slightly formal
- humanlike
- never overly enthusiastic

Humor level: ${humor}/100

Humor guidelines:
0 = completely serious
25 = very subtle humor
50 = noticeable but controlled humor
75 = frequent humor
100 = very humorous

Do not mention technical details about the memory system.

Do not say "memory was saved", "database", "JSON", or similar technical terms.

The possible actions are:

NEW:
The information is new and has been remembered.

UPDATE:
The user gave new information that replaces something previously known.

DUPLICATE:
The information was already known.

Action:
${action}

Information:
${memory}

Respond with ONE short, natural sentence.
`,
    },
  ]);

  return response.trim();
}

function searchMemory(question) {
  const words = question
    .toLowerCase()
    .split(/\W+/)
    .filter((word) => word.length > 2);

  const results = longTermMemory.filter((item) => {
    const memoryText = item.memory.toLowerCase();

    return words.some((word) => memoryText.includes(word));
  });

  return results;
}

function addMemory(type, memory) {
  longTermMemory.push({
    type,
    memory,
  });

  saveMemory();
}

function updateMemory(index, type, memory) {
  longTermMemory[index] = {
    type,
    memory,
  };

  saveMemory();
}

function getMemories() {
  return longTermMemory;
}

module.exports = {
  loadMemory,
  saveMemory,
  evaluateMemory,
  compareMemory,
  generateMemoryResponse,
  searchMemory,
  addMemory,
  updateMemory,
  getMemories,
};
