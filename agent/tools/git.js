const { runCommand } = require("./terminal");

async function gitStatus(cwd) {
  return runCommand("git status --short --branch", cwd);
}

async function gitDiff(cwd) {
  return runCommand("git diff --stat; git diff --", cwd);
}

module.exports = {
  gitStatus,
  gitDiff,
};
