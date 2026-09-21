const { runAgent } = require("./agent/agent");

console.log("REAL TEXT REPLACEMENT TEST START");

runAgent(
  "On the laptop, in C:\\Users\\User\\kube-homeassistant-integration\\custom_components\\kube\\kube_lib\\KubeCommands.py, change the exact text \"test_mode\" to \"test_mode_temp\". Do not change anything else. Verify the edit afterward."
)
  .then((r) => console.log("RESULT:", r))
  .catch((e) => console.error("ERROR:", e));
