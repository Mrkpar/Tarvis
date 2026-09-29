const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const MAX_TASK_EVENTS = 500;
const TASK_ROOT = path.resolve(
  process.env.TARVIS_TASK_ROOT || path.join(__dirname, "..", "data", "agent-tasks")
);

function ensureTaskRoot() { fs.mkdirSync(TASK_ROOT, { recursive: true }); }

function createTaskId() {
  return new Date().toISOString().replace(/[:.]/g, "-") + "-" + crypto.randomBytes(3).toString("hex");
}

function taskPath(taskId) {
  if (!/^[A-Za-z0-9_-]+$/.test(taskId)) throw new Error("Invalid Tarvis task ID.");
  return path.join(TASK_ROOT, taskId + ".json");
}

function createTask(task, metadata = {}) {
  ensureTaskRoot();
  const now = new Date().toISOString();
  const state = {
    id: createTaskId(),
    task,
    status: "running",
    phase: metadata.phase || "UNDERSTAND",
    run: 1,
    step: 0,
    totalSteps: 0,
    maxSteps: metadata.maxSteps || null,
    autoContinueRuns: 0,
    consecutiveNoProgressRuns: 0,
    plan: metadata.plan || null,
    acceptanceCriteria: metadata.acceptanceCriteria || [],
    findings: [],
    evidence: [],
    review: null,
    architectHelp: null,
    improvementCandidates: [],
    report: null,
    contextSummary: null,
    contextCompactions: 0,
    compactedMessageCount: 0,
    lastCompactedAt: null,
    controllerState: metadata.controllerState || {},
    events: [],
    currentActivity: "Starting task",
    currentActivityDetail: null,
    lastEvent: null,
    workspace: metadata.workspace || null,
    changedFiles: [],
    inspectedFiles: [],
    tests: [],
    lastTool: null,
    lastToolResult: null,
    lastError: null,
    lastAction: null,
    failureCounts: {},
    createdAt: now,
    updatedAt: now
  };
  return saveTask(state);
}

function saveTask(state) {
  ensureTaskRoot();
  const next = { ...state, updatedAt: new Date().toISOString() };
  fs.writeFileSync(taskPath(next.id), JSON.stringify(next, null, 2), "utf8");
  return next;
}

function loadTask(taskId) {
  const file = taskPath(taskId);
  if (!fs.existsSync(file)) throw new Error(`Tarvis task not found: ${taskId}`);
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function listTasks() {
  ensureTaskRoot();
  return fs.readdirSync(TASK_ROOT)
    .filter(name => name.endsWith(".json"))
    .map(name => {
      try { return JSON.parse(fs.readFileSync(path.join(TASK_ROOT, name), "utf8")); } catch { return null; }
    })
    .filter(Boolean)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

function appendTaskEvent(taskId, type, data = {}) {
  const current = loadTask(taskId);
  const event = { id: crypto.randomBytes(6).toString("hex"), type, at: new Date().toISOString(), ...data };
  const activity = data.activity || data.message || current.lastAction || null;
  const events = Array.isArray(current.events) ? current.events.slice(-(MAX_TASK_EVENTS - 1)) : [];
  return saveTask({
    ...current,
    events: [...events, event],
    lastEvent: event,
    currentActivity: activity || current.currentActivity || null,
    currentActivityDetail: data.message || current.currentActivityDetail || null
  });
}

function updateTask(taskId, patch) {
  const current = loadTask(taskId);
  return saveTask({ ...current, ...patch });
}

module.exports = { createTask, saveTask, loadTask, listTasks, updateTask, appendTaskEvent };
