const { Ollama } = require("ollama");

const ollama = new Ollama();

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