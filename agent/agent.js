const { Ollama } = require("ollama");
const {
  getToolDefinitions,
  executeTool: executeRegisteredTool,
} = require("./toolRegistry");
const {
  createTask,
  loadTask,
  updateTask,
  appendTaskEvent,
} = require("./taskStore");
const codingWorker = require("./tools/codingWorker");
const { buildTaskSpec } = require("./tarvisPlanner");
const { reviewChanges, judgeInvestigation } = require("./tarvisReviewer");
const { buildTaskReport } = require("./tarvisReport");
const { askArchitect } = require("./architect");
const { persistAndUploadStoppedTask } = require("./taskReportUpload");

const host = process.env.TARVIS_OLLAMA_HOST || "http://127.0.0.1:11434";
const MODEL = process.env.TARVIS_MODEL || process.env.TARVIS_CODY_MODEL || "qwen3:8b";
const THINK = process.env.TARVIS_CODY_THINK !== "false";
const ollama = new Ollama({ host });

const RUN_STEPS = 32;
const MAX_TOTAL_STEPS = 320;
const CONTEXT_LIMIT = 18;
const CONTEXT_KEEP = 8;
const MAX_TOOL_RESULT_CHARS = 12000;
const MAX_CONTEXT_SUMMARY_CHARS = 3200;
const MAX_REPEATABLE_TOOL_CALLS = 3;
const MAX_NO_PROGRESS_TURNS = 4;
const MAX_REASSESSMENTS_BEFORE_HELP = 2;

const activeTaskControllers = new Map();

const PHASE_ACTIVITY = {
  UNDERSTAND: "Understanding the task and project structure",
  INVESTIGATE: "Investigating the relevant code",
  PLAN: "Building the implementation plan",
  IMPLEMENT: "Implementing the requested change",
  TEST: "Running verification and tests",
  FIX: "Diagnosing a failure and repairing it",
  REVIEW: "Reviewing the implementation independently",
  VERIFY: "Performing final saved-file verification",
  COMPLETE: "Finishing and reporting verified results",
  GENERAL: "Working on your request"
};

function phaseActivity(phase) {
  return PHASE_ACTIVITY[phase] || "Working on the task";
}

function toolActivity(name, args = {}) {
  const target = args.path || args.cwd || args.command || args.searchTerm || "";
  const labels = {
    repo_map: "Mapping the repository",
    list_workspaces: "Checking approved workspaces",
    list_directory: "Inspecting a directory",
    read_file: "Reading source code",
    search_files: "Searching the codebase",
    write_file: "Writing a file",
    edit_file: "Editing source code",
    git_status: "Checking Git status",
    git_diff: "Inspecting the Git diff",
    run_command: "Running verification",
    laptop_list_directory: "Inspecting the laptop",
    laptop_read_file: "Reading a laptop file",
    laptop_search_files: "Searching the laptop",
    laptop_edit_file: "Editing a laptop file"
  };
  const base = labels[name] || ("Using " + name);
  return target ? base + ": " + String(target).slice(0, 140) : base;
}

function toolFailureKey(name, args = {}) {
  return name + "::" + JSON.stringify({
    path: args.path || null,
    command: args.command || null,
    searchTerm: args.searchTerm || null,
    cwd: args.cwd || null
  });
}

function isCodingWorkerTimeout(error) {
  return /Coding worker request timed out/i.test(String(error?.message || error || ""));
}


const DEVELOPMENT_RE =
  /\b(add|change|modify|edit|update|fix|implement|create|remove|delete|refactor|rewrite|build|develop|code|coding)\b/i;
const INVESTIGATION_RE =
  /\b(investigate|trace|find the code|find where|analyze the code|understand the code|inspect|explain the architecture|how does .* work)\b/i;
const SELF_DEV_RE =
  /\b(self[- ]development|develop yourself|improve yourself|teach yourself|new capability for yourself|your own capability|your own capabilities)\b/i;

function detectMode(task) {
  const self = SELF_DEV_RE.test(task) ||
    (DEVELOPMENT_RE.test(task) && /\b(tarvis|cody|yourself)\b/i.test(task));
  if (self) return "self-development";
  if (DEVELOPMENT_RE.test(task)) return "development";
  if (INVESTIGATION_RE.test(task)) return "investigation";
  return "general";
}

