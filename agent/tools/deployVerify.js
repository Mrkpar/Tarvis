const path = require("path");
const codingWorker = require("./codingWorker");

function unwrap(result) {
  if (typeof result === "string") return result;
  if (result && typeof result.output === "string") return result.output;
  if (result && typeof result.stdout === "string") return result.stdout;
  if (result && typeof result.content === "string") return result.content;
  return JSON.stringify(result || {});
}

function parseStatus(result) {
  return unwrap(result)
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .filter(line => !line.startsWith("## "))
    .map(line => line.replace(/^[ MADRCU?!]{1,2}\s+/, "").trim())
    .filter(Boolean);
}

function parseChangedFiles(result) {
  return unwrap(result)
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .filter(line => !line.startsWith("warning:"))
    .filter(line => !line.startsWith("fatal:"));
}

async function readRemote(root, relativePath, signal) {
  return codingWorker.readFile(path.join(root, relativePath), signal);
}

async function verifyDeployable(workspace, expectedChangedFiles = [], baselineDiff = "", baselineStatus = "", signal) {
  const root = String(workspace || "").trim();

  if (!root) {
    return {
      deployable: false,
      deploymentPerformed: false,
      reason: "Approved workspace was not provided.",
    };
  }

  const statusResult = await codingWorker.runCommand(
    "git status --short --branch",
    root,
    signal
  );
  const diffResult = await codingWorker.runCommand(
    "git diff --name-only HEAD",
    root,
    signal
  );
  const currentDiff = unwrap(await codingWorker.runCommand(
    "git diff --no-ext-diff HEAD",
    root,
    signal
  ));
  const currentStatus = unwrap(statusResult);

  const baselineChangedFiles = [
    ...new Set([
      ...parseStatus(baselineStatus),
      ...parseChangedFiles(baselineDiff)
    ])
  ];
  const baselineDiffText = String(baselineDiff || "").trim();
  const hasNewWorkingTreeEvidence =
    currentDiff.trim() !== baselineDiffText ||
    currentStatus.trim() !== String(baselineStatus || "").trim();

  const actualChangedFiles = [
    ...new Set([...parseStatus(statusResult), ...parseChangedFiles(diffResult)])
  ];

  const expected = [
    ...new Set(
      (Array.isArray(expectedChangedFiles) ? expectedChangedFiles : [])
        .map(value => String(value || "").trim())
        .filter(Boolean)
    )
  ];

  const missingExpectedFiles = [];

  for (const file of expected) {
    try {
      await readRemote(root, file, signal);
    } catch {
      missingExpectedFiles.push(file);
    }
  }

  let packageJson = null;

  try {
    packageJson = JSON.parse(
      unwrap(await readRemote(root, "package.json", signal))
    );
  } catch {
    packageJson = null;
  }

  const tests = [];
  const testCommand = packageJson?.scripts?.test;

  if (testCommand) {
    const testResult = await codingWorker.runCommand(
      "npm test",
      root,
      signal
    );
    const output = unwrap(testResult);
    const exitCode =
      typeof testResult?.exitCode === "number"
        ? testResult.exitCode
        : Number.isFinite(Number(testResult?.code))
          ? Number(testResult.code)
          : null;

    tests.push({
      command: "npm test",
      passed: exitCode === 0,
      exitCode,
      output: output.slice(-10000),
    });

    if (exitCode !== 0) {
      return {
        deployable: false,
        deploymentPerformed: false,
        actualChangedFiles,
        expectedChangedFiles: expected,
        missingExpectedFiles,
        tests,
        reason: "Project test command failed.",
      };
    }
  }

  let hosting = null;

  try {
    const firebase = JSON.parse(
      unwrap(await readRemote(root, "firebase.json", signal))
    );
    const publicDir = String(firebase?.hosting?.public || "").trim();
    let indexExists = false;

    if (publicDir) {
      try {
        await readRemote(root, path.join(publicDir, "index.html"), signal);
        indexExists = true;
      } catch {}
    }

    hosting = {
      detected: true,
      publicDirectory: publicDir || null,
      indexExists,
      deploymentPerformed: false,
    };

    if (publicDir && !indexExists) {
      return {
        deployable: false,
        deploymentPerformed: false,
        actualChangedFiles,
        expectedChangedFiles: expected,
        missingExpectedFiles,
        tests,
        hosting,
        reason: "Firebase Hosting public directory does not contain index.html.",
      };
    }
  } catch {
    hosting = null;
  }

  if (!hasNewWorkingTreeEvidence) {
    return {
      deployable: false,
      deploymentPerformed: false,
      actualChangedFiles,
      newlyChangedFiles,
      baselineChangedFiles,
      expectedChangedFiles: expected,
      missingExpectedFiles,
      tests,
      hosting,
      reason:
        "No new saved workspace change was detected after the task baseline. Tarvis cannot claim an implementation that is indistinguishable from the pre-task state.",
    };
  }

  const newlyChangedFiles = actualChangedFiles.filter(file => !baselineChangedFiles.includes(file));

  if (expected.length === 0) {
    return {
      deployable: false,
      deploymentPerformed: false,
      actualChangedFiles,
      expectedChangedFiles: expected,
      missingExpectedFiles,
      tests,
      hosting,
      reason:
        "Tarvis cannot declare an implementation complete without at least one claimed changed file.",
    };
  }

  if (actualChangedFiles.length === 0) {
    return {
      deployable: false,
      deploymentPerformed: false,
      actualChangedFiles,
      expectedChangedFiles: expected,
      missingExpectedFiles,
      tests,
      hosting,
      reason:
        "No saved Git changes were detected. Tarvis did not create a deployable change.",
    };
  }

  const diffCheckResult = await codingWorker.runCommand(
    "git diff --check",
    root,
    signal
  );
  const diffCheckOutput = unwrap(diffCheckResult);
  const diffCheckExitCode =
    typeof diffCheckResult?.exitCode === "number"
      ? diffCheckResult.exitCode
      : Number.isFinite(Number(diffCheckResult?.code))
        ? Number(diffCheckResult.code)
        : null;

  tests.push({
    command: "git diff --check",
    passed: diffCheckExitCode === 0,
    exitCode: diffCheckExitCode,
    output: diffCheckOutput.slice(-10000),
  });

  if (diffCheckExitCode !== 0) {
    return {
      deployable: false,
      deploymentPerformed: false,
      actualChangedFiles,
      expectedChangedFiles: expected,
      missingExpectedFiles,
      tests,
      hosting,
      reason: "Git diff validation failed.",
    };
  }

  const normalize = value => String(value).replace(/\\/g, "/");
  const missingFromGit = expected.filter(file => {
    const wanted = normalize(file);
    return !actualChangedFiles.some(actual => normalize(actual) === wanted);
  });

  if (missingExpectedFiles.length > 0 || missingFromGit.length > 0) {
    return {
      deployable: false,
      deploymentPerformed: false,
      actualChangedFiles,
      newlyChangedFiles,
      baselineChangedFiles,
      expectedChangedFiles: expected,
      missingExpectedFiles,
      missingFromGit,
      tests,
      hosting,
      reason:
        "The files Tarvis claimed to change do not match the saved workspace/Git evidence.",
    };
  }

  return {
    deployable: true,
    deploymentPerformed: false,
    actualChangedFiles,
    expectedChangedFiles: expected,
    missingExpectedFiles: [],
    missingFromGit: [],
    tests,
    hosting,
    reason:
      "Saved changes exist, expected files are present, and available project verification passed. No deployment was performed.",
  };
}

module.exports = { verifyDeployable };
