const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const FIREBASE_PROJECT = "tarvis-d3194";
const SERVICE = "tarvis";
const CREDENTIALS = path.join(ROOT, "credentials", "firebase-service-account.json");
const STATUS_DIR = path.join(require("os").homedir(), ".tarvis");
const STATUS_FILE = path.join(STATUS_DIR, "deploy-status.json");

const ALLOWED_ACTIONS = new Set(["pull", "hosting", "restart", "all"]);

function writeStatus(data) {
  fs.mkdirSync(STATUS_DIR, { recursive: true });
  fs.writeFileSync(STATUS_FILE, JSON.stringify({
    ...data,
    updatedAt: new Date().toISOString(),
  }, null, 2));
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, {
      cwd: ROOT,
      env: {
        ...process.env,
        ...options.env,
      },
      maxBuffer: 1024 * 1024 * 8,
      timeout: options.timeout || 15 * 60 * 1000,
    }, (error, stdout, stderr) => {
      if (error) {
        const details = [stdout, stderr].filter(Boolean).join("\n").trim();
        const wrapped = new Error(details || error.message);
        wrapped.code = error.code;
        wrapped.stdout = stdout;
        wrapped.stderr = stderr;
        return reject(wrapped);
      }

      resolve({
        stdout: stdout.trim(),
        stderr: stderr.trim(),
      });
    });
  });
}

function shortSha() {
  try {
    return require("child_process")
      .execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT })
      .toString()
      .trim();
  } catch {
    return "unknown";
  }
}

async function pull() {
  return run("git", ["pull", "--ff-only", "origin", "main"], { timeout: 5 * 60 * 1000 });
}

async function installDependencies() {
  return run("npm", ["install", "--omit=dev"], { timeout: 10 * 60 * 1000 });
}

async function deployHosting() {
  if (!fs.existsSync(CREDENTIALS)) {
    throw new Error("Firebase service account credentials are missing on Berry.");
  }

  return run("firebase", [
    "deploy",
    "--only",
    "hosting",
    "--project",
    FIREBASE_PROJECT,
    "--non-interactive",
    "-m",
    "Tarvis owner deployment",
  ], {
    timeout: 15 * 60 * 1000,
    env: {
      GOOGLE_APPLICATION_CREDENTIALS: CREDENTIALS,
    },
  });
}

async function restart() {
  return run("sudo", ["-n", "/usr/bin/systemctl", "restart", SERVICE, "--no-block"], {
    timeout: 30 * 1000,
  });
}

async function main() {
  const action = process.argv[2];

  if (!ALLOWED_ACTIONS.has(action)) {
    console.error("Usage: node scripts/adminDeploy.js <pull|hosting|restart|all>");
    process.exitCode = 2;
    return;
  }

  const results = [];

  writeStatus({
    state: "running",
    action,
    startedAt: new Date().toISOString(),
    build: shortSha(),
    results: [],
  });

  try {
    if (action === "pull" || action === "all") {
      const result = await pull();
      results.push({
        action: "pull",
        output: result.stdout || result.stderr || "Git pull completed.",
      });

      if (action === "all") {
        const install = await installDependencies();
        results.push({
          action: "dependencies",
          output: install.stdout || install.stderr || "Dependencies installed.",
        });
      }
    }

    if (action === "hosting" || action === "all") {
      const result = await deployHosting();
      results.push({
        action: "hosting",
        output: result.stdout || result.stderr || "Firebase Hosting deployment completed.",
      });
    }

    if (action === "restart" || action === "all") {
      const result = await restart();
      results.push({
        action: "restart",
        output: result.stdout || result.stderr || "Tarvis restart requested.",
      });
    }

    const payload = {
      success: true,
      action,
      build: shortSha(),
      results,
    };

    writeStatus({
      state: "completed",
      ...payload,
    });

    console.log(JSON.stringify(payload));
  } catch (error) {
    const payload = {
      success: false,
      action,
      build: shortSha(),
      error: error.message,
      stdout: error.stdout || "",
      stderr: error.stderr || "",
    };

    writeStatus({
      state: "failed",
      ...payload,
    });

    console.error(JSON.stringify(payload));
    process.exitCode = 1;
  }
}

main();
