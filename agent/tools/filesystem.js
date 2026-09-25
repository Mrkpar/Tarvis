const fs = require("fs");
const path = require("path");
const { resolveWorkspacePath } = require("./workspace");

function resolveSafe(targetPath) {
  return resolveWorkspacePath(targetPath);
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

  if (fs.statSync(target).isDirectory()) {
    throw new Error(`Path is a directory, not a file: ${target}`);
  }

  return fs.readFileSync(target, "utf8");
}

function writeFile(filePath, content) {
  const target = resolveSafe(filePath);

  fs.mkdirSync(path.dirname(target), {
    recursive: true,
  });

  fs.writeFileSync(target, content, "utf8");

  return {
    success: true,
    path: target,
    message: "File written successfully.",
  };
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
        entry.name === "__pycache__" ||
        entry.name === ".idea" ||
        entry.name === ".gradle"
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

        if (content.toLowerCase().includes(String(searchTerm).toLowerCase())) {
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
