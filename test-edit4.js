const { runAgent } = require("./agent/agent");

console.log("GENERAL CODE EDIT TEST START");

runAgent(
  "On the laptop, in C:\\Users\\User\\kube-homeassistant-integration\\custom_components\\kube\\kube_lib\\KubeCommands.py, change the open_door_async function so that its parameter test_mode has a default value of False. Do not change anything else. Verify the edit afterward."
)
  .then((r) => console.log("RESULT:", r))
  .catch((e) => console.error("ERROR:", e));
