const { runAgent } = require("./agent/agent");

console.log("RESTORE TEST START");

runAgent(
  "On the laptop, in C:\\Users\\User\\kube-homeassistant-integration\\custom_components\\kube\\kube_lib\\KubeCommands.py, change the exact text \"test_mode_temp\" to \"test_mode\". Do not change anything else. Verify the edit afterward."
)
  .then((r) => console.log("RESULT:", r))
  .catch((e) => console.error("ERROR:", e));
