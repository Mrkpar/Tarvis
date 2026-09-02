const fs = require("fs");
const path = require("path");

const ALLOWED_ROOTS = [
  path.resolve("C:\\code"),
  path.resolve("C:\\Users\\User"),
];

function resolveSafe(targetPath) {
  const resolved = path.resolve(targetPath);

  const allowed = ALLOWED_ROOTS.some(
    (root) => resolved === root || resolved.startsWith(root + path.sep),
  );

  if (!allowed) {
    throw new Error(`Access denied. Tarvis cannot access: ${resolved}`);
  }

  return resolved;
}

function listDirectory(directoryPath) {
  const target = resolveSafe(directoryPath);

  const entries = fs.readdirSync(target, {
    withFileTypes: true,
  });

  return entries.map((entry) => ({
    name: entry.name,
    type: entry.isDirectory() ? "directory" : "file",
    path: path.join(target, entry.name),
  }));
}

function readFile(filePath) {
  const target = resolveSafe(filePath);

  if (!fs.existsSync(target)) {
    throw new Error(`File does not exist: ${target}`);
  }

  return fs.readFileSync(target, "utf8");
}

function writeFile(filePath, content) {
  const target = resolveSafe(filePath);

  fs.mkdirSync(path.dirname(target), {
    recursive: true,
  });

  fs.writeFileSync(target, content, "utf8");

  return `File written successfully: ${target}`;
}

function searchFiles(directoryPath, searchTerm) {
  const root = resolveSafe(directoryPath);
  const results = [];

  function walk(current) {
    const entries = fs.readdirSync(current, {
      withFileTypes: true,
    });

    for (const entry of entries) {
      if (
        entry.name === "node_modules" ||
        entry.name === ".git" ||
        entry.name === "__pycache__"
      ) {
        continue;
      }

      const fullPath = path.join(current, entry.name);

      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }

      try {
        const content = fs.readFileSync(fullPath, "utf8");

        if (content.toLowerCase().includes(searchTerm.toLowerCase())) {
          results.push(fullPath);
        }
      } catch {
        // Ignore binary/unreadable files.
      }
    }
  }

  walk(root);

  return results;
}

module.exports = {
  listDirectory,
  readFile,
  writeFile,
  searchFiles,
};
