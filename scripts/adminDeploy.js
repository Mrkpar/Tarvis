const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const FIREBASE_PROJECT = "tarvis-d3194";
const SERVICE = "tarvis";
const SIGNAL_ROOT = process.env.TARVIS_PROJECT_SIGNAL_DIR || "/home/tarvis/project-signal";
const SIGNAL_BRANCH = process.env.TARVIS_PROJECT_SIGNAL_BRANCH || "feature/multi-topic-studio-foundation";
const SIGNAL_SERVICE = "project-signal";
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
      cwd: options.cwd || ROOT,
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

function assertCleanWorkingTree() {
  const output = require("child_process")
    .execFileSync(
      "git",
      ["status", "--porcelain", "--untracked-files=all"],
      { cwd: ROOT }
    )
    .toString()
    .trim();

  if (output) {
    throw new Error(
      "Berry has uncommitted or untracked files. Deployment was stopped so Web can remain tied to an exact Git revision."
    );
  }
}

const DEPLOYMENT_VERSION_FILE = path.join(ROOT, "public", "deployment-version.json");
const COMPONENT_DEPLOYMENT_FILE = path.join(STATUS_DIR, "component-deployments.json");

function recordComponentDeployment(component, build, deployedAt = new Date().toISOString()) {
  fs.mkdirSync(STATUS_DIR, { recursive: true });
  let metadata = {};
  try {
    if (fs.existsSync(COMPONENT_DEPLOYMENT_FILE)) {
      metadata = JSON.parse(fs.readFileSync(COMPONENT_DEPLOYMENT_FILE, "utf8"));
    }
  } catch {
    metadata = {};
  }
  metadata[component] = { build, deployedAt };
  fs.writeFileSync(COMPONENT_DEPLOYMENT_FILE, JSON.stringify(metadata, null, 2) + "\n", "utf8");
}

function writeDeploymentVersion() {
  const build = shortSha();

  if (build === "unknown") {
    throw new Error("Could not determine the Git revision for the Web deployment.");
  }

  fs.writeFileSync(
    DEPLOYMENT_VERSION_FILE,
    JSON.stringify({
      build,
      deployedAt: new Date().toISOString(),
    }, null, 2) + "\n",
    "utf8"
  );

  return build;
}

function removeDeploymentVersionFile() {
  try {
    if (fs.existsSync(DEPLOYMENT_VERSION_FILE)) {
      fs.unlinkSync(DEPLOYMENT_VERSION_FILE);
    }
  } catch (error) {
    console.warn("[DEPLOYMENT VERSION] Could not remove temporary file:", error.message);
  }
}

async function pull() {
  return run("git", ["pull", "--ff-only", "origin", "main"], { timeout: 5 * 60 * 1000 });
}

async function installDependencies() {
  return run("npm", ["install", "--omit=dev"], { timeout: 10 * 60 * 1000 });
}

function assertSignalWorkingTreeClean() {
  if (!fs.existsSync(path.join(SIGNAL_ROOT, ".git"))) {
    throw new Error("Project Signal Git checkout was not found at " + SIGNAL_ROOT + ".");
  }
  const output = require("child_process")
    .execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: SIGNAL_ROOT })
    .toString()
    .trim();
  if (output) {
    throw new Error("Project Signal has uncommitted or untracked files. Its deployment was stopped to protect local data.");
  }
}

async function waitForProjectSignalHealth(timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "Health endpoint did not respond.";
  while (Date.now() < deadline) {
    try {
      const response = await fetch("http://127.0.0.1:4200/api/health", { signal: AbortSignal.timeout(3000) });
      const payload = await response.json().catch(() => ({}));
      if (response.ok && payload.status === "ok" && payload.name === "Project Signal") return payload;
      lastError = "Unexpected health response (HTTP " + response.status + ").";
    } catch (error) {
      lastError = error.message;
    }
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  throw new Error("Project Signal did not become healthy after restart: " + lastError);
}

async function deployProjectSignal() {
  assertSignalWorkingTreeClean();
  const pullResult = await run("git", ["pull", "--ff-only", "origin", SIGNAL_BRANCH], {
    cwd: SIGNAL_ROOT,
    timeout: 5 * 60 * 1000,
  });
  const installResult = await run("npm", ["install", "--omit=dev", "--no-package-lock"], {
    cwd: SIGNAL_ROOT,
    timeout: 10 * 60 * 1000,
  });
  const build = await run("git", ["rev-parse", "--short", "HEAD"], { cwd: SIGNAL_ROOT });
  await run("sudo", ["-n", "/usr/bin/systemctl", "restart", SIGNAL_SERVICE, "--no-block"], {
    cwd: SIGNAL_ROOT,
    timeout: 30 * 1000,
  });
  await waitForProjectSignalHealth();
  recordComponentDeployment("signal", build.stdout || "unknown");
  return {
    build: build.stdout || "unknown",
    output: [
      pullResult.stdout || pullResult.stderr || "Project Signal source updated.",
      installResult.stdout || installResult.stderr || "Project Signal dependencies installed.",
      "Project Signal service restart requested.",
    ].join("\n"),
  };
}

async function deployHosting() {
  if (!fs.existsSync(CREDENTIALS)) {
    throw new Error("Firebase service account credentials are missing on Berry.");
  }

  assertCleanWorkingTree();
  const build = writeDeploymentVersion();

  try {
    const result = await run("firebase", [
      "deploy",
      "--only",
      "hosting,firestore:rules",
      "--project",
      FIREBASE_PROJECT,
      "--non-interactive",
      "-m",
      "Tarvis owner deployment (Hosting + Firestore rules)",
    ], {
      timeout: 15 * 60 * 1000,
      env: {
        GOOGLE_APPLICATION_CREDENTIALS: CREDENTIALS,
      },
    });
    recordComponentDeployment("web", build);
    recordComponentDeployment("firestoreRules", build);
    return result;
  } finally {
    removeDeploymentVersionFile();
  }
}

async function restart() {
  const result = await run("sudo", ["-n", "/usr/bin/systemctl", "restart", SERVICE, "--no-block"], {
    timeout: 30 * 1000,
  });
  recordComponentDeployment("berry", shortSha());
  return result;
}

async function main() {
  const action = process.argv[2];

  if (!ALLOWED_ACTIONS.has(action)) {
    console.error("Usage: node scripts/adminDeploy.js <pull|hosting|restart|all> (all also deploys Project Signal)");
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
          output: install.stdout || install.stderr || "Tarvis dependencies installed.",
        });
        const signal = await deployProjectSignal();
        results.push({
          action: "project-signal",
          build: signal.build,
          output: signal.output,
        });
      }
    }

    if (action === "hosting" || action === "all") {
      const result = await deployHosting();
      results.push({
        action: "hosting+firestore-rules",
        output: result.stdout || result.stderr || "Firebase Hosting and Firestore rules deployment completed.",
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
      webBuild: action === "hosting" || action === "all" ? shortSha() : undefined,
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