function inferWorkspace(task, mode) {
  const explicit = task.match(/C:\\(?:code|Users\\[^\\s"'`]+)\\[^\\s"'`]+/i);
  if (explicit) {
    const value = explicit[0].replace(/[.,;:)]+$/, "");
    if (value.toLowerCase().startsWith("c:\\code\\tarvis")) return "C:\\code\\Tarvis";
    if (value.toLowerCase().startsWith("c:\\code\\codylab")) return "C:\\code\\CodyLab";
    if (value.toLowerCase().startsWith("c:\\code\\")) return value.split("\\").slice(0, 3).join("\\");
    return value;
  }

  if (/\bcodylab\b/i.test(task)) {
    return process.env.TARVIS_CODYLAB_WORKSPACE || "C:\\code\\CodyLab";
  }

  if (mode === "self-development" || /\btarvis\b/i.test(task)) {
    return "C:\\code\\Tarvis";
  }

  return "C:\\code";
}

function normalizeArgs(args) {
  if (!args) return {};
  if (typeof args === "string") {
    try { return JSON.parse(args); } catch { return {}; }
  }
  return args;
}

function clip(value, max = MAX_TOOL_RESULT_CHARS) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return text.length > max ? text.slice(0, max) + "\n[tool result clipped]" : text;
}

function resultExitCode(result) {
  return result && typeof result.exitCode === "number" ? result.exitCode : null;
}

function isEditTool(name) {
  return name === "edit_file" || name === "write_file" || name === "laptop_edit_file";
}

function isReadTool(name) {
  return name === "read_file" || name === "laptop_read_file";
}

function isSearchTool(name) {
  return name === "search_files" || name === "laptop_search_files";
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function toolCallKey(name, args = {}) {
  return name + "::" + JSON.stringify({
    path: args.path || null,
    command: args.command || null,
    searchTerm: args.searchTerm || null,
    cwd: args.cwd || null
  });
}

function isProgressMakingTool(name, result) {
  if (result?.error || result?.blocked) return false;
  return isEditTool(name) || name === "run_command";
}

function recordToolProgress(state, name, args, result) {
  const controller = state.controllerState || {};
  const history = Array.isArray(controller.recentToolCalls)
    ? controller.recentToolCalls.slice(-7)
    : [];
  const key = toolCallKey(name, args);
  const previous = history[history.length - 1];
  const repeatCount = previous?.key === key ? Number(previous.count || 1) + 1 : 1;

  history.push({ key, name, count: repeatCount, at: new Date().toISOString() });

  const trimmed = history.slice(-8);
  const noProgressTurns = isProgressMakingTool(name, result)
    ? 0
    : Number(controller.noProgressTurns || 0);

  return {
    ...controller,
    recentToolCalls: trimmed,
    noProgressTurns
  };
}

function safeCommand(command, task) {
  const value = String(command || "").trim();
  const dangerous = [
    /git\s+push\b/i,
    /git\s+reset\s+--hard/i,
    /git\s+clean\s+-[a-z]*f/i,
    /Remove-Item\b.*-Recurse/i,
    /rm\s+-rf\b/i,
    /del\s+\/s\b/i,
    /format\s+[a-z]:/i,
    /firebase\s+deploy\b/i,
    /firebase\s+hosting:channel:deploy\b/i,
    /vercel\b.*--prod\b/i,
    /netlify\s+deploy\b.*--prod\b/i,
    /npm\s+publish\b/i,
  ];
  if (dangerous.some(re => re.test(value)) && !/\b(explicitly|push|reset|clean|delete|remove|format|deploy|publish)\b/i.test(task)) {
    return { allowed: false, reason: "Potentially destructive command blocked by Cody safety policy." };
  }
  return { allowed: true };
}

function phaseTools(allTools, phase, mode) {
  const names = {
    UNDERSTAND: ["list_workspaces", "repo_map", "list_directory", "read_file", "search_files", "git_status"],
    INVESTIGATE: ["repo_map", "list_directory", "read_file", "search_files", "git_status", "git_diff"],
    PLAN: ["repo_map", "list_directory", "read_file", "search_files", "git_status", "git_diff"],
    IMPLEMENT: ["repo_map", "list_directory", "read_file", "search_files", "write_file", "edit_file", "git_status", "git_diff"],
    TEST: ["read_file", "search_files", "run_command", "git_status", "git_diff", "verify_deployable"],
    FIX: ["read_file", "search_files", "write_file", "edit_file", "run_command", "git_status", "git_diff"],
    REVIEW: ["read_file", "search_files", "run_command", "git_status", "git_diff"],
    VERIFY: ["read_file", "git_status", "git_diff", "verify_deployable"],
    COMPLETE: ["read_file", "git_status", "git_diff"],
    GENERAL: allTools.map(t => t.function.name),
  };

  let allowed = new Set(names[phase] || names.GENERAL);
  if (mode === "investigation") {
    allowed.delete("write_file");
    allowed.delete("edit_file");
    allowed.delete("run_command");
  }
  if (mode === "general") {
    allowed.delete("write_file");
    allowed.delete("edit_file");
  }
  return allTools.filter(t => t?.function?.name && allowed.has(t.function.name));
}

function buildSystemPrompt({ task, mode, phase, plan, workspace, state }) {
  return [
    "You are Tarvis, the autonomous intelligence and execution core of this system.",
    "",
    "You are not a one-shot code generator. You operate in an iterative engineering loop:",
    "UNDERSTAND -> INVESTIGATE -> PLAN -> IMPLEMENT -> TEST -> REVIEW -> VERIFY -> COMPLETE.",
    "Do not blindly follow the labels; use your engineering judgment and the available evidence.",
    "",
    "USER OBJECTIVE (authoritative):",
    task,
    "",
    "CURRENT PHASE:",
    phase,
    "",
    "APPROVED WORKSPACE:",
    workspace,
    "",
    "PERSISTENT PLAN:",
    JSON.stringify(plan || {}, null, 2),
    "",
    "COMPACTED TASK MEMORY:",
    String(state.contextSummary || "No compacted history yet.").slice(0, MAX_CONTEXT_SUMMARY_CHARS),
    "",
    "PERSISTENT STATE:",
    JSON.stringify({
      changedFiles: state.changedFiles,
      inspectedFiles: state.inspectedFiles,
      tests: state.tests,
      review: state.review,
      lastError: state.lastError,
      totalSteps: state.totalSteps,
    }, null, 2),
    "",
    "ENGINEERING RULES:",
    "1. Inspect actual code before editing.",
    "2. Use repo_map early for coding tasks; it is a navigation aid, not proof.",
    "3. Search and read the smallest relevant set of files.",
    "4. Trace real call paths and dependencies instead of guessing.",
    "5. Preserve existing architecture and patterns unless the task requires changing them.",
    "6. Make focused edits. Do not rewrite unrelated code.",
    "7. After edits, run the most relevant real verification available.",
    "8. If a test/build/command fails, diagnose the actual failure and fix it before moving on.",
    "9. Treat errors, diffs, logs, and tool results as evidence.",
    "10. Never claim success without verification.",
    "11. Do not invent file contents, APIs, paths, commands, or test results.",
    "12. Stay inside the approved workspace unless the user explicitly requests another approved location.",
    "13. Do not use smart-home tools during coding tasks unless the user's task explicitly asks for them.",
    "14. Never use destructive git/filesystem commands unless the user explicitly asked for that action.",
    "",
    "IMPORTANT: The phase is guidance, not a cage. If evidence shows the current phase is wrong, use the next useful safe tool and record the reason.",
    "",
    "For investigation-only tasks: do not modify files. Gather evidence, trace the implementation, and answer only when the evidence judge agrees the requested question can be answered.",
    "",
    "For implementation tasks, this is an EXECUTION task, not an advice or documentation task.",
    "Do not answer by proposing code, listing hypothetical files, describing what someone should change, or saying that a change was made unless you actually used the editing tools and verified the saved result.",
    "For implementation tasks, the required outcome is a real saved change in the approved workspace. If the requested behavior is already present, inspect and verify the existing implementation instead of inventing a second implementation.",
    "Before producing a final answer for an implementation task, you must have concrete tool evidence: relevant source inspected, requested change actually performed when needed, and verification run. A prose-only answer is never completion.",
    "If you are unsure which file to edit, investigate the real repository structure with tools first. Never invent paths such as src/components/... when the repository does not contain them.",
    "For implementation tasks, prefer the smallest change that matches the existing project's actual architecture and naming conventions.",
    "For self-development tasks: you are explicitly allowed to improve Cody/Tarvis agent code inside the approved workspace. Treat agent/agent.js, agent/taskStore.js, agent/toolRegistry.js and related agent files as normal source code.",
    "For self-development tasks: never remove or weaken the user stop mechanism, workspace restrictions, destructive-command protection, authentication, or verification gates just to make a task easier.",
    "When a tool fails, diagnose the evidence. Do not repeat the exact same failed action blindly. After repeated failure, choose a different approach or explain the blocker."
  ].join("\n");
}

function formatForCompaction(message) {
  const role = message.role || "unknown";
  const content = typeof message.content === "string"
    ? message.content
    : JSON.stringify(message.content || "");
  return `ROLE: ${role}\n${content.slice(0, 5000)}${message.tool_calls ? "\nTOOL_CALLS: " + JSON.stringify(message.tool_calls) : ""}`;
}

async function compactMessages(messages, task, state) {
  if (messages.length <= CONTEXT_LIMIT) return messages;
  let keepFrom = Math.max(2, messages.length - CONTEXT_KEEP);
  while (keepFrom > 2 && messages[keepFrom]?.role === "tool") keepFrom--;
  if (keepFrom <= 2) return messages;

  const oldHistory = messages.slice(2, keepFrom).map(formatForCompaction).join("\n\n");
  try {
    const response = await ollama.chat({
      model: MODEL,
      think: false,
      options: { temperature: 0.1, num_predict: 700, num_ctx: 8192 },
      messages: [
        {
          role: "system",
          content: "Create compact durable memory for a coding agent. Preserve objective, acceptance criteria, files, findings, edits, commands, results, errors, review feedback and unresolved next action. Never invent."
        },
        {
          role: "user",
          content: JSON.stringify({
            task,
            plan: state.plan,
            phase: state.phase,
            previousSummary: state.contextSummary,
            history: oldHistory.slice(-9000),
          })
        }
      ]
    });
    const summary = String(response.message?.content || "").trim().slice(0, MAX_CONTEXT_SUMMARY_CHARS);
    if (!summary) return messages;
    const next = messages.slice(0, 2);
    next.push({
      role: "system",
      content: "COMPACTED TASK MEMORY. This is historical evidence. Re-read files when current verification is required.\n\n" + summary
    });
    next.push(...messages.slice(keepFrom));
    state.contextSummary = summary;
    state.contextCompactions = (state.contextCompactions || 0) + 1;
    state.compactedMessageCount = (state.compactedMessageCount || 0) + (keepFrom - 2);
    state.lastCompactedAt = new Date().toISOString();
    return next;
  } catch (error) {
    console.warn("[CODY] Context compaction failed:", error.message);
    return messages;
  }
}

async function runAgent(task, options = {}) {
  const mode = options.mode || detectMode(task);
  const workspace = options.workspace || inferWorkspace(task, mode);
  const requestedMax = Number.isInteger(options.maxSteps) && options.maxSteps > 0 ? options.maxSteps : RUN_STEPS;
  const runBudget = Math.min(requestedMax, 48);

  let state;
  let taskId = options.taskId || null;

  try {
    state = taskId ? loadTask(taskId) : createTask(task, { workspace, maxSteps: runBudget });
    taskId = state.id;
  } catch (error) {
    console.warn("[CODY] Task persistence unavailable:", error.message);
    state = {
      id: null,
      task,
      workspace,
      phase: "UNDERSTAND",
      totalSteps: 0,
      changedFiles: [],
      inspectedFiles: [],
      tests: [],
      findings: [],
      evidence: [],
      review: null,
      contextSummary: null,
      architectHelp: null,
      improvementCandidates: [],
      report: null,
    };
  }

  const runNumber = (state.autoContinueRuns || 0) + 1;
  const abortController = new AbortController();
  if (taskId) activeTaskControllers.set(taskId, abortController);

  function throwIfStopRequested() {
    if (abortController.signal.aborted) {
      const error = new Error("Cody task stopped by user.");
      error.code = "CODY_STOPPED";
      throw error;
    }
  }
  const allTools = getToolDefinitions({ machine: "local" });
  const messages = [
    {
      role: "system",
      content: buildSystemPrompt({
        task,
        mode,
        phase: state.phase || "UNDERSTAND",
        plan: state.plan,
        workspace,
        state,
      }),
    },
    { role: "user", content: task },
    ...(options.ownerAnswer ? [{
      role: "user",
      content: "OWNER DECISION / ANSWER: " + String(options.ownerAnswer).slice(0, 6000)
    }] : []),
    ...(options.architectAnswer ? [{
      role: "user",
      content: "EXTERNAL ARCHITECT ANSWER / HUMAN BRIDGE: " + String(options.architectAnswer).slice(0, 12000)
    }] : []),
  ];

  const event = async (type, data = {}) => {
    if (!taskId) return;
    try {
      state = appendTaskEvent(taskId, type, { run: runNumber, step: state.step || 0, phase: state.phase, ...data });
    } catch {}
  };

  const patch = async (data) => {
    if (!taskId) {
      state = { ...state, ...data };
      return;
    }
    try { state = updateTask(taskId, data); } catch {}
  };

  async function finish(status, answer, phase = status === "completed" ? "COMPLETE" : state.phase) {
    if (status === "completed" && (mode === "development" || mode === "self-development")) {
      let deploymentVerification;
      try {
        deploymentVerification = await executeRegisteredTool(
          "verify_deployable",
          {
            cwd: workspace,
            expectedChangedFiles: unique(state.changedFiles),
            baselineDiff: state.controllerState?.baselineDiff || "",
            baselineStatus: state.controllerState?.baselineStatus || "",
          },
          { signal: abortController.signal }
        );
      } catch (error) {
        deploymentVerification = {
          deployable: false,
          deploymentPerformed: false,
          reason: "Deployability verification failed to execute: " + error.message,
        };
      }

      state.deploymentVerification = deploymentVerification;

      if (!deploymentVerification.deployable) {
        state.lastError = deploymentVerification.reason;
        await patch({
          status: "paused",
          phase: "TEST",
          lastAction: "deployability_verification_failed",
          lastError: deploymentVerification.reason,
          deploymentVerification,
          changedFiles: unique(state.changedFiles),
          inspectedFiles: unique(state.inspectedFiles),
        });
        await event("deployability_verification_failed", {
          activity: "Saved-file verification rejected completion",
          message: deploymentVerification.reason,
          verification: deploymentVerification,
        });
        await syncKeepAwake(false);
        if (taskId) activeTaskControllers.delete(taskId);
        return "Tarvis did not declare this implementation complete. Mechanical saved-file/deployability verification failed: " + deploymentVerification.reason;
      }
    }

    const finalReport = buildTaskReport({
      ...state,
      status,
      phase,
      changedFiles: unique(state.changedFiles),
      inspectedFiles: unique(state.inspectedFiles),
    });
    const finalAnswer = status === "completed" ? finalReport.markdown : answer;
    await patch({
      status,
      phase,
      lastAction: status,
      lastError: status === "completed" ? null : state.lastError,
      changedFiles: unique(state.changedFiles),
      inspectedFiles: unique(state.inspectedFiles),
      report: finalReport,
    });
    await event(status === "completed" ? "task_completed" : "task_paused", {
      message: finalAnswer,
      report: finalReport,
    });
    await syncKeepAwake(false);
    if (taskId) activeTaskControllers.delete(taskId);
    return finalAnswer;
  }

  async function escalateToArchitect(reason, details = {}) {
    const current = state.controllerState || {};
    const escalationCount = Number(current.architectEscalations || 0) + 1;
    let diff = "";
    try {
      const diffResult = await executeRegisteredTool("git_diff", { cwd: workspace });
      diff = clip(diffResult, 18000);
    } catch {}

    const help = {
      status: "needs_help",
      reason: String(reason),
      question: String(details.question || "Tarvis could not safely make further progress and needs architectural guidance."),
      evidence: {
        lastError: state.lastError || null,
        lastTool: state.lastTool || null,
        changedFiles: unique(state.changedFiles),
        inspectedFiles: unique(state.inspectedFiles),
        tests: state.tests || [],
        review: state.review || null,
        recentEvents: Array.isArray(state.events) ? state.events.slice(-12) : [],
      },
      escalationCount,
      at: new Date().toISOString(),
    };

    state.architectHelp = help;
    state.controllerState = {
      ...current,
      architectEscalations: escalationCount,
      noProgressTurns: 0,
      recentToolCalls: [],
    };
    state.phase = "FIX";

    await patch({
      status: "needs_help",
      phase: "FIX",
      architectHelp: help,
      controllerState: state.controllerState,
      lastAction: "needs_architect_help",
      lastError: reason,
    });

    await event("architect_help_requested", {
      activity: "Tarvis is consulting the Architect",
      message: reason,
      question: help.question,
      help,
    });

    try {
      const architect = await askArchitect({
        task,
        reason,
        question: help.question,
        evidence: help.evidence,
        plan: state.plan,
        diff,
      });

      if (architect.manual) {
        const manualHelp = {
          ...help,
          status: "needs_help",
          controller: "human_bridge",
          packet: architect.packet,
          architect,
          resolvedAt: null,
        };
        state.architectHelp = manualHelp;
        await patch({
          status: "needs_help",
          phase: "FIX",
          architectHelp: manualHelp,
          controllerState: state.controllerState,
          lastAction: "needs_human_architect_input",
          lastError: reason,
        });
        await event("architect_human_bridge_requested", {
          activity: "Tarvis needs an external AI answer",
          message: "Tarvis prepared an Architect consultation packet. The human operator is the bridge.",
          question: help.question,
          packet: architect.packet,
          help: manualHelp,
        });
        await syncKeepAwake(false);
        if (taskId) activeTaskControllers.delete(taskId);
        return architect.packet;
      }

      const interventions = Number(current.architectInterventions || 0) + 1;
      state.controllerState = {
        ...state.controllerState,
        architectInterventions: interventions,
        noProgressTurns: 0,
        recentToolCalls: [],
      };

      if (architect.improvement?.needed && architect.improvement.candidate) {
        state.improvementCandidates = [
          ...(state.improvementCandidates || []),
          {
            candidate: architect.improvement.candidate,
            reason: architect.improvement.reason,
            source: "architect",
            at: new Date().toISOString()
          }
        ].slice(-20);
      }

      if (architect.decision === "NEEDS_OWNER") {
        const ownerHelp = {
          ...help,
          status: "needs_owner",
          question: architect.ownerQuestion || architect.guidance,
          architect,
          resolvedAt: null,
        };
        state.architectHelp = ownerHelp;
        await patch({
          status: "needs_owner",
          phase: "FIX",
          architectHelp: ownerHelp,
          controllerState: state.controllerState,
          improvementCandidates: state.improvementCandidates,
          lastAction: "needs_owner_decision",
        });
        await event("owner_help_requested", {
          activity: "Tarvis needs your decision",
          message: ownerHelp.question,
          help: ownerHelp,
        });
        await syncKeepAwake(false);
        if (taskId) activeTaskControllers.delete(taskId);
        return "Tarvis needs your decision before it can continue: " + ownerHelp.question;
      }

      if (architect.decision === "STOP") {
        state.architectHelp = { ...help, status: "stopped", architect };
        await patch({
          status: "paused",
          phase: "FIX",
          architectHelp: state.architectHelp,
          controllerState: state.controllerState,
          improvementCandidates: state.improvementCandidates,
          lastAction: "architect_stopped_task",
          lastError: architect.guidance || reason,
        });
        await event("architect_stopped_task", {
          activity: "Architect stopped the task",
          message: architect.guidance || reason,
          architect,
        });
        await syncKeepAwake(false);
        if (taskId) activeTaskControllers.delete(taskId);
        return "Tarvis paused the task after Architect review: " + (architect.guidance || reason);
      }

      state.architectHelp = {
        ...help,
        status: "resolved",
        architect,
        resolvedAt: new Date().toISOString(),
      };
      state.phase = "FIX";
      await patch({
        status: "running",
        phase: "FIX",
        architectHelp: state.architectHelp,
        controllerState: state.controllerState,
        improvementCandidates: state.improvementCandidates,
        lastAction: "architect_guidance_received",
        lastError: null,
      });
      await event("architect_guidance_received", {
        activity: "Architect guidance received; Tarvis is continuing",
        message: architect.guidance,
        architect,
      });

      messages.push({
        role: "user",
        content:
          "ARCHITECT GUIDANCE — CONTINUE THE TASK.\n" +
          "You are still responsible for implementation and verification. Do not merely describe the fix; inspect the actual code and execute the necessary actions.\n\n" +
          "GUIDANCE:\n" + architect.guidance +
          "\n\nNEXT ACTIONS:\n- " + architect.actions.join("\n- ")
      });

      return null;
    } catch (error) {
      const failures = error.failures || [];
      const failureSummary = failures.length
        ? failures.map(item => item.provider + ": " + item.error).join(" | ")
        : error.message;

      await patch({
        status: "needs_help",
        phase: "FIX",
        architectHelp: {
          ...help,
          status: "needs_help",
          controller: "unavailable",
          providerFailures: failures,
        },
        controllerState: state.controllerState,
        lastAction: "architect_unavailable",
        lastError: failureSummary,
      });
      await event("architect_unavailable", {
        activity: "Architect is unavailable",
        message: failureSummary,
        help: state.architectHelp,
      });
      await syncKeepAwake(false);
      if (taskId) activeTaskControllers.delete(taskId);
      return "Tarvis reached a blocker, but no Architect provider was available: " + failureSummary;
    }
  }

  async function syncKeepAwake(active) {
    if (!codingWorker.enabled()) return;
    try {
      await (active
        ? codingWorker.keepAwakeAcquire("cody")
        : codingWorker.keepAwakeRelease("cody"));
    } catch (error) {
      console.warn("[CODY] keep-awake request failed:", error.message);
    }
  }

  await syncKeepAwake(true);
  await event(options.taskId ? "task_resumed" : "task_started", { message: options.taskId ? "Resumed Cody task." : "Started Cody task." });

  // The first run creates a durable objective before the model starts editing.
  if (!state.plan) {
    state.plan = await buildTaskSpec(task, mode, workspace);
    state.acceptanceCriteria = state.plan.acceptanceCriteria || [];
    state.phase = mode === "investigation" ? "INVESTIGATE" : mode === "general" ? "GENERAL" : "UNDERSTAND";
    await patch({
      plan: state.plan,
      acceptanceCriteria: state.acceptanceCriteria,
      phase: state.phase,
      lastAction: "plan_created",
    });
    await event("plan_created", { plan: state.plan });
  }

  // Capture the pre-existing working tree once so the reviewer can distinguish Cody's work from user changes.
  if ((mode === "development" || mode === "self-development") &&
      !(state.controllerState || {}).baselineCaptured) {
    try {
      const baselineDiff = await executeRegisteredTool("git_diff", { cwd: workspace });
      const baselineStatus = await executeRegisteredTool("git_status", { cwd: workspace });
      state.controllerState = {
        ...(state.controllerState || {}),
        baselineCaptured: true,
        baselineDiff: clip(baselineDiff, 18000),
        baselineStatus: clip(baselineStatus, 12000),
      };
      await patch({ controllerState: state.controllerState });
      await event("baseline_captured", { workspace });
    } catch (error) {
      await event("baseline_capture_failed", { error: error.message });
    }
  }

  // Build repository intelligence once per task unless the task already has it.
  if ((mode === "development" || mode === "self-development" || mode === "investigation") &&
      !(state.controllerState || {}).repoMapBuilt) {
    try {
      const repoMap = await executeRegisteredTool("repo_map", {
        path: workspace,
        maxFiles: 140,
        maxFileChars: 9000,
      });
      state.controllerState = { ...(state.controllerState || {}), repoMapBuilt: true };
      await patch({ controllerState: state.controllerState });
      state.evidence = [...(state.evidence || []), {
        type: "repo_map",
        workspace,
        summary: clip(repoMap, 14000),
        at: new Date().toISOString(),
      }];
      messages.push({
        role: "system",
        content: "REPOSITORY MAP (navigation context; verify important details in source files):\n" + clip(repoMap, 14000),
      });
      await event("repo_map_built", { workspace });
    } catch (error) {
      await event("repo_map_failed", { error: error.message });
      messages.push({
        role: "system",
        content: "Repository map was unavailable. Use direct repository tools and do not guess."
      });
    }
  }

  let lastAnswer = "";
  let runSteps = 0;

  try {
    while (runSteps < runBudget && state.totalSteps < MAX_TOTAL_STEPS) {
    runSteps++;
    state.step = runSteps;
    state.totalSteps = (state.totalSteps || 0) + 1;
    await patch({
      status: "running",
      run: runNumber,
      step: runSteps,
      totalSteps: state.totalSteps,
      phase: state.phase,
      changedFiles: unique(state.changedFiles),
      inspectedFiles: unique(state.inspectedFiles),
    });
    await event("step_started", {
      step: runSteps,
      maxSteps: runBudget,
      activity: phaseActivity(state.phase),
      message: phaseActivity(state.phase)
    });

    const compacted = await compactMessages(messages, task, state);
    messages.splice(0, messages.length, ...compacted);

    // Keep the immutable objective/ledger at the top of every model turn.
    messages[0] = {
      role: "system",
      content: buildSystemPrompt({
        task,
        mode,
        phase: state.phase,
        plan: state.plan,
        workspace,
        state,
      }),
    };

    const toolsForStep = phaseTools(allTools, state.phase, mode);

    let response;
    try {
      throwIfStopRequested();
      response = await ollama.chat({
        model: MODEL,
        messages,
        tools: toolsForStep,
        think: THINK,
        options: mode === "investigation"
          ? { num_predict: 300, num_ctx: 8192 }
          : { num_predict: 700, num_ctx: 8192 },
      });
      throwIfStopRequested();
    } catch (error) {
      if (error.code === "CODY_STOPPED" || abortController.signal.aborted) {
        state.lastError = "Stopped by user.";
        await patch({ status: "paused", lastError: state.lastError, lastAction: "stopped_by_user", phase: state.phase });
        await event("task_stopped", { message: "Cody stopped by user." });

        if (taskId) {
          try {
            const stoppedTask = loadTask(taskId);
            const report = await persistAndUploadStoppedTask(taskId, stoppedTask);

            await event("task_report_upload", {
              uploaded: Boolean(report.uploaded),
              skipped: Boolean(report.skipped),
              repository: report.repository || null,
              branch: report.branch || null,
              path: report.path || null,
              commitSha: report.commitSha || null,
              localPath: report.localPath || null,
              statusCode: report.statusCode || null,
              error: report.error || null,
              reason: report.reason || null,
              message: report.uploaded
                ? "Stopped task report uploaded to GitHub."
                : report.skipped
                  ? "Stopped task report upload skipped."
                  : "Stopped task report upload failed.",
            });

            if (report.uploaded) {
              console.log(
                "[TARVIS TASK REPORT] Uploaded stopped task:",
                report.repository + "/" + report.path,
                report.commitSha ? "(" + report.commitSha.slice(0, 7) + ")" : ""
              );
            } else if (report.skipped) {
              console.warn("[TARVIS TASK REPORT] Upload skipped:", report.reason);
            } else {
              console.error(
                "[TARVIS TASK REPORT] Upload failed:",
                report.error,
                report.statusCode ? "(HTTP " + report.statusCode + ")" : ""
              );
            }
          } catch (reportError) {
            console.error(
              "[TARVIS TASK REPORT] Could not persist/upload stopped task:",
              reportError.message
            );
          }
        }

        await syncKeepAwake(false);
        if (taskId) activeTaskControllers.delete(taskId);
        return "Cody stopped by user.";
      }
      state.lastError = error.message;
      await patch({ status: "failed", lastError: error.message, phase: state.phase });
      await event("reasoning_failed", { error: error.message });
      return finish("failed", `Cody encountered a reasoning error: ${error.message}`, state.phase);
    }

    const assistant = response.message || { role: "assistant", content: "" };
    messages.push(assistant);
    lastAnswer = String(assistant.content || "");

    const calls = Array.isArray(assistant.tool_calls) ? assistant.tool_calls : [];
    if (calls.length === 0) {
      if (mode === "development" || mode === "self-development") {
        if (state.phase === "UNDERSTAND" || state.phase === "INVESTIGATE" || state.phase === "PLAN") {
          state.phase = "IMPLEMENT";
          await patch({ phase: state.phase, lastAction: "model_no_tool_advanced_to_implementation" });
          messages.push({
            role: "user",
            content: "The implementation task is not complete. Continue with the next concrete safe action. Use tools; do not answer with a plan."
          });
          continue;
        }

        if (state.phase === "IMPLEMENT" && state.changedFiles.length === 0) {
          messages.push({
            role: "user",
            content: "No implementation change has been made. Inspect the relevant source and perform the requested change now. Do not answer with prose."
          });
          continue;
        }

        if (state.phase === "TEST" || state.phase === "REVIEW" || state.phase === "VERIFY") {
          messages.push({
            role: "user",
            content: `The task is not complete. Current phase: ${state.phase}. Use the required verification/review tool or continue the repair loop. Do not declare success without evidence.`
          });
          continue;
        }
      }

      if (mode === "investigation") {
        const judgment = await judgeInvestigation({
          task,
          plan: state.plan,
          evidence: state.evidence,
          inspectedFiles: state.inspectedFiles,
          lastAnswer,
        });
        await patch({ review: { type: "evidence_judge", ...judgment } });
        await event("evidence_judged", judgment);
        if (!judgment.complete) {
          state.phase = "INVESTIGATE";
          messages.push({
            role: "user",
            content:
              "EVIDENCE JUDGE: The investigation is incomplete. Do not answer yet.\n" +
              (judgment.reason || "") + "\nMissing evidence:\n- " +
              (judgment.missingEvidence || []).join("\n- ") +
              "\nGather the most useful missing evidence with tools."
          });
          continue;
        }
        return finish("completed", lastAnswer, "COMPLETE");
      }

      if (mode === "general") {
        return finish("completed", lastAnswer, "COMPLETE");
      }

      // Development tasks can only reach here after the automatic review/verification gates below.
      messages.push({
        role: "user",
        content: "The coding task is still incomplete. Use tools to continue toward the acceptance criteria."
      });
      continue;
    }

    let stepMadeProgress = false;

    for (const toolCall of calls) {
      throwIfStopRequested();
      const name = toolCall.function?.name;
      const args = normalizeArgs(toolCall.function?.arguments);

      if (!name) continue;

      const callKey = toolCallKey(name, args);
      const recentCalls = Array.isArray((state.controllerState || {}).recentToolCalls)
        ? (state.controllerState || {}).recentToolCalls
        : [];
      const matchingRecent = recentCalls.filter(item => item.key === callKey).pop();
      if (matchingRecent && Number(matchingRecent.count || 0) >= MAX_REPEATABLE_TOOL_CALLS &&
          !isEditTool(name) && name !== "run_command") {
        const reason =
          "Cody blocked this repeated tool action after " +
          MAX_REPEATABLE_TOOL_CALLS +
          " repetitions. Reassess the task and choose a different action.";
        state.lastError = reason;
        await patch({
          controllerState: {
            ...(state.controllerState || {}),
            noProgressTurns: Number((state.controllerState || {}).noProgressTurns || 0) + 1
          },
          lastError: reason
        });
        await event("tool_blocked", {
          tool: name,
          reason,
          activity: "Breaking a repeated tool loop",
          message: reason
        });
        messages.push({
          role: "tool",
          tool_name: name,
          content: JSON.stringify({ blocked: true, repeatedAction: true, reason })
        });
        continue;
      }

      await event("tool_started", {
        tool: name,
        path: args.path || null,
        activity: toolActivity(name, args),
        message: toolActivity(name, args)
      });
      let result;

      if (
        name === "run_command" &&
        (state.controllerState || {}).reviewRequiresEdit
      ) {
        result = {
          blocked: true,
          reason: "The independent review rejected the current implementation. A corrective edit is required before another verification command."
        };
        state.lastError = result.reason;
        await event("tool_blocked", { tool: name, reason: result.reason });
      }

      if (result === undefined && name === "run_command") {
        const commandCheck = safeCommand(args.command, task);
        if (!commandCheck.allowed) {
          result = { blocked: true, reason: commandCheck.reason };
          state.lastError = commandCheck.reason;
          await event("tool_blocked", { tool: name, reason: commandCheck.reason });
        }
      }

      if (result === undefined) {
        const failureKey = toolFailureKey(name, args);
        const priorFailures = Number(((state.controllerState || {}).toolFailureCounts || {})[failureKey] || 0);

        if (priorFailures >= 2) {
          result = {
            blocked: true,
            repeatedFailure: true,
            reason: "This exact tool action already failed twice. Cody must choose a different approach instead of repeating it blindly."
          };
          state.lastError = result.reason;
          await event("tool_blocked", {
            tool: name,
            reason: result.reason,
            activity: "Changing approach after repeated failure",
            message: result.reason
          });
        } else {
          try {
            throwIfStopRequested();
            result = await executeRegisteredTool(name, args, { signal: abortController.signal });
            throwIfStopRequested();
          } catch (error) {
          if (error.code === "CODY_STOPPED" || abortController.signal.aborted) {
            throw error;
          }
          result = { error: error.message };
          state.lastError = error.message;
          await event("tool_failed", {
            tool: name,
            error: error.message,
            activity: "Diagnosing failed tool action",
            message: error.message
          });
          }
        }
      }

      const resultText = clip(result);
      const failureKey = toolFailureKey(name, args);
      state.controllerState = recordToolProgress(state, name, args, result);
      const failureCounts = { ...((state.controllerState || {}).toolFailureCounts || {}) };
      if (result?.error || result?.blocked) {
        failureCounts[failureKey] = (failureCounts[failureKey] || 0) + 1;
      } else {
        delete failureCounts[failureKey];
      }
      state.controllerState = {
        ...(state.controllerState || {}),
        toolFailureCounts: failureCounts
      };

      await patch({ controllerState: state.controllerState });

      if (result?.error && isCodingWorkerTimeout(result)) {
        const timeoutCount = Number(state.controllerState.codingWorkerTimeouts || 0) + 1;
        state.controllerState = {
          ...(state.controllerState || {}),
          codingWorkerTimeouts: timeoutCount
        };
        await patch({ controllerState: state.controllerState });

        if (timeoutCount >= 2) {
          return finish(
            "paused",
            "Cody paused because the coding worker timed out twice. The worker/Shadow connection needs to be checked before Cody can safely continue.",
            "FIX"
          );
        }
      } else if (!result?.error) {
        state.controllerState = {
          ...(state.controllerState || {}),
          codingWorkerTimeouts: 0
        };
        await patch({ controllerState: state.controllerState });
      }

      messages.push({
        role: "tool",
        tool_name: name,
        content: resultText,
      });

      state.lastTool = name;
      state.lastToolResult = resultText;

      if (isReadTool(name) && args.path) {
        state.inspectedFiles = unique([...(state.inspectedFiles || []), args.path]);
        state.evidence = [
          ...(state.evidence || []),
          {
            type: "file_read",
            path: args.path,
            summary: resultText.slice(0, 9000),
            at: new Date().toISOString(),
          },
        ];
      }

      if (isSearchTool(name)) {
        state.evidence = [
          ...(state.evidence || []),
          { type: "search", path: args.path || null, query: args.searchTerm || null, summary: resultText.slice(0, 7000), at: new Date().toISOString() }
        ];
      }

      if (isEditTool(name) && result?.success !== false && !result?.error && !result?.blocked) {
        stepMadeProgress = true;
        state.controllerState = {
          ...(state.controllerState || {}),
          noProgressTurns: 0,
          recentToolCalls: []
        };
        if (args.path) state.changedFiles = unique([...(state.changedFiles || []), args.path]);
        state.phase = "TEST";
        state.lastError = null;
        state.tests = [];
        state.review = null;
        state.controllerState = {
          ...(state.controllerState || {}),
          reviewRequiresEdit: false,
        };
        await event("change_recorded", { tool: name, path: args.path || null });
      }

      if (name === "run_command") {
        const exitCode = resultExitCode(result);
        state.tests = [
          ...(state.tests || []),
          {
            command: args.command,
            cwd: args.cwd || workspace,
            exitCode,
            passed: exitCode === 0,
            output: resultText.slice(0, 10000),
            at: new Date().toISOString(),
          }
        ];
        if (exitCode !== 0) {
          state.phase = "FIX";
          state.lastError = resultText;
          await event("verification_failed", { command: args.command, exitCode });
        } else if (state.changedFiles.length > 0) {
          stepMadeProgress = true;
          state.phase = "REVIEW";
          state.lastError = null;
          await event("verification_passed", { command: args.command });
        }
      }

      await patch({
        phase: state.phase,
        lastAction: phaseActivity(state.phase),
        changedFiles: unique(state.changedFiles),
        inspectedFiles: unique(state.inspectedFiles),
        tests: state.tests,
        evidence: state.evidence,
        lastTool: name,
        lastToolResult: resultText,
        lastError: state.lastError || null,
        controllerState: state.controllerState,
      });

      if (!result?.error && !result?.blocked) {
        await event("tool_completed", {
          tool: name,
          path: args.path || null,
          activity: toolActivity(name, args),
          message: toolActivity(name, args)
        });
      }
    }

    if (mode === "development" || mode === "self-development") {
      const controller = state.controllerState || {};
      const noProgressTurns = stepMadeProgress
        ? 0
        : Number(controller.noProgressTurns || 0) + 1;

      state.controllerState = {
        ...controller,
        noProgressTurns
      };

      if (noProgressTurns >= MAX_NO_PROGRESS_TURNS) {
        const reassessments = Number(controller.reassessments || 0) + 1;
        const reason =
          "Cody has gathered evidence without making progress for " +
          MAX_NO_PROGRESS_TURNS +
          " consecutive steps.";
        state.controllerState = {
          ...state.controllerState,
          reassessments,
          noProgressTurns: 0,
          recentToolCalls: []
        };
        if (reassessments >= MAX_REASSESSMENTS_BEFORE_HELP) {
          const architectResult = await escalateToArchitect(
            reason + " It has already reassessed " + (reassessments - 1) + " time(s) without resolving the blocker.",
            {
              question: "What architectural approach should Tarvis take next?",
            }
          );
          if (architectResult) return architectResult;
        }
        state.lastError = reason + " Cody must reassess before continuing.";
        state.phase = state.changedFiles.length > 0 ? "TEST" : "IMPLEMENT";
        await event("no_progress_detected", {
          message: reason,
          activity: "Reassessing after no progress",
          reassessments
        });
        messages.push({
          role: "user",
          content:
            reason +
            " Stop repeating inspection. Re-evaluate the acceptance criteria, choose a different approach, and perform the next concrete action."
        });
      }
    }

    // Review is deliberately separate from the implementing model turn.
    if ((mode === "development" || mode === "self-development") &&
        state.phase === "REVIEW" &&
        state.changedFiles.length > 0) {
      try {
        const diff = await executeRegisteredTool("git_diff", { cwd: workspace });
        const review = await reviewChanges({
          task,
          plan: state.plan,
          diff: clip(diff, 28000),
          baselineDiff: state.controllerState?.baselineDiff || "",
          tests: state.tests,
          changedFiles: state.changedFiles,
        });
        state.review = review;
        state.improvementCandidates = [
          ...(state.improvementCandidates || []),
          ...(Array.isArray(review.improvementCandidates) ? review.improvementCandidates : [])
        ].slice(-20);
        state.controllerState = {
          ...(state.controllerState || {}),
          reviewRequiresEdit: !review.approved,
        };
        await patch({
          review,
          controllerState: state.controllerState,
          phase: review.approved ? "VERIFY" : "FIX"
        });
        await event("review_completed", review);

        if (!review.approved) {
          const repeatedReviewCount = Number((state.controllerState || {}).reviewRejections || 0) + 1;
          state.controllerState = {
            ...(state.controllerState || {}),
            reviewRejections: repeatedReviewCount
          };
          await patch({
            controllerState: state.controllerState,
            improvementCandidates: state.improvementCandidates
          });
          if (repeatedReviewCount >= 2) {
            const architectResult = await escalateToArchitect(
              "The independent reviewer rejected the implementation twice.",
              {
                question: "Please decide which review finding should drive the next implementation change and whether Tarvis itself needs an improvement.",
              }
            );
            if (architectResult) return architectResult;
          }
          messages.push({
            role: "user",
            content:
              "INDEPENDENT REVIEW FOUND PROBLEMS. Do not declare success. Inspect the actual code/diff and fix these findings, then rerun verification:\n- " +
              [...(review.issues || []), ...(review.requiredFixes || [])].join("\n- ")
          });
        } else {
          messages.push({
            role: "system",
            content: "Independent review approved the current change. Final saved-file verification is required before completion."
          });
        }
      } catch (error) {
        state.review = { approved: false, issues: ["Review execution failed: " + error.message], requiredFixes: ["Retry review."] };
        state.phase = "FIX";
        await patch({ review: state.review, phase: "FIX" });
      }
    }

    // Final verification is mechanical: re-read every changed file after review.
    if ((mode === "development" || mode === "self-development") &&
        state.phase === "VERIFY" &&
        state.changedFiles.length > 0) {
      let verified = true;
      for (const file of state.changedFiles) {
        try {
          const verifyResult = await executeRegisteredTool("read_file", { path: file });
          const text = clip(verifyResult, 3000);
          if (!text || /"error"\s*:/i.test(text)) verified = false;
          state.evidence = [
            ...(state.evidence || []),
            { type: "final_file_verification", path: file, summary: text, at: new Date().toISOString() }
          ];
        } catch {
          verified = false;
        }
      }
      if (verified) {
        return finish(
          "completed",
          lastAnswer || "Implementation completed and verified.",
          "COMPLETE"
        );
      }
      state.phase = "FIX";
      await patch({ phase: "FIX", lastError: "Final saved-file verification failed." });
      messages.push({
        role: "user",
        content: "Final saved-file verification failed. Re-read the affected files, diagnose the mismatch, fix it, and rerun verification."
      });
    }

    await patch({
      changedFiles: unique(state.changedFiles),
      inspectedFiles: unique(state.inspectedFiles),
      tests: state.tests,
      evidence: state.evidence,
      review: state.review,
      phase: state.phase,
    });
  }

  }
  catch (error) {
    if (error.code === "CODY_STOPPED" || abortController.signal.aborted) {
      await patch({ status: "paused", lastError: "Stopped by user.", lastAction: "stopped_by_user" });
      await event("task_stopped", { message: "Cody stopped by user." });

      if (taskId) {
        try {
          const stoppedTask = loadTask(taskId);
          const report = await persistAndUploadStoppedTask(taskId, stoppedTask);

          await event("task_report_upload", {
            uploaded: Boolean(report.uploaded),
            skipped: Boolean(report.skipped),
            repository: report.repository || null,
            branch: report.branch || null,
            path: report.path || null,
            commitSha: report.commitSha || null,
            localPath: report.localPath || null,
            statusCode: report.statusCode || null,
            error: report.error || null,
            reason: report.reason || null,
            message: report.uploaded
              ? "Stopped task report uploaded to GitHub."
              : report.skipped
                ? "Stopped task report upload skipped."
                : "Stopped task report upload failed.",
          });

          if (report.uploaded) {
            console.log(
              "[TARVIS TASK REPORT] Uploaded stopped task:",
              report.repository + "/" + report.path,
              report.commitSha ? "(" + report.commitSha.slice(0, 7) + ")" : ""
            );
          } else if (report.skipped) {
            console.warn("[TARVIS TASK REPORT] Upload skipped:", report.reason);
          } else {
            console.error(
              "[TARVIS TASK REPORT] Upload failed:",
              report.error,
              report.statusCode ? "(HTTP " + report.statusCode + ")" : ""
            );
          }
        } catch (reportError) {
          console.error(
            "[TARVIS TASK REPORT] Could not persist/upload stopped task:",
            reportError.message
          );
        }
      }

      await syncKeepAwake(false);
      if (taskId) activeTaskControllers.delete(taskId);
      return "Cody stopped by user.";
    }
    throw error;
  }

  if (state.totalSteps >= MAX_TOTAL_STEPS) {
    return finish(
      "paused",
      `Cody paused task ${state.id || "without persistence"} after reaching the long-horizon safety budget. Progress and evidence were preserved; this is not a claim of completion.`,
      state.phase
    );
  }

  // A run boundary is not task completion. Continue automatically with the durable state.
  await patch({
    status: "running",
    autoContinueRuns: (state.autoContinueRuns || 0) + 1,
    consecutiveNoProgressRuns: 0,
    lastAction: "auto_continue",
  });
  await event("auto_continue", { nextRun: (state.autoContinueRuns || 0) + 1 });
  await syncKeepAwake(false);
  if (taskId) activeTaskControllers.delete(taskId);
  return runAgent(task, { taskId, maxSteps: runBudget, mode, workspace });
}

function requestStop(taskId) {
  const controller = activeTaskControllers.get(taskId);
  if (!controller) return false;

  controller.abort();

  try {
    const current = loadTask(taskId);
    if (current.status === "running") {
      updateTask(taskId, {
        status: "stopping",
        lastAction: "stop_requested",
        lastError: "Stop requested by user."
      });
    }
    appendTaskEvent(taskId, "stop_requested", { message: "Cody stop requested by user." });
  } catch {}

  return true;
}

module.exports = { runAgent, requestStop };
