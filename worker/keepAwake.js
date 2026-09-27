const { spawn } = require("child_process");

let keeper = null;

const POWERSHELL_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -TypeDefinition @'",
  "using System;",
  "using System.Runtime.InteropServices;",
  "public static class TarvisPower",
  "{",
  "  [DllImport(\"kernel32.dll\")]",
  "  public static extern uint SetThreadExecutionState(uint esFlags);",
  "}",
  "'@",
  "$ES_CONTINUOUS = [uint32]0x80000000",
  "$ES_SYSTEM_REQUIRED = [uint32]0x00000001",
  "$state = $ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED",
  "$result = [TarvisPower]::SetThreadExecutionState($state)",
  "if ($result -eq 0) { throw 'SetThreadExecutionState failed.' }",
  "while ($true) { Start-Sleep -Seconds 60 }",
].join("; ");

function isActive() {
  return Boolean(keeper && !keeper.killed);
}

function acquire() {
  if (process.platform !== "win32") {
    return {
      active: false,
      supported: false,
      reason: "Shadow keep-awake is only supported on Windows.",
    };
  }

  if (isActive()) {
    return { active: true, supported: true };
  }

  keeper = spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-WindowStyle",
      "Hidden",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      POWERSHELL_SCRIPT,
    ],
    {
      windowsHide: true,
      stdio: "ignore",
    }
  );

  keeper.once("exit", () => {
    keeper = null;
  });

  keeper.once("error", error => {
    console.error("[KEEP-AWAKE] Power request failed:", error.message);
    keeper = null;
  });

  return { active: true, supported: true };
}

function release() {
  if (keeper) {
    keeper.kill();
    keeper = null;
  }

  return {
    active: false,
    supported: process.platform === "win32",
  };
}

function status() {
  return {
    active: isActive(),
    supported: process.platform === "win32",
  };
}

process.on("exit", () => {
  if (keeper) {
    keeper.kill();
  }
});

module.exports = {
  acquire,
  release,
  status,
};
