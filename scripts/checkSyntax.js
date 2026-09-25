const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const ignored = new Set(["node_modules", ".git", "data"]);

function collect(dir) {
  const files = [];

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ignored.has(entry.name)) continue;

    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      files.push(...collect(full));
    } else if (entry.isFile() && full.endsWith(".js")) {
      files.push(full);
    }
  }

  return files;
}

const files = collect(root);
console.log(`Checking ${files.length} JavaScript files...`);

for (const file of files) {
  execFileSync(process.execPath, ["--check", file], {
    stdio: "inherit",
  });
}

console.log("JavaScript syntax check passed.");
