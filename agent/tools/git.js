const { runCommand } = require("./terminal");
const codingWorker = require("./codingWorker");

async function gitStatus(cwd) {
  return codingWorker.enabled()
    ? codingWorker.gitStatus(cwd)
    : runCommand("git status --short --branch", cwd);
}

async function gitDiff(cwd) {
  return codingWorker.enabled()
    ? codingWorker.gitDiff(cwd)
    : runCommand("git diff --stat; git diff --", cwd);
}

module.exports = {
  gitStatus,
  gitDiff,
};
