const http = require("http");
const https = require("https");

function enabled() {
  return Boolean(process.env.TARVIS_CODING_WORKER_URL);
}

function request(endpoint, data = {}, signal) {
  const timeoutMs = endpoint === "/run-command-long"
    ? Number(process.env.TARVIS_MUSIC_RENDER_TIMEOUT_MS || 900000)
    : endpoint === "/run-command" || endpoint === "/write-file-base64"
      ? Number(process.env.TARVIS_CODING_WORKER_COMMAND_TIMEOUT_MS || 120000)
      : Number(process.env.TARVIS_CODING_WORKER_TIMEOUT_MS || 30000);
  const base = process.env.TARVIS_CODING_WORKER_URL;
  if (!base) throw new Error("TARVIS_CODING_WORKER_URL is not configured.");

  const url = new URL(endpoint, base);
  const transport = url.protocol === "https:" ? https : http;
  const body = JSON.stringify(data);

  return new Promise((resolve, reject) => {
    const req = transport.request(
      {
        hostname: url.hostname,
        port: url.port || undefined,
        path: url.pathname,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          ...(process.env.TARVIS_CODING_WORKER_TOKEN
            ? { Authorization: `Bearer ${process.env.TARVIS_CODING_WORKER_TOKEN}` }
            : {}),
        },
        timeout: timeoutMs,
        signal,
      },
      (res) => {
        let responseBody = "";
        res.on("data", chunk => { responseBody += chunk; });
        res.on("end", () => {
          try {
            const parsed = JSON.parse(responseBody);
            if (res.statusCode >= 400) {
              reject(new Error(parsed.error || "Coding worker request failed."));
              return;
            }
            resolve(parsed);
          } catch {
            reject(new Error("Coding worker returned invalid JSON."));
          }
        });
      }
    );

    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy(new Error("Coding worker request timed out after " + timeoutMs + " ms."));
    });
    req.write(body);
    req.end();
  });
}

const listDirectory = (path, signal) => request("/list-directory", { path }, signal);
const readFile = (path, signal) => request("/read-file", { path }, signal);
const writeFile = (path, content, signal) => request("/write-file", { path, content }, signal);
const writeFileBase64 = (path, base64, signal) => request("/write-file-base64", { path, base64 }, signal);
const editFile = (path, oldText, newText, signal) => request("/edit-file", { path, oldText, newText }, signal);
const searchFiles = (path, searchTerm, signal) => request("/search-files", { path, searchTerm }, signal);
const runCommand = (command, cwd, signal) => request("/run-command", { command, cwd }, signal);
const runCommandLong = (command, cwd, timeoutMs = 900000, signal) => request("/run-command-long", { command, cwd, timeoutMs }, signal);
const gitStatus = (cwd, signal) => request("/git-status", { cwd }, signal);
const gitDiff = (cwd, signal) => request("/git-diff", { cwd }, signal);
const listWorkspaces = signal => request("/list-workspaces", {}, signal);
const keepAwakeAcquire = (source = "default") => request("/keep-awake/acquire", { source });
const keepAwakeRelease = (source = "default") => request("/keep-awake/release", { source });
const keepAwakeStatus = () => request("/keep-awake/status");

async function buildRepoMap(root, options = {}) {
  const maxFiles = Number.isInteger(options.maxFiles) ? options.maxFiles : 250;
  const maxFileChars = Number.isInteger(options.maxFileChars) ? options.maxFileChars : 12000;
  const ignored = new Set(["node_modules", ".git", ".gradle", ".idea", "__pycache__", "dist", "build"]);
  const sourceExtensions = new Set([
    "js", "jsx", "ts", "tsx", "json", "md", "mjs", "cjs",
    "py", "java", "kt", "kts", "go", "rs", "cs", "cpp", "h", "hpp", "css", "html"
  ]);
  const files = [];
  const symbols = [];

  async function walk(dir) {
    if (files.length >= maxFiles) return;

    const result = await listDirectory(dir);
    const entries = Array.isArray(result)
      ? result
      : (result.entries || result.result || []);

    for (const entry of entries) {
      if (files.length >= maxFiles) break;

      const name = entry.name || "";
      if (ignored.has(name)) continue;

      const fullPath =
        entry.path ||
        `${dir.replace(/[\\\\/]$/, "")}\\${name}`;

      if (entry.type === "directory") {
        await walk(fullPath);
        continue;
      }

      const ext = name.toLowerCase().split(".").pop();
      if (!sourceExtensions.has(ext)) continue;

      files.push(fullPath);

      try {
        const raw = await readFile(fullPath);
        const content = typeof raw === "string" ? raw : (raw.content || "");
        const preview = content.slice(0, maxFileChars);
        const found = [];

        if (["js", "jsx", "ts", "tsx", "mjs", "cjs"].includes(ext)) {
          for (const m of preview.matchAll(
            /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|(?:export\s+)?class\s+([A-Za-z_$][\w$]*)|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(/g
          )) {
            found.push(m[1] || m[2] || m[3]);
          }
        } else if (ext === "py") {
          for (const m of preview.matchAll(
            /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)|^\s*class\s+([A-Za-z_]\w*)/gm
          )) {
            found.push(m[1] || m[2]);
          }
        } else if (ext === "java" || ext === "kt" || ext === "kts") {
          for (const m of preview.matchAll(
            /(?:class|interface|object|fun)\s+([A-Za-z_]\w*)/g
          )) {
            found.push(m[1]);
          }
        }

        symbols.push({
          path: fullPath,
          symbols: [...new Set(found)].slice(0, 40),
        });
      } catch {
        symbols.push({ path: fullPath, symbols: [] });
      }
    }
  }

  await walk(root);

  return {
    root,
    fileCount: files.length,
    truncated: files.length >= maxFiles,
    files: symbols,
  };
}

module.exports = {
  enabled,
  listDirectory,
  readFile,
  writeFile,
  writeFileBase64,
  editFile,
  searchFiles,
  runCommand,
  runCommandLong,
  gitStatus,
  gitDiff,
  listWorkspaces,
  keepAwakeAcquire,
  keepAwakeRelease,
  keepAwakeStatus,
  buildRepoMap,
};
