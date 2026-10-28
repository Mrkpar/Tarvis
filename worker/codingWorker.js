const http = require("http");
const fs = require("fs");
const path = require("path");
const { listDirectory, readFile, writeFile, searchFiles } = require("../agent/tools/filesystem");
const { runCommand } = require("../agent/tools/terminal");
const { listWorkspaces, resolveWorkspacePath } = require("../agent/tools/workspace");
const { gitStatus, gitDiff } = require("../agent/tools/git");
const keepAwake = require("./keepAwake");

const PORT = Number(process.env.TARVIS_CODING_WORKER_PORT || 4100);
const TOKEN = process.env.TARVIS_CODING_WORKER_TOKEN || "";

function authorized(req) {
  if (!TOKEN) return true;
  return req.headers.authorization === `Bearer ${TOKEN}`;
}

const handlers = {
  "/list-directory": async body => listDirectory(body.path),
  "/read-file": async body => readFile(body.path),
  "/write-file": async body => writeFile(body.path, body.content),
  "/write-file-base64": async body => {
    if (typeof body.base64 !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(body.base64)) {
      throw new Error("A valid base64 file payload is required.");
    }
    if (body.base64.length > 112 * 1024 * 1024) throw new Error("Binary upload exceeds the 80 MiB limit.");
    const target = resolveWorkspacePath(body.path);
    const buffer = Buffer.from(body.base64, "base64");
    if (buffer.length > 80 * 1024 * 1024) throw new Error("Binary upload exceeds the 80 MiB limit.");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, buffer);
    return { success: true, path: target, bytes: buffer.length };
  },
  "/edit-file": async body => {
    const content = readFile(body.path);
    const occurrences = content.split(body.oldText).length - 1;
    if (occurrences !== 1) {
      throw new Error(`oldText must occur exactly once; found ${occurrences}`);
    }
    return writeFile(body.path, content.replace(body.oldText, body.newText));
  },
  "/search-files": async body => searchFiles(body.path, body.searchTerm),
  "/run-command": async body => runCommand(body.command, body.cwd),
  "/run-command-long": async body => runCommand(body.command, body.cwd, body.timeoutMs || 900000),
  "/git-status": async body => gitStatus(body.cwd),
  "/git-diff": async body => gitDiff(body.cwd),
  "/list-workspaces": async () => listWorkspaces(),
  "/keep-awake/acquire": async body => keepAwake.acquire(body.source || "default"),
  "/keep-awake/release": async body => keepAwake.release(body.source || "default"),
  "/keep-awake/status": async () => keepAwake.status(),
};

const server = http.createServer((req, res) => {
  if (req.method !== "POST") {
    res.writeHead(405, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "POST required." }));
    return;
  }

  if (!authorized(req)) {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Unauthorized." }));
    return;
  }

  let raw = "";
  req.on("data", chunk => { raw += chunk; });

  req.on("end", async () => {
    try {
      const handler = handlers[req.url];
      if (!handler) throw new Error("Unknown worker endpoint.");

      const body = raw ? JSON.parse(raw) : {};
      const result = await handler(body);

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result));
    } catch (error) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: error.message }));
    }
  });
});

server.listen(PORT, () => {
  console.log(`Tarvis coding worker listening on port ${PORT}`);
  console.log("Approved workspaces:", listWorkspaces());
});
