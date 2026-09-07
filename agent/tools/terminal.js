const { exec } = require("child_process");

function runCommand(command, cwd = "C:\\code\\Tarvis") {
  return new Promise((resolve, reject) => {
    exec(
      command,
      {
        cwd,
        shell: "powershell.exe",
        timeout: 120000,
        maxBuffer: 10 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        const result = {
          command,
          cwd,
          exitCode: error ? error.code : 0,
          stdout,
          stderr,
        };

        if (error) {
          resolve(result);
          return;
        }

        resolve(result);
      }
    );
  });
}

module.exports = {
  runCommand,
};