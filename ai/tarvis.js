const { chat, chatStream } = require("./ollama");
const { runAgent } = require("../agent/agent");
const fs = require("fs");
const path = require("path");
const { searchMemory } = require("../memory/memoryManager");
const { getSettings } = require("../settings/settingsManager");

let conversation = [];

function loadConversation() {
  const filePath = path.join(__dirname, "../data/conversation.json");

  if (fs.existsSync(filePath)) {
    const savedConversation = fs.readFileSync(filePath, "utf-8");

    conversation = JSON.parse(savedConversation);
  }
}

function getConversation() {
  return conversation.map((message) => ({ ...message }));
}

function saveConversation() {
  const filePath = path.join(__dirname, "../data/conversation.json");

  fs.writeFileSync(filePath, JSON.stringify(conversation, null, 2));
}

function createContextMessage(question) {
  const relevantMemories = searchMemory(question);
  const settings = getSettings();

  return {
    role: "system",
    content: `You are Tarvis, a personalized AI assistant.

Your current settings are:
${Object.entries(settings)
  .map(([name, value]) => `- ${name}: ${value}`)
  .join("\n")}

Treat these settings as facts about your current configuration.
If the user asks about your settings, answer using the current values above.

Write your responses in a clear, visually readable format.

Formatting rules:
- Use short paragraphs and leave a blank line between different ideas.
- Do not put the entire response into one large block of text.
- Use bullet points or numbered lists when presenting multiple items.
- Use short headings when an answer has several distinct sections.
- Avoid using large blocks of asterisks or other repeated characters as separators.
- Keep explanations easy to scan and naturally structured.
- Use code blocks for code when appropriate.

Here is information that may be relevant to the user's question:

${relevantMemories.map((item) => `- ${item.memory}`).join("\n")}`,
  };
}

async function askTarvis(question) {
  conversation.push({
    role: "user",
    content: question,
    timestamp: new Date().toISOString(),
  });

  const contextMessage = createContextMessage(question);

  const messagesForQwen = [contextMessage, ...conversation];

  const response = await chat(messagesForQwen);

  conversation.push({
    role: "assistant",
    content: response,
    timestamp: new Date().toISOString(),
  });

  saveConversation();

  return response;
}

async function askTarvisStream(question, onChunk) {
  conversation.push({
    role: "user",
    content: question,
  });

  const contextMessage = createContextMessage(question);

  const messagesForQwen = [contextMessage, ...conversation];

  const stream = await chatStream(messagesForQwen);

  let fullResponse = "";

  for await (const chunk of stream) {
    const text = chunk.message.content;

    fullResponse += text;

    onChunk(text);
  }

  conversation.push({
    role: "assistant",
    content: fullResponse,
    timestamp: new Date().toISOString(),
  });

  saveConversation();

  return fullResponse;
}

async function askTarvisAgent(task) {
  const response = await runAgent(task);

  conversation.push({
    role: "user",
    content: task,
    timestamp: new Date().toISOString(),
  });

  conversation.push({
    role: "assistant",
    content: response,
    timestamp: new Date().toISOString(),
  });

  saveConversation();

  return response;
}

module.exports = {
  loadConversation,
  getConversation,
  saveConversation,
  askTarvis,
  askTarvisStream,
  askTarvisAgent,
};

