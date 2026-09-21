const { runAgent } = require("./agent/agent");

runAgent(
  "Improve the existing README.md in your own project folder C:\\code\\Tarvis. First inspect the actual Tarvis project files, especially package.json, agent/agent.js, and the other relevant source files. Then rewrite README.md so it accurately documents what Tarvis actually is, its purpose, architecture, components, technologies, tools/capabilities, how the agent works, and how to run it. Use only information that you can verify from the actual files. Do not invent components, commands, interfaces, or functionality. Do not modify or delete any files other than README.md. Verify README.md after writing it.",
  { maxSteps: 20 }
)
  .then(result => console.log("RESULT:", result))
  .catch(error => console.error("ERROR:", error));
