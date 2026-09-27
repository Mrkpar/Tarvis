const fs = require("fs");
const path = require("path");

function buildRepoMap(root, options = {}) {
  const maxFiles = Number.isInteger(options.maxFiles) ? options.maxFiles : 250;
  const maxFileChars = Number.isInteger(options.maxFileChars) ? options.maxFileChars : 12000;
  const ignored = new Set(["node_modules", ".git", ".gradle", ".idea", "__pycache__", "dist", "build"]);
  const files = [];
  const symbols = [];

  function walk(dir) {
    if (files.length >= maxFiles) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (files.length >= maxFiles || ignored.has(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      const ext = entry.name.toLowerCase().split(".").pop();
      if (!["js","jsx","ts","tsx","json","md","mjs","cjs","py","java","kt","kts","go","rs","cs","cpp","h","hpp","css","html"].includes(ext)) continue;
      files.push(fullPath);
      try {
        const content = fs.readFileSync(fullPath, "utf8").slice(0, maxFileChars);
        const found = [];
        for (const re of [
          /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g,
          /(?:export\s+)?class\s+([A-Za-z_$][\w$]*)/g,
          /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(/g,
          /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/gm,
          /^\s*class\s+([A-Za-z_]\w*)/gm
        ]) for (const m of content.matchAll(re)) found.push(m[1]);
        symbols.push({ path: fullPath, symbols: [...new Set(found)].slice(0, 40) });
      } catch {
        symbols.push({ path: fullPath, symbols: [] });
      }
    }
  }
  walk(root);
  return { root, fileCount: files.length, truncated: files.length >= maxFiles, files: symbols };
}

module.exports = { buildRepoMap };
