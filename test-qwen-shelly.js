const { Ollama } = require("ollama");
const { getToolDefinitions } = require("./agent/toolRegistry");

const ollama = new Ollama();

const tools = getToolDefinitions().filter(tool =>
  tool.function.name === "shelly_garden_control"
);

console.log("AVAILABLE TOOL:");
console.log(JSON.stringify(tools, null, 2));

console.log("\nASKING QWEN...\n");

ollama.chat({
  model: "qwen3:8b",
  messages: [
    {
      role: "system",
      content:
        "You are Tarvis. You have a real tool that controls the user's garden lights. " +
        "When asked to turn on the garden lights, you MUST call shelly_garden_control " +
        "with action on. Do not answer with prose."
    },
    {
      role: "user",
      content: "Turn on the garden lights."
    }
  ],
  tools,
  think: false
})
.then(response => {
  console.log("QWEN RESPONSE:");
  console.log(JSON.stringify(response.message, null, 2));
})
.catch(error => {
  console.error("ERROR:");
  console.error(error);
});
