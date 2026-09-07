const { Ollama } = require("ollama");

const host = process.env.TARVIS_OLLAMA_HOST || "http://127.0.0.1:11434";

const ollama = new Ollama({ host });

async function chat(messages) {
  const response = await ollama.chat({
    model: "qwen3:8b",
    messages: messages,
  });

  return response.message.content;
}

async function chatStream(messages) {
  return await ollama.chat({
    model: "qwen3:8b",
    messages: messages,
    stream: true,
  });
}

module.exports = {
  chat,
  chatStream,
};
