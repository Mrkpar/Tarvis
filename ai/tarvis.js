const { chat, chatStream } = require("./ollama");
const { runAgent } = require("../agent/agent");
const fs = require("fs");
const path = require("path");
const { searchMemory } = require("../memory/memoryManager");

let conversation = [];

function loadConversation() {
  const filePath = path.join(__dirname, "../data/conversation.json");

  if (fs.existsSync(filePath)) {
    const savedConversation = fs.readFileSync(filePath, "utf-8");

    conversation = JSON.parse(savedConversation);
  }
}

function saveConversation() {
  const filePath = path.join(__dirname, "../data/conversation.json");

  fs.writeFileSync(filePath, JSON.stringify(conversation, null, 2));
}

async function askTarvis(question) {
  conversation.push({
    role: "user",
    content: question,
  });

  const relevantMemories = searchMemory(question);

  const memoryMessage = {
    role: "system",
    content: `Here is information that may be relevant to the user's question:

${relevantMemories.map((item) => `- ${item.memory}`).join("\n")}`,
  };

  const messagesForQwen = [memoryMessage, ...conversation];

  const response = await chat(messagesForQwen);

  conversation.push({
    role: "assistant",
    content: response,
  });

  saveConversation();

  return response;
}

async function askTarvisStream(question, onChunk) {
  conversation.push({
    role: "user",
    content: question,
  });

  const relevantMemories = searchMemory(question);

  const memoryMessage = {
    role: "system",
    content: `Here is information that may be relevant to the user's question:

${relevantMemories.map((item) => `- ${item.memory}`).join("\n")}`,
  };

  const messagesForQwen = [memoryMessage, ...conversation];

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
  });

  saveConversation();

  return fullResponse;
}

async function askTarvisAgent(task) {
  const response = await runAgent(task);

  conversation.push({
    role: "user",
    content: task,
  });

  conversation.push({
    role: "assistant",
    content: response,
  });

  saveConversation();

  return response;
}

module.exports = {
  loadConversation,
  saveConversation,
  askTarvis,
  askTarvisStream,
  askTarvisAgent,
};

