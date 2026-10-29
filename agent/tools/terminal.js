const { exec } = require("child_process");
const { resolveWorkspacePath } = require("./workspace");

function runCommand(command, cwd = "C:\\code\\Tarvis", timeoutMs = 120000) {
  const safeCwd = resolveWorkspacePath(cwd);

  return new Promise((resolve) => {
    exec(
      command,
      {
        cwd: safeCwd,
        shell: "powershell.exe",
        timeout: Math.max(1000, Math.min(1800000, Number(timeoutMs) || 120000)),
        maxBuffer: 10 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        resolve({
          command,
          cwd: safeCwd,
          exitCode: error ? error.code : 0,
          stdout,
          stderr,
        });
      }
    );
  });
}

module.exports = {
  runCommand,
};
