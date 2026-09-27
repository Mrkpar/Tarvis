const { spawn } = require("child_process");

const holders = new Set();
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

function startKeeper() {
  if (isActive()) return;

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
}

function stopKeeper() {
  if (keeper) {
    keeper.kill();
    keeper = null;
  }
}

function acquire(source = "default") {
  if (process.platform !== "win32") {
    return {
      active: false,
      supported: false,
      reason: "Windows awake control is only supported on Windows.",
      holders: [],
    };
  }

  holders.add(String(source || "default"));
  startKeeper();

  return {
    active: isActive(),
    supported: true,
    holders: [...holders],
  };
}

function release(source = "default") {
  holders.delete(String(source || "default"));

  if (holders.size === 0) {
    stopKeeper();
  }

  return {
    active: isActive(),
    supported: process.platform === "win32",
    holders: [...holders],
  };
}

function status() {
  return {
    active: isActive(),
    supported: process.platform === "win32",
    holders: [...holders],
  };
}

process.on("exit", stopKeeper);

module.exports = {
  acquire,
  release,
  status,
};
