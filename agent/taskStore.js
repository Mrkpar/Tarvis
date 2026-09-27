const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const MAX_TASK_EVENTS = 200;

const TASK_ROOT = path.resolve(
  process.env.TARVIS_TASK_ROOT || path.join(__dirname, "..", "data", "agent-tasks")
);

function ensureTaskRoot() {
  fs.mkdirSync(TASK_ROOT, { recursive: true });
}

function createTaskId() {
  return (
    new Date().toISOString().replace(/[:.]/g, "-") +
    "-" +
    crypto.randomBytes(3).toString("hex")
  );
}

function taskPath(taskId) {
  if (!/^[A-Za-z0-9_-]+$/.test(taskId)) {
    throw new Error("Invalid Tarvis task ID.");
  }

  return path.join(TASK_ROOT, taskId + ".json");
}

function createTask(task, metadata = {}) {
  ensureTaskRoot();

  const state = {
    id: createTaskId(),
    task,
    status: "running",
    phase: metadata.phase || "STARTING",
    run: 1,
    step: 0,
    totalSteps: 0,
    maxSteps: metadata.maxSteps || null,
    autoContinueRuns: 0,
    consecutiveNoProgressRuns: 0,
    contextSummary: null,
    contextCompactions: 0,
    compactedMessageCount: 0,
    lastCompactedAt: null,
    controllerState: {
      developmentChangedFile: false,
      developmentVerified: false,
      developmentTested: false,
      developmentTestPassed: false,
      developmentTestFailed: false,
      developmentTestCommand: null,
      developmentEditNeedsRefresh: false,
      ...(metadata.controllerState || {}),
    },
    events: [],
    lastEvent: null,
    workspace: metadata.workspace || null,
    changedFiles: [],
    inspectedFiles: [],
    tests: [],
    lastError: null,
    lastAction: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  saveTask(state);
  return state;
}

function saveTask(state) {
  ensureTaskRoot();

  const next = {
    ...state,
    updatedAt: new Date().toISOString(),
  };

  fs.writeFileSync(
    taskPath(next.id),
    JSON.stringify(next, null, 2),
    "utf8"
  );

  return next;
}

function loadTask(taskId) {
  const file = taskPath(taskId);

  if (!fs.existsSync(file)) {
    throw new Error(`Tarvis task not found: ${taskId}`);
  }

  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function listTasks() {
  ensureTaskRoot();

  return fs
    .readdirSync(TASK_ROOT)
    .filter(name => name.endsWith(".json"))
    .map(name => {
      try {
        return JSON.parse(
          fs.readFileSync(path.join(TASK_ROOT, name), "utf8")
        );
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) =>
      String(b.updatedAt).localeCompare(String(a.updatedAt))
    );
}

function appendTaskEvent(taskId, type, data = {}) {
  const current = loadTask(taskId);
  const event = {
    id: crypto.randomBytes(6).toString("hex"),
    type,
    at: new Date().toISOString(),
    ...data,
  };

  const events = Array.isArray(current.events)
    ? current.events.slice(-(MAX_TASK_EVENTS - 1))
    : [];

  return saveTask({
    ...current,
    events: [...events, event],
    lastEvent: event,
  });
}

function updateTask(taskId, patch) {
  const current = loadTask(taskId);
  return saveTask({
    ...current,
    ...patch,
  });
}

module.exports = {
  createTask,
  saveTask,
  loadTask,
  listTasks,
  updateTask,
  appendTaskEvent,
};
