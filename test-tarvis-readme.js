const { runAgent } = require("./agent/agent");

runAgent(
  "Create a README.md in your own project folder C:\\code\\Tarvis. Inspect the Tarvis project first and write a README describing what Tarvis is, its purpose, architecture, main components, technologies used, how it works, and how to run it. Base the README on the actual project files. Do not modify or delete any existing files. Verify that README.md was created successfully.",
  { maxSteps: 20 }
)
  .then(result => console.log("RESULT:", result))
  .catch(error => console.error("ERROR:", error));
