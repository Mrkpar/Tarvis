const http = require("http");
const https = require("https");

function enabled() {
  return Boolean(process.env.TARVIS_CODING_WORKER_URL);
}

function request(endpoint, data = {}) {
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
        timeout: 130000,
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
    req.on("timeout", () => req.destroy(new Error("Coding worker request timed out.")));
    req.write(body);
    req.end();
  });
}

const listDirectory = path => request("/list-directory", { path });
const readFile = path => request("/read-file", { path });
const writeFile = (path, content) => request("/write-file", { path, content });
const editFile = (path, oldText, newText) => request("/edit-file", { path, oldText, newText });
const searchFiles = (path, searchTerm) => request("/search-files", { path, searchTerm });
const runCommand = (command, cwd) => request("/run-command", { command, cwd });
const gitStatus = cwd => request("/git-status", { cwd });
const gitDiff = cwd => request("/git-diff", { cwd });
const listWorkspaces = () => request("/list-workspaces");
const keepAwakeAcquire = (source = "default") => request("/keep-awake/acquire", { source });
const keepAwakeRelease = (source = "default") => request("/keep-awake/release", { source });
const keepAwakeStatus = () => request("/keep-awake/status");

module.exports = {
  enabled,
  listDirectory,
  readFile,
  writeFile,
  editFile,
  searchFiles,
  runCommand,
  gitStatus,
  gitDiff,
  listWorkspaces,
  keepAwakeAcquire,
  keepAwakeRelease,
  keepAwakeStatus,
};
