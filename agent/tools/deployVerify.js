const fs = require("fs");
const path = require("path");
const codingWorker = require("./codingWorker");

function unwrap(result) {
  if (typeof result === "string") return result;
  if (result && typeof result.output === "string") return result.output;
  if (result && typeof result.stdout === "string") return result.stdout;
  if (result && typeof result.content === "string") return result.content;
  return JSON.stringify(result || {});
}

function parseStatus(statusResult) {
  const text = unwrap(statusResult);
  return text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .filter(line => !/^##\s/.test(line))
    .map(line => {
      const match = line.match(/^..\s+(.+)$/);
      return match ? match[1].trim() : line;
    });
}

function parseChangedFiles(diffResult) {
  const text = unwrap(diffResult);
  return text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .filter(line => !line.startsWith("warning:"))
    .filter(line => !line.startsWith("fatal:"));
}

async function verifyDeployable(workspace, expectedChangedFiles = [], signal) {
  const root = path.resolve(String(workspace || ""));
  if (!root || !fs.existsSync(root)) {
    return {
      deployable: false,
      deploymentPerformed: false,
      reason: "Approved workspace does not exist.",
    };
  }

  const statusResult = await codingWorker.gitStatus(root, signal);
  const diffResult = await codingWorker.runCommand("git diff --name-only HEAD", root, signal);

  const statusFiles = parseStatus(statusResult)
    .filter(line => !/^##\s/.test(line))
    .map(line => line.replace(/^[ MADRCU?!]{1,2}\s+/, "").trim())
    .filter(Boolean);
  const diffFiles = parseChangedFiles(diffResult);

  const actualChangedFiles = [...new Set([...statusFiles, ...diffFiles])];
  const expected = [...new Set((Array.isArray(expectedChangedFiles) ? expectedChangedFiles : [])
    .map(value => String(value || "").trim())
    .filter(Boolean))];

  const missingExpectedFiles = [];
  for (const file of expected) {
    const absolute = path.resolve(root, file);
    if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) {
      missingExpectedFiles.push(file);
    }
  }

  let packageJson = null;
  const packagePath = path.join(root, "package.json");
  if (fs.existsSync(packagePath)) {
    try {
      packageJson = JSON.parse(fs.readFileSync(packagePath, "utf8"));
    } catch (error) {
      return {
        deployable: false,
        deploymentPerformed: false,
        actualChangedFiles,
        expectedChangedFiles: expected,
        missingExpectedFiles,
        reason: "package.json is not valid JSON: " + error.message,
      };
    }
  }

  const tests = [];
  const testCommand = packageJson?.scripts?.test;
  if (testCommand) {
    const testResult = await codingWorker.runCommand("npm test", root, signal);
    const output = unwrap(testResult);
    const exitCode = typeof testResult?.exitCode === "number"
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
  const firebasePath = path.join(root, "firebase.json");
  if (fs.existsSync(firebasePath)) {
    try {
      const firebase = JSON.parse(fs.readFileSync(firebasePath, "utf8"));
      const publicDir = String(firebase?.hosting?.public || "").trim();
      const indexPath = publicDir ? path.join(root, publicDir, "index.html") : "";
      hosting = {
        detected: true,
        publicDirectory: publicDir || null,
        indexExists: Boolean(indexPath && fs.existsSync(indexPath)),
        deploymentPerformed: false,
      };
      if (publicDir && !hosting.indexExists) {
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
    } catch (error) {
      return {
        deployable: false,
        deploymentPerformed: false,
        actualChangedFiles,
        expectedChangedFiles: expected,
        missingExpectedFiles,
        tests,
        reason: "firebase.json is not valid JSON: " + error.message,
      };
    }
  }

  if (expected.length === 0) {
    return {
      deployable: false,
      deploymentPerformed: false,
      actualChangedFiles,
      expectedChangedFiles: expected,
      missingExpectedFiles,
      tests,
      hosting,
      reason: "Tarvis cannot declare an implementation complete without at least one claimed changed file.",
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
      reason: "No saved Git changes were detected. Tarvis did not create a deployable change.",
    };
  }

  const missingFromGit = expected.filter(file => !actualChangedFiles.some(actual =>
    actual === file || actual.replace(/\\/g, "/") === file.replace(/\\/g, "/")
  ));

  if (missingExpectedFiles.length > 0 || missingFromGit.length > 0) {
    return {
      deployable: false,
      deploymentPerformed: false,
      actualChangedFiles,
      expectedChangedFiles: expected,
      missingExpectedFiles,
      missingFromGit,
      tests,
      hosting,
      reason: "The files Tarvis claimed to change do not match the saved workspace/Git evidence.",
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
    reason: "Saved changes exist, expected files are present, and available project verification passed. No deployment was performed.",
  };
}

module.exports = { verifyDeployable };
