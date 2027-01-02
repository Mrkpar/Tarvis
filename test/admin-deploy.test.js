const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");

const root = path.resolve(__dirname, "..");

test("owner deployment scripts have valid syntax", () => {
  assert.doesNotThrow(() => execFileSync(process.execPath, ["--check", path.join(root, "scripts/adminDeploy.js")]));
  assert.doesNotThrow(() => execFileSync("bash", ["-n", path.join(root, "scripts/installAdminDeploy.sh")]));
});
