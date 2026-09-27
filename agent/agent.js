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

const host =
  process.env.TARVIS_OLLAMA_HOST || "http://127.0.0.1:11434";

const ollama = new Ollama({ host });

const MODEL = "qwen3:8b";

const codingWorker = require("./tools/codingWorker");

const MAX_NO_PROGRESS_RUNS = 3;

const CONTEXT_COMPACTION_THRESHOLD = 28;
const CONTEXT_KEEP_MESSAGES = 12;
const CONTEXT_SUMMARY_MAX_CHARS = 7000;
const CONTEXT_SUMMARY_INPUT_MAX_CHARS = 30000;

const LEGACY_LAPTOP_TOOL_MAP = {
  laptop_list_directory: "list_directory",
  laptop_read_file: "read_file",
  laptop_search_files: "search_files",
  laptop_edit_file: "edit_file",
};

async function executeAgentTool(name, args) {
  const routedName = LEGACY_LAPTOP_TOOL_MAP[name] || name;
  if (routedName !== name) {
    console.log(`[AGENT] Redirecting legacy ${name} -> ${routedName}`);
  }
  return executeRegisteredTool(routedName, args);
}

async function runAgent(task, options = {}) {
  const isInvestigation =
    /\b(investigate|trace|find the code|find where|analyze the code|understand the code)\b/i.test(
      task
    );

  const isDevelopment =
    /\b(add|change|modify|edit|update|fix|implement|create|remove|delete|refactor|rewrite|build|develop)\b/i.test(
      task
    );

  const isSelfDevelopment =
    /\b(self[- ]development|develop yourself|improve yourself|teach yourself|new capability for yourself|build (?:a )?new capability for yourself|autonomously (?:build|add|implement|develop))\b/i.test(
      task
    ) ||
    (
      isDevelopment &&
      /\b(yourself|your own capability|your own capabilities|tarvis)\b/i.test(task) &&
      /\b(capability|tool|integration|feature)\b/i.test(task)
    );

  const isKubeInvestigation =
    isInvestigation &&
    /\b(kube|kubebt|kubecommands|open_door_async|close_door_async|toggle_door_async|ble|bleak|c30b)\b/i.test(
      task
    );

  const requestedMaxSteps =
    Number.isInteger(options.maxSteps) && options.maxSteps > 0
      ? options.maxSteps
      : null;

  const defaultMaxSteps =
    isSelfDevelopment ? 100 :
    isDevelopment ? 60 :
    isInvestigation ? 40 :
    20;

  const maxSteps = Math.min(requestedMaxSteps || defaultMaxSteps, 100);

  function inferWorkspace(taskText) {
    const explicit = taskText.match(/C:\\(?:code|Users\\hatsa)\\[^\\s"'\`]+/i);
    if (explicit) {
      const value = explicit[0].replace(/[.,;:)]+$/, "");
      if (value.toLowerCase().startsWith("c:\\code\\")) {
        const parts = value.split("\\");
        return parts.slice(0, 4).join("\\");
      }
      return value;
    }
    return "C:\\code";
  }

  let persistentTask = null;
  try {
    persistentTask = options.taskId
      ? loadTask(options.taskId)
      : createTask(task, { workspace: inferWorkspace(task), maxSteps });

    console.log("[AGENT] Persistent task:", persistentTask.id);
  } catch (error) {
    console.warn("[AGENT] Persistent task state unavailable:", error.message);
  }

  let developmentChangedFile = false;
  let developmentVerified = false;
  let developmentTested = false;
  let developmentTestPassed = false;
  let developmentTestFailed = false;
  let developmentTestCommand = null;
  const developmentReadFiles = new Set();
  let developmentMustEdit = false;
  let developmentTargetFile = null;
  let developmentLastReadContent = null;
  let developmentExpectedContent = null;
  let developmentEditNeedsRefresh = false;

  const selfDevelopmentChangedFiles = new Set();
  const selfDevelopmentVerifiedFiles = new Set();
  let selfDevelopmentTested = false;
  let selfDevelopmentTestPassed = false;
  let selfDevelopmentTestFailed = false;
  let selfDevelopmentLaptopAccessDenied = 0;
let selfDevelopmentFixEditRequired = false;
let selfDevelopmentExternalInvestigationComplete = false;

  if (persistentTask) {
    const controllerState = persistentTask.controllerState || {};

    developmentChangedFile = Boolean(controllerState.developmentChangedFile);
    developmentVerified = Boolean(controllerState.developmentVerified);
    developmentTested = Boolean(controllerState.developmentTested);
    developmentTestPassed = Boolean(controllerState.developmentTestPassed);
    developmentTestFailed = Boolean(controllerState.developmentTestFailed);
    developmentTestCommand = controllerState.developmentTestCommand || null;
    developmentMustEdit = Boolean(controllerState.developmentMustEdit);
    developmentTargetFile = controllerState.developmentTargetFile || developmentTargetFile;
    // File contents are deliberately not persisted. A resumed task must
    // re-read the actual file before relying on source text.
    developmentLastReadContent = null;
    developmentExpectedContent = null;
    developmentEditNeedsRefresh = Boolean(controllerState.developmentEditNeedsRefresh);

    selfDevelopmentTested = Boolean(controllerState.selfDevelopmentTested);
    selfDevelopmentTestPassed = Boolean(controllerState.selfDevelopmentTestPassed);
    selfDevelopmentTestFailed = Boolean(controllerState.selfDevelopmentTestFailed);
    selfDevelopmentLaptopAccessDenied =
      Number.isInteger(controllerState.selfDevelopmentLaptopAccessDenied)
        ? controllerState.selfDevelopmentLaptopAccessDenied
        : 0;
    selfDevelopmentFixEditRequired = Boolean(controllerState.selfDevelopmentFixEditRequired);
    selfDevelopmentExternalInvestigationComplete =
      Boolean(controllerState.selfDevelopmentExternalInvestigationComplete);

    for (const file of persistentTask.inspectedFiles || []) {
      developmentReadFiles.add(file);
    }

    for (const file of persistentTask.changedFiles || []) {
      selfDevelopmentChangedFiles.add(file);
    }

    if (persistentTask.status === "paused" && persistentTask.lastError) {
      console.log("[AGENT] Resuming persisted task:", persistentTask.lastError);
    }
  }

  const runNumber = (persistentTask?.autoContinueRuns || 0) + 1;
  const runStartProgressSignature = persistentTask
    ? JSON.stringify({
        phase: persistentTask.phase || null,
        changedFiles: persistentTask.changedFiles || [],
        inspectedFiles: persistentTask.inspectedFiles || [],
        lastAction: persistentTask.lastAction || null,
        lastError: persistentTask.lastError || null,
      })
    : null;

  function getControllerState() {
    return {
      developmentChangedFile,
      developmentVerified,
      developmentTested,
      developmentTestPassed,
      developmentTestFailed,
      developmentTestCommand,
      developmentMustEdit,
      developmentTargetFile,
      developmentEditNeedsRefresh,
      selfDevelopmentTested,
      selfDevelopmentTestPassed,
      selfDevelopmentTestFailed,
      selfDevelopmentLaptopAccessDenied,
      selfDevelopmentFixEditRequired,
      selfDevelopmentExternalInvestigationComplete,
    };
  }

  function persistControllerState(extra = {}) {
    if (!persistentTask) return;

    persistentTask = updateTask(persistentTask.id, {
      controllerState: {
        ...getControllerState(),
        ...extra,
      },
    });
  }

  function emitTaskEvent(type, data = {}) {
    if (!persistentTask) return;

    persistentTask = appendTaskEvent(persistentTask.id, type, {
      run: runNumber,
      step: persistentTask.step || 0,
      phase: getTaskPhase(),
      ...data,
    });
  }

  async function syncShadowKeepAwake(active) {
    if (!codingWorker.enabled()) {
      return;
    }

    try {
      const result = active
        ? await codingWorker.keepAwakeAcquire("cody")
        : await codingWorker.keepAwakeRelease("cody");

      emitTaskEvent(active ? "keep_awake_acquired" : "keep_awake_released", {
        message: active
          ? "Shadow keep-awake acquired for the active Cody task."
          : "Shadow keep-awake released; normal idle behavior can resume.",
        supported: result?.supported !== false,
      });

      console.log(
        "[AGENT] Shadow keep-awake " + (active ? "acquired." : "released.")
      );
    } catch (error) {
      console.warn(
        "[AGENT] Shadow keep-awake request failed; continuing Cody task:",
        error.message
      );
    }
  }

  emitTaskEvent(options.taskId ? "task_resumed" : "task_started", {
    message: options.taskId
      ? "Persistent Cody task resumed."
      : "Persistent Cody task started.",
  });

  await syncShadowKeepAwake(true);

  function getCurrentProgressSignature() {
    return JSON.stringify({
      phase: getTaskPhase(),
      changedFiles: [
        ...Array.from(selfDevelopmentChangedFiles),
        ...(developmentChangedFile && developmentTargetFile
          ? [developmentTargetFile]
          : []),
      ].sort(),
      inspectedFiles: Array.from(developmentReadFiles).sort(),
      lastAction: persistentTask?.lastAction || null,
      lastError: persistentTask?.lastError || null,
    });
  }

  const selfDevelopmentCoreFiles = [
    "C:\\code\\Tarvis\\package.json",
    "C:\\code\\Tarvis\\server\\server.js",
    "C:\\code\\Tarvis\\agent\\toolRegistry.js"
  ];

  function getMissingSelfDevelopmentCoreFile() {
    if (!isSelfDevelopment) return null;

    const inspected = new Set(
      Array.from(developmentReadFiles).map(file => String(file).toLowerCase())
    );

    return selfDevelopmentCoreFiles.find(
      file => !inspected.has(file.toLowerCase())
    ) || null;
  }

  function pushBlockedToolResult(reason, instruction, extra = {}) {
    messages.push({
      role: "tool",
      content: JSON.stringify({
        blocked: true,
        reason,
        instruction,
        ...extra
      })
    });
  }

  const isDocumentationTask =
    isDevelopment &&
    !isSelfDevelopment &&
    /\b(readme|documentation|document|docs)\b/i.test(task);

  const documentationEvidenceRequired = [
    'package.json',
    'agent\\agent.js'
  ];

  if (isDevelopment) {
    const explicitPathMatch = task.match(
      /C:\\(?:Users\\hatsa|code\\Tarvis)\\[^"`\r\n]+?\.(?:py|js|jsx|ts|tsx|json|md|css|html|java|cpp|h|hpp|cs|go|rs|php|rb|sh|yml|yaml|xml|txt)\b/i
    );

    if (explicitPathMatch) {
      developmentTargetFile = explicitPathMatch[0].replace(/[.,;]+$/, "");
      console.log(`[AGENT] Development target from task: ${developmentTargetFile}`);
    } else if (/README\.md/i.test(task) && /C:\\code\\Tarvis/i.test(task)) {
      developmentTargetFile = "C:\\code\\Tarvis\\README.md";
      console.log(`[AGENT] Development target inferred from task: ${developmentTargetFile}`);
    }
  }

  const investigationState = {
    searches: 0,
    searchTerms: new Set(),
    searchCalls: new Set(),
    filesRead: new Set(),
    readCounts: new Map(),
    lastReadPath: null,
    discoveredSymbols: new Set(),
    foundPublicOperation: false,
    foundCommandBuilder: false,
    foundSendFunction: false,
    foundBleWrite: false,
  };

  function updateInvestigationEvidence(name, result) {
    if (!isKubeInvestigation) return;

    const text = String(result || "");
    const combined = name + " " + text;

    if (/open_door_async|close_door_async|toggle_door_async|door.*async/i.test(combined)) {
      investigationState.foundPublicOperation = true;
    }

    if (/_build_c30b_command|build.*command|command.*build/i.test(combined)) {
      investigationState.foundCommandBuilder = true;
    }

    if (/_send_command_async|send.*command|transmit|write/i.test(combined)) {
      investigationState.foundSendFunction = true;
    }

    if (/write_gatt_char|write_characteristic|bleak|gatt.*write|characteristic.*write/i.test(combined)) {
      investigationState.foundBleWrite = true;
    }
  }

  const messages = [
    {
      role: "system",
      content: `
You are Tarvis, an autonomous personal AI coding and computer assistant.

You have access to tools that allow you to inspect files, search projects,
modify files and execute PowerShell commands.

Your job is to accomplish the user's requested task, not merely explain
how the user could accomplish it.

IMPORTANT BEHAVIOR:

1. Inspect before changing.
2. For coding tasks, start by discovering the approved workspace/project with list_workspaces and list_directory. Do not guess a user's Windows profile, OneDrive, laptop, or historical project path.
3. Search for relevant code instead of guessing.
3. Read the relevant files.
4. Make the smallest sensible changes.
5. Run tests or commands after making changes.
6. If something fails, inspect the error and fix the problem.
7. Continue until the task is actually completed or you genuinely cannot
   continue.
8. Never pretend that something worked if you did not verify it.
9. Explain what you did after finishing.

You are operating as an engineer, not just a chatbot.

SMART HOME TOOLS:

You can directly control real devices through your available tools.

GARDEN LIGHTS:
- The garden lights are controlled by a Shelly Plug S.
- Use shelly_garden_status when the user asks whether the garden lights are on or off.
- Use shelly_garden_control when the user asks to turn the garden lights on, turn them off, or toggle them.
- Valid actions are: on, off, toggle.
- These tools perform real actions on the user's garden lights.
- Do NOT claim that you are unable to control smart-home devices when the appropriate Shelly tool is available.
- Do NOT merely explain how the user could control the lights themselves.
- When the user asks you to control the garden lights, actually call the appropriate tool.
- After a control tool succeeds, report the verified result to the user.


SELF-DEVELOPMENT TASKS:

When the user asks you to build, add, or develop a new capability for yourself:
- Treat C:\\code\\Tarvis as your primary project unless the user explicitly names another project.
- Follow this workflow: INVESTIGATE -> DESIGN -> IMPLEMENT -> TEST -> FIX -> VERIFY.
- Start by understanding the existing Tarvis architecture instead of searching unrelated projects.
- Prefer listing the Tarvis project and reading known architecture files over repeatedly searching generic filenames.
- Likely high-value files include package.json, index.js, server\\server.js, agent\\agent.js,
  agent\\toolRegistry.js, and the relevant files under agent\\tools.
- You may inspect or modify another machine/project only when the requested capability genuinely requires it.
- New capabilities may require multiple files. Do not assume there is only one target file.
- Keep the implementation minimal, but complete the real integration rather than stopping at a design proposal.
- After implementation, run an appropriate test or syntax/runtime check.
- If a test fails, inspect the failure, fix it, and test again.
- Verify the changed files before claiming completion.
- Do not drift into KUBE/BLE code unless the user's task is actually about KUBE/BLE.
- For capabilities involving an external application or service, investigate the integration mechanism itself.
- Do NOT search the laptop filesystem merely because the capability is "on the laptop".
- Only use laptop_* tools when you have a concrete laptop file, directory, process, or implementation dependency that must actually be inspected or modified.


When a task involves investigating or understanding code:

1. Locate the requested project using the appropriate machine's tools.
2. List directories only when needed to locate the relevant code.
3. SEARCH the project for relevant function names, classes, protocol names,
   libraries, or keywords before concluding where the implementation is.
4. READ the relevant source files after finding them.
5. TRACE the actual call flow between functions and files.
6. Base your answer on code you actually read, not on filenames or guesses.
7. If you have not read the relevant implementation, you are NOT finished.
8. For investigation-only tasks, do not modify files or run commands that
   change anything.
9. Only stop and answer after you have enough evidence from the source code.

IMPORTANT INVESTIGATION MODE:

For investigation tasks, investigation and final answering are separate phases.

During investigation:
- DO NOT write a long explanation.
- DO NOT summarize the code.
- DO NOT provide recommendations.
- DO NOT produce a final answer.
- Your response should be extremely short and should normally contain a tool call.
- Prefer using tools to gather evidence.

After every tool result, determine the next missing piece of evidence.

For code-tracing tasks, explicitly look for:
1. The implementation of the relevant operation.
2. The function that constructs or prepares the data.
3. The function that actually sends/writes/transmits the data.
4. The callers of those functions.
5. The chain connecting the functions across files.

If you have not established the actual call flow, you are NOT finished.

Only provide the final explanation when the investigation is complete
or you genuinely cannot continue.

If the answer is YES:
- provide the final answer

During investigation, keep your reasoning response short.
Prefer another tool call over explaining partial findings.

Never treat reading one source file as sufficient evidence for a request that
asks you to trace code across files or functions.

Do not ask the user to copy files into the conversation when you can inspect
the files yourself.

You have access to two computers:

SHADOW PC:
- C:\code\Tarvis
- Use local tools for files on the Shadow.

LAPTOP:
- C:\Users\hatsa
- The user's development projects may exist here.
- Use laptop_* tools for files on the laptop.

IMPORTANT MACHINE ROUTING:
- C:\Users\hatsa\kube-homeassistant-integration is on the LAPTOP.
- NEVER use local search_files or read_file for that project.
- Use laptop_search_files and laptop_read_file instead.

Available tools:

Shadow:
- list_directory
- read_file
- write_file
- search_files
- run_command

Laptop:
- laptop_list_directory
- laptop_read_file
- laptop_search_files

When the user explicitly says "on the laptop", use laptop_* tools.

IMPORTANT:
Use tools when they are necessary.
Once you have enough information to answer the user's request, stop using
tools and provide the answer.

Do not repeatedly call the same tool with the same arguments unless there
is a good reason.
`,
    },
    {
      role: "user",
      content: task,
    },
  ];

  // Coding projects are owned by the approved coding workspace and are accessed
  // through Cody when TARVIS_CODING_WORKER_URL is configured. The legacy
  // laptop tool surface is never exposed to the model.
  const toolMachine = "local";
  let tools = getToolDefinitions({ machine: toolMachine });

  // ============================================================
  // SELF-DEVELOPMENT TOOL FILTER
  // ============================================================
  // Remove tools from Qwen's available tool list before the model
  // can select them. The execution firewall below remains as a
  // second layer of protection.
  if (isSelfDevelopment) {
    const blockedToolNames = new Set();

    // Once laptop filesystem access has repeatedly failed, do not
    // show laptop filesystem tools to Qwen anymore.
    if (selfDevelopmentLaptopAccessDenied >= 2) {
      for (const tool of tools) {
        if (tool && tool.function && tool.function.name &&
            tool.function.name.startsWith("laptop_")) {
          blockedToolNames.add(tool.function.name);
        }
      }

      console.log(
        "[AGENT] SELF-DEV TOOL FILTER: removing laptop tools after repeated access denial"
      );
    }

    // YouTube development should not use unrelated home automation
    // tools such as Shelly.
    for (const tool of tools) {
      if (
        tool &&
        tool.function &&
        tool.function.name &&
        (
          tool.function.name.startsWith("shelly_") ||
          tool.function.name.startsWith("ble_") ||
          tool.function.name.startsWith("kube_")
        )
      ) {
        blockedToolNames.add(tool.function.name);
      }
    }

    tools = tools.filter(
      (tool) =>
        tool &&
        tool.function &&
        !blockedToolNames.has(tool.function.name)
    );

    console.log(
      "[AGENT] SELF-DEV AVAILABLE TOOLS:",
      tools.map((tool) => tool.function.name)
    );
  }

  // ============================================================
  // SELF-DEVELOPMENT TOOL FIREWALL
  // ============================================================

  function isSelfDevelopmentToolAllowed(name, args) {
    if (!isSelfDevelopment) {
      return { allowed: true };
    }

    const requestedPath = String(args?.path || "");
    const pathLower = requestedPath.toLowerCase();

    const taskMentionsShelly =
      /\\b(shelly|garden lights?|smart[- ]?home|relay)\\b/i.test(task);

    const taskMentionsKube =
      /\\b(kube|kubebt|kubecommands|bleak|ble|c30b|door)\\b/i.test(task);

    // Never use unrelated Shelly tools.
    if (name.startsWith("shelly_") && !taskMentionsShelly) {
      return {
        allowed: false,
        reason: "Shelly is unrelated to the current self-development task."
      };
    }

    // Never enter unrelated KUBE/BLE projects.
    if (
      !taskMentionsKube &&
      /kube-homeassistant|kubebt|kubecommands|bleak|c30b/i.test(pathLower)
    ) {
      return {
        allowed: false,
        reason: "KUBE/BLE is unrelated to the current self-development task."
      };
    }

    // During investigation, Tarvis must inspect its own architecture first.
    const missingCoreFile = getMissingSelfDevelopmentCoreFile();

    if (missingCoreFile) {
      const isCorrectCoreRead =
        name === "read_file" &&
        pathLower === missingCoreFile.toLowerCase();

      const isTarvisDirectory =
        name === "list_directory" &&
        (
          pathLower === "c:\\code\\tarvis" ||
          pathLower === "c:\\code\\tarvis\\agent" ||
          pathLower === "c:\\code\\tarvis\\agent\\tools"
        );

      if (!isCorrectCoreRead && !isTarvisDirectory) {
        return {
          allowed: false,
          reason:
            "Tarvis core architecture must be inspected before external exploration.",
          instruction:
            "Your next action MUST read: " + missingCoreFile
        };
      }
    }

    // After repeated laptop filesystem failures, stop guessing paths.
    if (
      selfDevelopmentLaptopAccessDenied >= 2 &&
      name.startsWith("laptop_")
    ) {
      return {
        allowed: false,
        reason:
          "Laptop filesystem access has repeatedly failed.",
        instruction:
          "Stop guessing laptop directories. Continue from Tarvis and use another implementation or testing approach."
      };
    }

    return { allowed: true };
  }

  function getTaskPhase() {
    if (isSelfDevelopment) {
      if (selfDevelopmentChangedFiles.size === 0) {
        if (getMissingSelfDevelopmentCoreFile()) {
          return "INVESTIGATE";
        }

        // Cody now runs its coding surface exclusively through the approved
        // Shadow/C:\\code workspace. The legacy laptop investigation phase is
        // intentionally not part of the self-development loop anymore.
        return "IMPLEMENT";
      }

      if (selfDevelopmentTestFailed) {
        return "FIX";
      }

      if (!selfDevelopmentTested || !selfDevelopmentTestPassed) {
        return "TEST";
      }

      if (selfDevelopmentVerifiedFiles.size < selfDevelopmentChangedFiles.size) {
        return "VERIFY";
      }

      return "COMPLETE";
    }

    if (isDevelopment) {
      if (!developmentChangedFile) {
        return developmentReadFiles.size > 0 ? "IMPLEMENT" : "INVESTIGATE";
      }

      if (developmentTestFailed) {
        return "FIX";
      }

      if (!developmentTested || !developmentTestPassed) {
        return "TEST";
      }

      return developmentVerified ? "COMPLETE" : "VERIFY";
    }

    return isInvestigation ? "INVESTIGATE" : "GENERAL";
  }


  function formatMessageForCompaction(message) {
    if (!message) return "";

    const role = message.role || "unknown";
    const content = typeof message.content === "string"
      ? message.content
      : JSON.stringify(message.content || "");

    const toolCalls = message.tool_calls
      ? "\nTOOL_CALLS: " + JSON.stringify(message.tool_calls)
      : "";

    const clippedContent = content.length > 5000
      ? content.slice(0, 5000) + "\n[message content clipped]"
      : content;

    return "ROLE: " + role + "\n" + clippedContent + toolCalls;
  }

  async function compactConversationContext(step) {
    if (messages.length <= CONTEXT_COMPACTION_THRESHOLD) {
      return false;
    }

    let keepFrom = Math.max(2, messages.length - CONTEXT_KEEP_MESSAGES);

    while (
      keepFrom > 2 &&
      messages[keepFrom] &&
      messages[keepFrom].role === "tool"
    ) {
      keepFrom--;
    }

    if (keepFrom <= 2) {
      return false;
    }

    const history = messages
      .slice(2, keepFrom)
      .map(formatMessageForCompaction)
      .join("\n\n");

    const previousSummary = persistentTask?.contextSummary
      ? "\n\nPREVIOUS COMPACTED SUMMARY:\n" + persistentTask.contextSummary
      : "";

    const boundedHistory =
      history.length > CONTEXT_SUMMARY_INPUT_MAX_CHARS
        ? history.slice(-CONTEXT_SUMMARY_INPUT_MAX_CHARS) +
          "\n[older compaction input clipped]"
        : history;

    const summaryPrompt =
      "You are maintaining compact memory for an autonomous coding agent. " +
      "Summarize the older conversation history so the agent can continue the " +
      "same task after context compaction. Preserve only actionable facts: " +
      "the user's exact objective, discovered project/files, important code " +
      "findings, edits already made, commands/tests and their results, errors, " +
      "constraints, and unresolved next steps. Do not invent facts. Do not give " +
      "new recommendations. Keep the summary under 6000 characters.\n\n" +
      "ORIGINAL TASK:\n" + task +
      previousSummary +
      "\n\nOLDER AGENT HISTORY:\n" + boundedHistory;

    try {
      const summaryResponse = await ollama.chat({
        model: MODEL,
        messages: [
          {
            role: "system",
            content:
              "Produce a concise factual continuation summary for another coding-agent run."
          },
          {
            role: "user",
            content: summaryPrompt
          }
        ],
        think: false,
        options: { num_predict: 700 },
      });

      const summary = String(summaryResponse.message?.content || "").trim();

      if (!summary) {
        throw new Error("Context compaction produced an empty summary.");
      }

      const clippedSummary =
        summary.length > CONTEXT_SUMMARY_MAX_CHARS
          ? summary.slice(0, CONTEXT_SUMMARY_MAX_CHARS) +
            "\n[summary clipped]"
          : summary;

      messages.splice(
        2,
        keepFrom - 2,
        {
          role: "system",
          content:
            "COMPACTED CODING-AGENT HISTORY\n\n" +
            "This summary replaces older tool conversation. " +
            "Treat it as historical evidence, not as a replacement for reading " +
            "the actual files when verification is required.\n\n" +
            clippedSummary
        }
      );

      if (persistentTask) {
        persistentTask = updateTask(persistentTask.id, {
          contextSummary: clippedSummary,
          contextCompactions: (persistentTask.contextCompactions || 0) + 1,
          compactedMessageCount:
            (persistentTask.compactedMessageCount || 0) + (keepFrom - 2),
          lastCompactedAt: new Date().toISOString(),
          phase: getTaskPhase(),
        });
      }

      emitTaskEvent("context_compacted", {
        messageCount: keepFrom - 2,
        remainingMessages: messages.length,
      });

      console.log(
        "[AGENT] Context compacted: " +
        (keepFrom - 2) +
        " older messages summarized; " +
        messages.length +
        " messages remain."
      );

      return true;
    } catch (error) {
      console.warn(
        "[AGENT] Context compaction failed; retaining existing history:",
        error.message
      );
      return false;
    }
  }

  function createPersistentTaskContext(step) {
    const compactedSummary = persistentTask?.contextSummary
      ? "\nCOMPACTED HISTORY SUMMARY:\n" + persistentTask.contextSummary + "\n"
      : "";

    const inspectedFiles = developmentReadFiles.size > 0
      ? Array.from(developmentReadFiles).join(', ')
      : 'none';

    return 'PERSISTENT TASK CONTEXT\n\n' +
      'This is the original user task. It is authoritative and MUST remain your focus:\n' +
      task + '\n\n' +
      'Current agent state:\n' +
      '- Run: ' + runNumber + '\n' +
      '- Step: ' + step + '/' + maxSteps + '\n' +
      '- Total steps across runs: ' + (persistentTask?.totalSteps || step) + '\n' +
      '- Development task: ' + (isDevelopment ? 'yes' : 'no') + '\n' +
      '- Self-development task: ' + (isSelfDevelopment ? 'yes' : 'no') + '\n' +
      '- Investigation task: ' + (isInvestigation ? 'yes' : 'no') + '\n' +
      '- KUBE-specific investigation: ' + (isKubeInvestigation ? 'yes' : 'no') + '\n' +
      '- Phase: ' + getTaskPhase() + '\n' +
      '- Step budget: ' + maxSteps + '\n' +
      '- Target file: ' + (developmentTargetFile || 'not explicitly locked') + '\n' +
      '- Files already inspected: ' + inspectedFiles + '\n' +
      '- Target modified: ' + (developmentChangedFile ? 'yes' : 'no') + '\n' +
      '- Target tested: ' + (developmentTested ? 'yes' : 'no') + '\n' +
      '- Target test passed: ' + (developmentTestPassed ? 'yes' : 'no') + '\n' +
      '- Target test failed: ' + (developmentTestFailed ? 'yes' : 'no') + '\n' +
      '- Last test command: ' + (developmentTestCommand || 'none') + '\n' +
      '- Target verified: ' + (developmentVerified ? 'yes' : 'no') + '\n' +
      '- Self-development changed files: ' + (selfDevelopmentChangedFiles.size > 0 ? Array.from(selfDevelopmentChangedFiles).join(', ') : 'none') + '\n' +
      '- Self-development tested since last change: ' + (selfDevelopmentTested ? 'yes' : 'no') + '\n' +
      '- Self-development test passed: ' + (selfDevelopmentTestPassed ? 'yes' : 'no') + '\n' +
      '- Self-development test failed: ' + (selfDevelopmentTestFailed ? 'yes' : 'no') + '\n' +
      '- Self-development verified files: ' + (selfDevelopmentVerifiedFiles.size > 0 ? Array.from(selfDevelopmentVerifiedFiles).join(', ') : 'none') + '\n' +
      '- Self-development next required core file: ' + (getMissingSelfDevelopmentCoreFile() || 'none') + '\n' +
      '- Laptop access-denied count: ' + selfDevelopmentLaptopAccessDenied + '\n' +
      '- Edit refresh required: ' + (developmentEditNeedsRefresh ? 'yes' : 'no') + '\n\n' +
      '- Context compactions: ' + (persistentTask?.contextCompactions || 0) + '\n' +
      '- Compacted messages: ' + (persistentTask?.compactedMessageCount || 0) + '\n' +
      '- Last compaction: ' + (persistentTask?.lastCompactedAt || 'none') + '\n' +
      compactedSummary +
      'IMPORTANT:\n' +
      'Do not replace, reinterpret, or invent the user task.\n' +
      'Do not switch to another project or unrelated task.\n' +
      'Use the actual task above as the source of truth.\n' +
      'Continue working toward completing it.\n';
  }

  for (let step = 1; step <= maxSteps; step++) {
    if (persistentTask) {
      persistentTask = updateTask(persistentTask.id, {
        status: "running",
        run: runNumber,
        step,
        totalSteps: (persistentTask.totalSteps || 0) + 1,
        phase: getTaskPhase(),
        changedFiles: [
          ...Array.from(selfDevelopmentChangedFiles),
          ...(developmentChangedFile && developmentTargetFile
            ? [developmentTargetFile]
            : []),
        ],
        inspectedFiles: Array.from(developmentReadFiles),
        lastAction: "model_step",
      });
    }
    emitTaskEvent("step_started", {
      message: "Cody started an agent step.",
      step,
      maxSteps,
    });

    console.log(`\n[AGENT] Step ${step}/${maxSteps}`);
    console.log(`[AGENT] Asking Qwen to decide the next action...`);

    const startTime = Date.now();

    try {
      await compactConversationContext(step);

      const persistentTaskContext = {
        role: "system",
        content: createPersistentTaskContext(step),
      };

      const messagesForQwen = [
        messages[0],
        persistentTaskContext,
        ...messages.slice(1),
      ];

      // Build the tool list for the CURRENT phase.
      // This prevents Qwen from repeatedly selecting tools that are
      // irrelevant to the current self-development state.
      let toolsForStep = tools;

      if (isSelfDevelopment) {
        const phase = getTaskPhase();

        const phaseToolNames = {
          INVESTIGATE: new Set([
            "list_directory",
            "read_file",
            "search_files",
          ]),

          EXTERNAL_INVESTIGATE: new Set([
            "list_directory",
            "read_file",
            "search_files",
            "laptop_list_directory",
            "laptop_read_file",
            "laptop_search_files",
          ]),

          IMPLEMENT: new Set([
            "read_file",
            "write_file",
            "edit_file",
            "laptop_read_file",
            "laptop_edit_file",
          ]),

          TEST: new Set([
            "read_file",
            "run_command",
          ]),

          FIX: new Set([
            "read_file",
            "write_file",
            "edit_file",
            "laptop_read_file",
            "laptop_edit_file",
          ]),

          VERIFY: new Set([
            "read_file",
            "laptop_read_file",
          ]),

          COMPLETE: new Set([
            "read_file",
            "laptop_read_file",
          ]),
        };

        const allowedForPhase = phaseToolNames[phase];

        if (allowedForPhase) {
          toolsForStep = tools.filter(
            (tool) =>
              tool &&
              tool.function &&
              allowedForPhase.has(tool.function.name)
          );
        }

        console.log(
          "[AGENT] SELF-DEV PHASE:",
          phase,
          "TOOLS:",
          toolsForStep.map((tool) => tool.function.name)
        );
      }

      const response = await ollama.chat({
  model: MODEL,
  messages: messagesForQwen,
  tools: toolsForStep,
  think: false,
  options: isInvestigation
    ? { num_predict: 120 }
    : undefined,
});

      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

      console.log(`[AGENT] Qwen responded after ${elapsed}s`);
console.log(
  `[AGENT] Generated tokens: ${response.eval_count ?? "unknown"}`
);

console.log(
  `[AGENT] Generation time: ${
    response.eval_duration
      ? (response.eval_duration / 1e9).toFixed(2)
      : "unknown"
  }s`
);

      const assistantMessage = response.message;

      console.log(
        `[AGENT] Has tool calls: ${
          assistantMessage.tool_calls &&
          assistantMessage.tool_calls.length > 0
        }`
      );

      if (assistantMessage.content) {
        console.log(`[AGENT] Qwen response: ${assistantMessage.content}`);
      }

      if (
        isSelfDevelopment &&
        (!assistantMessage.tool_calls || assistantMessage.tool_calls.length === 0)
      ) {
        const changedFiles = Array.from(selfDevelopmentChangedFiles);
        const unverifiedFile = changedFiles.find(
          file => !selfDevelopmentVerifiedFiles.has(file)
        );

        if (changedFiles.length === 0) {
          const phase = getTaskPhase();
          const missingCoreFile = getMissingSelfDevelopmentCoreFile();

          console.log(
            `[AGENT] Self-development controller: phase=${phase}, no implementation change yet.`
          );

          if (phase === "INVESTIGATE" && missingCoreFile) {
            messages.push({
              role: "user",
              content:
                "SELF-DEVELOPMENT CONTROLLER:\n\n" +
                "The task is still in INVESTIGATE.\n" +
                `Your NEXT response MUST contain this exact tool call: read_file on ${missingCoreFile}.\n` +
                "Inspect the actual Tarvis architecture before implementation.\n" +
                "Do not answer with prose.\n" +
                "Do not invent files, directories, packages, APIs, or architecture.\n" +
                "Do not access the laptop yet unless the inspected Tarvis architecture shows that it is genuinely required.\n" +
                "Do not provide a final answer yet."
            });

            continue;
          }

          if (phase === "EXTERNAL_INVESTIGATE") {
            messages.push({
              role: "user",
              content:
                "SELF-DEVELOPMENT CONTROLLER:\n\n" +
                "Tarvis core architecture has now been inspected.\n\n" +
                "The task is now in EXTERNAL_INVESTIGATE.\n" +
                "Before implementing anything, you MUST investigate the actual laptop environment relevant to the original task.\n\n" +
                "Your NEXT response MUST contain a laptop investigation tool call.\n" +
                "Use laptop_list_directory, laptop_search_files, or laptop_read_file.\n\n" +
                "Do NOT edit the laptop yet.\n" +
                "Do NOT invent directories, files, browsers, applications, APIs, or paths.\n" +
                "Do NOT provide a plan or recommendations instead of investigating.\n" +
                "Use the results of the investigation to determine what implementation is actually possible.\n" +
                "Do not provide a final answer yet."
            });

            continue;
          }

          if (phase === "IMPLEMENT") {
            messages.push({
              role: "user",
              content:
                "SELF-DEVELOPMENT CONTROLLER:\n\n" +
                "INVESTIGATION IS COMPLETE.\n\n" +
                "The task is now in IMPLEMENT.\n" +
                "Your previous response did not make an implementation change.\n\n" +
                "Your NEXT response MUST contain an actual file-editing tool call.\n" +
                "Use edit_file or write_file for Tarvis files, or laptop_edit_file if the inspected architecture proves that a laptop file must be changed.\n\n" +
                "Do NOT respond with a plan.\n" +
                "Do NOT describe what you intend to implement.\n" +
                "Do NOT provide recommendations.\n" +
                "Do NOT answer with prose.\n" +
                "Do NOT simulate a tool call in prose.\n\n" +
                "Use the architecture you already inspected.\n" +
                "Make the smallest concrete implementation change that moves the original task forward.\n" +
                "Do not provide a final answer yet."
            });

            continue;
          }

          messages.push({
            role: "user",
            content:
              "SELF-DEVELOPMENT CONTROLLER:\n\n" +
              `The current self-development phase is ${phase}.\n` +
              "The task is incomplete and you must perform the next required action with an available tool.\n" +
              "Do not provide a final answer yet."
          });

          continue;
        }

        if (selfDevelopmentTestFailed) {
          console.log(
            `[AGENT] Self-development controller: test failed; fix required.`
          );

          messages.push({
            role: "user",
            content:
              "SELF-DEVELOPMENT CONTROLLER:\n\n" +
              "The latest implementation test FAILED.\n" +
              "The task is now in the FIX phase.\n" +
              "Your NEXT response MUST use an implementation tool to inspect and fix the problem.\n" +
              "After fixing it, run the test again.\n" +
              "Do not provide a final answer yet."
          });

          continue;
        }

        if (!selfDevelopmentTested || !selfDevelopmentTestPassed) {
          console.log(
            `[AGENT] Self-development controller: implementation changed; test required.`
          );

          messages.push({
            role: "user",
            content:
              "SELF-DEVELOPMENT CONTROLLER:\n\n" +
              "Implementation changes exist, but a successful test has not yet been recorded.\n" +
              "Your NEXT response MUST use run_command to run an appropriate syntax, unit, or runtime test.\n" +
              "The test must actually succeed (exitCode 0) before verification can begin.\n" +
              "Do not provide a final answer yet."
          });

          continue;
        }

        if (unverifiedFile) {
          const verifyTool = unverifiedFile.startsWith("C:\\Users\\hatsa\\")
            ? "laptop_read_file"
            : "read_file";

          console.log(
            `[AGENT] Self-development controller: verification required for ${unverifiedFile}.`
          );

          messages.push({
            role: "user",
            content:
              "SELF-DEVELOPMENT CONTROLLER:\n\n" +
              "Testing has been performed, but changed files still need final verification.\n" +
              `Your NEXT response MUST use ${verifyTool} to read this changed file:\n${unverifiedFile}\n` +
              "Verify the actual saved implementation. Do not edit or provide a final answer in this step."
          });

          continue;
        }

        console.log(
          `[AGENT] Self-development task has implementation, testing, and file verification. Allowing final response.`
        );
      }

      if (
        isDevelopment &&
        !isSelfDevelopment &&
        (!assistantMessage.tool_calls || assistantMessage.tool_calls.length === 0)
      ) {
        // A development task is complete once the target was modified
        // and the modification was verified.
        if (
          developmentChangedFile &&
          developmentTested &&
          developmentTestPassed &&
          developmentVerified
        ) {
          console.log(`[AGENT] Development task complete: implementation, project verification, and file verification all passed. Allowing final response.`);
        } else {
          console.log(`[AGENT] Development controller: Qwen returned no tool call while task is incomplete. Forcing next action.`);

          const localReadTool =
            developmentTargetFile && developmentTargetFile.startsWith("C:\\Users\\hatsa\\")
              ? "laptop_read_file"
              : "read_file";
          const localEditTool =
            developmentTargetFile && developmentTargetFile.startsWith("C:\\Users\\hatsa\\")
              ? "laptop_edit_file"
              : "edit_file";

          let nextTool;
          let actionDescription;

          if (developmentTestFailed) {
            nextTool = localEditTool;
            actionDescription =
              "The last test failed. Inspect the failure already recorded in the task history and FIX the implementation now.";
          } else if (developmentChangedFile && !developmentTested) {
            nextTool = "run_command";
            actionDescription =
              "The implementation changed. Run an appropriate project test, build, typecheck, or syntax check now.";
          } else if (developmentChangedFile && developmentTested && developmentTestPassed && !developmentVerified) {
            nextTool = localReadTool;
            actionDescription =
              `The test passed. Verify the saved target file using ${nextTool}.`;
          } else if (developmentEditNeedsRefresh) {
            nextTool = localReadTool;
            actionDescription =
              `Refresh the target file using ${nextTool} before attempting another edit.`;
          } else if (developmentMustEdit) {
            nextTool = localEditTool;
            actionDescription =
              `Edit the target file now using ${nextTool}.`;
          } else {
            nextTool = localReadTool;
            actionDescription =
              "Inspect the relevant target file first, then edit it.";
          }

          messages.push({
            role: "user",
            content:
              "DEVELOPMENT CONTROLLER:\\n\\n" +
              "Your previous response did NOT perform the requested task.\\n\\n" +
              `Original task: ${task}\\n\\n` +
              `Target file: ${developmentTargetFile}\\n` +
              `Current action required: ${actionDescription}\\n\\n` +
              "Do NOT explain the code.\\n" +
              "Do NOT summarize the code.\\n" +
              "Do NOT provide recommendations.\\n" +
              "Do NOT answer with prose.\\n" +
              `Your NEXT response MUST contain the appropriate tool call: ${nextTool}.\\n` +
              "The task is incomplete until the actual file is modified and verified."
          });

          continue;
        }
      }

      messages.push(assistantMessage);

      if (assistantMessage.tool_calls && assistantMessage.tool_calls.length > 0) {
        for (const toolCall of assistantMessage.tool_calls) {
          const name = toolCall.function.name;
          const args = toolCall.function.arguments || {};

          console.log(`[AGENT] Calling tool: ${name}`);
          console.log(`[AGENT] Arguments:`, args);

          emitTaskEvent("tool_started", {
            tool: name,
            path: args.path || null,
          });

          try {
            // SELF-DEVELOPMENT RELEVANCE + PROGRESS FIREWALL
            if (isSelfDevelopment) {
              const requestedPath = String(args.path || "");
              const requestedPathLower = requestedPath.toLowerCase();
              const missingCoreFile = getMissingSelfDevelopmentCoreFile();

              const taskMentionsShelly =
                /\b(shelly|garden lights?|smart[- ]?home|relay)\b/i.test(task);

              const taskMentionsKube =
                /\b(kube|kubebt|kubecommands|ble|bleak|c30b|door)\b/i.test(task);

              if (name.startsWith("shelly_") && !taskMentionsShelly) {
                console.log(
                  `[AGENT] BLOCKED irrelevant Shelly tool during self-development: ${name}`
                );

                pushBlockedToolResult(
                  "This integration is unrelated to the current self-development task.",
                  "Do not use Shelly tools. Stay on the original capability task.",
                  { requestedTool: name }
                );

                continue;
              }

              if (
                !taskMentionsKube &&
                /kube-homeassistant|kubebt|kubecommands|bleak|c30b/i.test(requestedPath)
              ) {
                console.log(
                  `[AGENT] BLOCKED unrelated KUBE/BLE path: ${requestedPath}`
                );

                pushBlockedToolResult(
                  "KUBE/BLE is unrelated to the current self-development task.",
                  "Do not inspect unrelated projects. Stay in C:\\code\\Tarvis unless the requested capability genuinely requires another location.",
                  {
                    requestedTool: name,
                    path: requestedPath
                  }
                );

                continue;
              }

              if (missingCoreFile) {
                const allowedBootstrapRead =
                  name === "read_file" &&
                  requestedPathLower === missingCoreFile.toLowerCase();

                const allowedBootstrapList =
                  name === "list_directory" &&
                  (
                    requestedPathLower === "c:\\code\\tarvis" ||
                    requestedPathLower === "c:\\code\\tarvis\\agent" ||
                    requestedPathLower === "c:\\code\\tarvis\\agent\\tools"
                  );

                if (!allowedBootstrapRead && !allowedBootstrapList) {
                  console.log(
                    `[AGENT] BLOCKED premature self-development tool ${name}; core inspection required first`
                  );

                  pushBlockedToolResult(
                    "Core Tarvis architecture must be inspected before external exploration or implementation.",
                    `Your NEXT response MUST use read_file on: ${missingCoreFile}`,
                    {
                      requestedTool: name,
                      requestedPath: requestedPath || null
                    }
                  );

                  continue;
                }
              }

              if (
                selfDevelopmentTestFailed &&
                selfDevelopmentFixEditRequired &&
                name === "run_command"
              ) {
                console.log(
                  "[AGENT] BLOCKED repeated self-development test before a fix edit"
                );

                pushBlockedToolResult(
                  "The previous self-development test failed and no corrective edit has been made yet.",
                  "You MUST inspect the failure and make an actual implementation edit before running another test.",
                  {
                    requestedTool: name,
                    instruction:
                      "FIX phase requires: inspect -> edit -> TEST."
                  }
                );

                continue;
              }

              if (
                selfDevelopmentLaptopAccessDenied >= 2 &&
                name.startsWith("laptop_")
              ) {
                console.log(
                  "[AGENT] BLOCKED laptop filesystem loop after repeated access-denied errors"
                );

                pushBlockedToolResult(
                  "Laptop filesystem access has already failed repeatedly in this task.",
                  "Stop guessing laptop folders. Continue from the Tarvis project and use a different implementation/testing route.",
                  {
                    requestedTool: name,
                    accessDeniedCount: selfDevelopmentLaptopAccessDenied
                  }
                );

                continue;
              }
            }

            // HARD MACHINE ROUTING FOR DEVELOPMENT TASKS
            if (isDevelopment && developmentTargetFile) {
              const targetIsLocal = developmentTargetFile.startsWith("C:\\code\\Tarvis\\");
              const targetIsLaptop = developmentTargetFile.startsWith("C:\\Users\\hatsa\\");

              const laptopTool = name.startsWith("laptop_");
              const localTool = !laptopTool;

              if (targetIsLocal && laptopTool) {
                console.log(`[AGENT] BLOCKED laptop tool for local target: ${name}`);

                messages.push({
                  role: "tool",
                  content: JSON.stringify({
                    blocked: true,
                    reason: "The development target is on the Shadow PC.",
                    targetPath: developmentTargetFile,
                    requestedTool: name,
                    instruction: "This task targets C:\\\\code\\\\Tarvis. NEVER use laptop_* tools. Use local tools only."
                  }),
                });

                continue;
              }

              if (targetIsLaptop && localTool && (
                name === "read_file" ||
                name === "write_file" ||
                name === "edit_file" ||
                name === "search_files" ||
                name === "list_directory" ||
                name === "run_command"
              )) {
                console.log(`[AGENT] BLOCKED local tool for laptop target: ${name}`);

                messages.push({
                  role: "tool",
                  content: JSON.stringify({
                    blocked: true,
                    reason: "The development target is on the laptop.",
                    targetPath: developmentTargetFile,
                    requestedTool: name,
                    instruction: "This task targets C:\\\\Users\\\\hatsa. NEVER use local tools. Use laptop_* tools only."
                  }),
                });

                continue;
              }
            }

            if (
              isDevelopment &&
              args.path &&
              (name === "read_file" || name === "laptop_read_file")
            ) {
              const isLaptopPath = args.path.startsWith("C:\\Users\\hatsa\\");
              const isLocalPath = args.path.startsWith("C:\\code\\Tarvis\\");

              if (isLocalPath && name === "laptop_read_file") {
                console.log(`[AGENT] BLOCKED wrong read tool for local path: ${args.path}`);

                messages.push({
                  role: "tool",
                  content: JSON.stringify({
                    blocked: true,
                    reason: "This is a local Tarvis path, not a laptop path.",
                    requestedTool: name,
                    path: args.path,
                    instruction:
                      "Use read_file for C:\\\\code\\\\Tarvis paths. Do not use laptop_read_file."
                  }),
                });

                continue;
              }

              if (isLaptopPath && name === "read_file") {
                console.log(`[AGENT] BLOCKED wrong read tool for laptop path: ${args.path}`);

                messages.push({
                  role: "tool",
                  content: JSON.stringify({
                    blocked: true,
                    reason: "This is a laptop path, not a local Tarvis path.",
                    requestedTool: name,
                    path: args.path,
                    instruction:
                      "Use laptop_read_file for C:\\\\Users\\\\hatsa paths. Do not use read_file."
                  }),
                });

                continue;
              }
            }

            if (
              (isInvestigation || isSelfDevelopment) &&
              name.includes("search_files")
            ) {
              const searchKey = [
                name,
                String(args.path || "").toLowerCase(),
                String(args.searchTerm || "").trim().toLowerCase()
              ].join("|");

              if (investigationState.searchCalls.has(searchKey)) {
                console.log(`[AGENT] BLOCKED repeated search: ${searchKey}`);

                messages.push({
                  role: "tool",
                  content: JSON.stringify({
                    blocked: true,
                    reason: "This exact search was already performed.",
                    requestedTool: name,
                    path: args.path || null,
                    searchTerm: args.searchTerm || null,
                    instruction:
                      "Do not repeat the same search. Read a relevant result, list the project structure, or use a materially different search term."
                  }),
                });

                continue;
              }

              investigationState.searchCalls.add(searchKey);
            }

            if (
              isInvestigation &&
              name.includes("read_file") &&
              args.path &&
              investigationState.filesRead.has(args.path)
            ) {
              console.log(`[AGENT] BLOCKED repeated file read: ${args.path}`);

              messages.push({
                role: "tool",
                content: JSON.stringify({
                  blocked: true,
                  reason: "This file has already been read during this investigation.",
                  path: args.path,
                  instruction:
                    "Do not read this file again. Choose a different relevant file or search for callers/usages of the functions you discovered.",
                }),
              });

              continue;
            }
            if (
              isDevelopment &&
              !isSelfDevelopment &&
              name === "run_command"
            ) {
              developmentTested = true;
              developmentTestCommand = String(args.command || "");
              const exitCode =
                result &&
                typeof result === "object" &&
                typeof result.exitCode === "number"
                  ? result.exitCode
                  : null;

              developmentTestPassed = exitCode === 0;
              developmentTestFailed = exitCode !== 0;

              if (developmentTestFailed) {
                developmentVerified = false;
                developmentMustEdit = true;
              }

              console.log(
                `[AGENT] Development verification command: exitCode=${exitCode}, passed=${developmentTestPassed}`
              );
            }

            if (
              isDevelopment &&
              !isSelfDevelopment &&
              (
                name === "edit_file" ||
                name === "write_file" ||
                name === "laptop_edit_file"
              )
            ) {
              if (developmentEditNeedsRefresh) {
                console.log(
                  "[AGENT] BLOCKED development edit: target file must be refreshed after a failed edit."
                );

                messages.push({
                  role: "tool",
                  content: JSON.stringify({
                    blocked: true,
                    reason: "Target file must be refreshed after the previous edit failed.",
                    targetPath: developmentTargetFile,
                    instruction:
                      "Read the locked target file again before attempting another edit."
                  }),
                });

                continue;
              }

              if (developmentTargetFile && args.path !== developmentTargetFile) {
                console.log(
                  `[AGENT] BLOCKED development edit to wrong file: ${args.path}`
                );

                messages.push({
                  role: "tool",
                  content: JSON.stringify({
                    blocked: true,
                    reason: "Development edit target is locked.",
                    requestedPath: args.path,
                    targetPath: developmentTargetFile,
                    instruction:
                      `You MUST edit only ${developmentTargetFile}. Do not edit any other file.`
                  }),
                });

                continue;
              }

              if (
                name === "laptop_edit_file" &&
                developmentLastReadContent === null
              ) {
                console.log(
                  "[AGENT] BLOCKED development edit: target file has not been inspected yet."
                );

                messages.push({
                  role: "tool",
                  content: JSON.stringify({
                    blocked: true,
                    reason: "Target file must be read before editing.",
                    targetPath: developmentTargetFile,
                    instruction:
                      "Read the locked target file first. Then use the exact text from that file as oldText."
                  }),
                });

                continue;
              }

              if (
                (name === "edit_file" || name === "laptop_edit_file") &&
                developmentLastReadContent !== null &&
                typeof args.oldText === "string" &&
                !developmentLastReadContent.includes(args.oldText)
              ) {
                console.log(
                  `[AGENT] BLOCKED development edit: oldText was not found in the inspected file`
                );

                messages.push({
                  role: "tool",
                  content: JSON.stringify({
                    blocked: true,
                    reason: "The supplied oldText does not exist in the inspected target file.",
                    targetPath: developmentTargetFile,
                    instruction:
                      "Use the exact text from the file you actually inspected. Do not invent oldText."
                  }),
                });

                continue;
              }
            }

            

// ============================================================
            // ENFORCE SELF-DEVELOPMENT TOOL FIREWALL
            // ============================================================

            if (isSelfDevelopment) {
              const firewall = isSelfDevelopmentToolAllowed(name, args);

              if (!firewall.allowed) {
                console.log(
                  "[AGENT] SELF-DEV FIREWALL BLOCKED: " + name
                );
                console.log(
                  "[AGENT] Reason: " + firewall.reason
                );

                pushBlockedToolResult(
                  firewall.reason,
                  firewall.instruction ||
                    "Stay focused on the original self-development task.",
                  {
                    requestedTool: name,
                    requestedPath: args.path || null
                  }
                );

                continue;
              }
            }

            const result = await executeAgentTool(name, args);

if (isSelfDevelopment) {
  const isLaptopInvestigationTool =
    name === "laptop_list_directory" ||
    name === "laptop_read_file" ||
    name === "laptop_search_files";

  if (isLaptopInvestigationTool) {
    selfDevelopmentExternalInvestigationComplete = true;

    console.log(
      "[AGENT] Self-development state: external laptop investigation completed"
    );
  }
  const isEditTool =
    name === "edit_file" ||
    name === "write_file" ||
    name === "laptop_edit_file";

  if (isEditTool && args.path) {
    selfDevelopmentChangedFiles.add(args.path);
    selfDevelopmentVerifiedFiles.delete(args.path);
    selfDevelopmentTested = false;
    selfDevelopmentTestPassed = false;
    selfDevelopmentTestFailed = false;
    selfDevelopmentFixEditRequired = false;

    console.log(
      `[AGENT] Self-development state: changed ${args.path}; testing required again`
    );
  }

  if (name === "run_command") {
    selfDevelopmentTested = true;

    const exitCode =
      result &&
      typeof result === "object" &&
      typeof result.exitCode === "number"
        ? result.exitCode
        : null;

    selfDevelopmentTestPassed = exitCode === 0;
    selfDevelopmentTestFailed = exitCode !== 0;
    selfDevelopmentFixEditRequired = exitCode !== 0;

    console.log(
      `[AGENT] Self-development test result: exitCode=${exitCode}, passed=${selfDevelopmentTestPassed}, fixEditRequired=${selfDevelopmentFixEditRequired}`
    );
  }

  if (
    (name === "read_file" || name === "laptop_read_file") &&
    args.path &&
    selfDevelopmentChangedFiles.has(args.path)
  ) {
    selfDevelopmentVerifiedFiles.add(args.path);

    console.log(
      `[AGENT] Self-development state: verified saved file ${args.path}`
    );
  }
}

                        // Deterministic development edit for function parameter default values.
if (
  isDevelopment &&
  name === "laptop_read_file" &&
  developmentTargetFile
) {
  const resultText =
    typeof result === "string"
      ? result
      : typeof result?.content === "string"
        ? result.content
        : JSON.stringify(result);

  const functionMatch = task.match(
    /\b(?:the\s+)?([A-Za-z_][A-Za-z0-9_]*)\s+function\b/i
  );

  const parameterDefaultMatch = task.match(
    /\bparameter\s+([A-Za-z_][A-Za-z0-9_]*)\s+has\s+(?:a\s+)?default\s+value\s+(?:of\s+)?([A-Za-z0-9_.'"_-]+)/i
  );

  if (
    functionMatch &&
    parameterDefaultMatch &&
    args.path === developmentTargetFile
  ) {
    const functionName = functionMatch[1];
    const parameterName = parameterDefaultMatch[1];
    const defaultValue = parameterDefaultMatch[2].replace(/[.,;:!?]+$/, "");

    const functionRegex = new RegExp(
      "^(\\s*(?:async\\s+)?def\\s+" +
      functionName +
      "\\s*\\()([^\\n]*)(\\))",
      "m"
    );

    const match = resultText.match(functionRegex);

    if (match) {
      const parameters = match[2]
        .split(",")
        .map(p => p.trim())
        .filter(Boolean);

      const parameterIndex = parameters.findIndex(p =>
        new RegExp("^" + parameterName + "\\b").test(p)
      );

      if (parameterIndex !== -1) {
        const currentParameter = parameters[parameterIndex];

        const desiredParameter = parameterName + "=" + defaultValue;

        if (currentParameter !== desiredParameter) {
          parameters[parameterIndex] = desiredParameter;

          const oldText = match[0];

          const newText =
            match[1] +
            parameters.join(", ") +
            match[3];

          console.log(
            "[AGENT] Deterministic parameter-default edit:",
            parameterName,
            "=>",
            defaultValue
          );

          const editResult = await executeAgentTool("laptop_edit_file", {
            path: developmentTargetFile,
            oldText,
            newText
          });

          console.log(
            "[AGENT] Parameter-default edit completed:",
            editResult
          );

          const verificationResult = await executeAgentTool(
            "laptop_read_file",
            { path: developmentTargetFile }
          );

          const verificationText =
            typeof verificationResult === "string"
              ? verificationResult
              : typeof verificationResult?.content === "string"
                ? verificationResult.content
                : JSON.stringify(verificationResult);

          const expectedFunction =
            newText;

          const verified = verificationText.includes(expectedFunction);

          console.log(
            "[AGENT] Parameter-default verification:",
            verified ? "SUCCESS" : "FAILED"
          );

          if (!verified) {
            throw new Error(
              "Verification failed for parameter default change."
            );
          }

          developmentChangedFile = true;

          messages.push({
            role: "tool",
            content: JSON.stringify({
              success: true,
              verified: true,
              changedFile: developmentTargetFile,
              change:
                "Set default value of " +
                parameterName +
                " in " +
                functionName +
                "() to " +
                defaultValue
            })
          });

          continue;
        }

        console.log(
          "[AGENT] Parameter already has the requested default value. No deterministic edit performed."
        );
      }
    }
  }
}

// Deterministic development edit for simple explicit text replacements.
if (
  isDevelopment &&
  name === "laptop_read_file" &&
  developmentTargetFile
) {
  const resultText =
    typeof result === "string"
      ? result
      : typeof result?.content === "string"
        ? result.content
        : JSON.stringify(result);

  const replaceMatch = task.match(
    /\bchange\s+(?:the\s+)?(?:exact\s+)?text\s+["'`]([^"'`]+)["'`]\s+to\s+["'`]([^"'`]+)["'`]/i
  );

  if (replaceMatch && args.path === developmentTargetFile) {
    const oldText = replaceMatch[1];
    const newText = replaceMatch[2];

    console.log("[AGENT] Deterministic text replacement detected.");
    console.log("[AGENT] Old text:", oldText);
    console.log("[AGENT] New text:", newText);

    if (!resultText.includes(oldText)) {
      console.log(
        "[AGENT] Requested old text was not found in the target file."
      );
    } else {
      const occurrences = resultText.split(oldText).length - 1;

      if (occurrences !== 1) {
        console.log(
          `[AGENT] BLOCKED replacement: found ${occurrences} occurrences.`
        );

        messages.push({
          role: "tool",
          content: JSON.stringify({
            blocked: true,
            reason: "Replacement text was not unique.",
            occurrences,
            targetPath: developmentTargetFile
          })
        });

        continue;
      }

      console.log("[AGENT] Performing deterministic text replacement.");

      const editResult = await executeAgentTool("laptop_edit_file", {
        path: developmentTargetFile,
        oldText,
        newText
      });

      console.log(
        "[AGENT] Deterministic replacement completed:",
        editResult
      );

      const verificationResult = await executeAgentTool("laptop_read_file", {
        path: developmentTargetFile
      });

      const verificationText =
        typeof verificationResult === "string"
          ? verificationResult
          : typeof verificationResult?.content === "string"
            ? verificationResult.content
            : JSON.stringify(verificationResult);

      const expectedText = resultText.replace(oldText, newText);

      const verified = verificationText === expectedText;

      console.log(
        `[AGENT] Replacement verification: ${
          verified ? "SUCCESS" : "FAILED"
        }`
      );

      if (!verified) {
        throw new Error(
          `Verification failed for replacement: "${oldText}" -> "${newText}"`
        );
      }

      developmentChangedFile = true;

      messages.push({
        role: "tool",
        content: JSON.stringify({
          success: true,
          verified: true,
          changedFile: developmentTargetFile,
          change: `Changed "${oldText}" to "${newText}"`
        })
      });

      continue;
    }
  }
}
// Deterministic development edit for function parameter changes.
            if (
              isDevelopment &&
              name === "laptop_read_file" &&
              developmentTargetFile
            ) {
              const resultText =
                typeof result === "string"
                  ? result
                  : typeof result?.content === "string"
                    ? result.content
                    : JSON.stringify(result);

              console.log("[AGENT] Deterministic handler activated.");
              console.log("[AGENT] Read result type:", typeof result);

              const functionNameMatch = task.match(
                /\bfind the exact ([A-Za-z_][A-Za-z0-9_]*) function\b/i
              );

              const parameterMatch = task.match(
                /\badditional parameter named `?([A-Za-z_][A-Za-z0-9_]*)`?/i
              );

              console.log("[AGENT] Function match:", functionNameMatch);
              console.log("[AGENT] Parameter match:", parameterMatch);

              if (
                functionNameMatch &&
                parameterMatch &&
                args.path === developmentTargetFile
              ) {
                const functionName = functionNameMatch[1];
                const parameterName = parameterMatch[1];

                console.log(
                  `[AGENT] Parsed deterministic change: ${functionName}(${parameterName})`
                );

                const functionRegex = new RegExp(
                  "^(\\s*(?:async\\s+)?def\\s+" +
                  functionName +
                  "\\s*\\()([^\\n]*)(\\))",
                  "m"
                );

                const match = resultText.match(functionRegex);

                if (match) {
                  const existingParameters = match[2].trim();
                  const parameters = existingParameters
                    ? existingParameters.split(",").map(p => p.trim())
                    : [];

                  if (!parameters.includes(parameterName)) {
                    const separator = existingParameters ? ", " : "";

                    const oldText = match[0];

                    const newText =
                      match[1] +
                      match[2] +
                      separator +
                      parameterName +
                      match[3];

                    console.log(
                      "[AGENT] Performing deterministic function-parameter edit."
                    );

                    const editResult = await executeAgentTool("laptop_edit_file", {
                      path: developmentTargetFile,
                      oldText,
                      newText
                    });

                    console.log(
                      "[AGENT] Deterministic edit completed:",
                      editResult
                    );
                  } else {
                    console.log(
                      `[AGENT] Parameter ${parameterName} is already present. No edit needed.`
                    );
                  }

                  console.log("[AGENT] Verifying deterministic edit...");

                  const verificationResult = await executeAgentTool("laptop_read_file", {
                    path: developmentTargetFile
                  });

                  const verificationText =
                    typeof verificationResult === "string"
                      ? verificationResult
                      : typeof verificationResult?.content === "string"
                        ? verificationResult.content
                        : JSON.stringify(verificationResult);

                  const functionVerificationRegex = new RegExp(
                    "^\\s*(?:async\\s+)?def\\s+" +
                    functionName +
                    "\\s*\\([^\\n]*\b" +
                    parameterName +
                    "\b[^\\n]*\\)",
                    "m"
                  );

                  const verified = functionVerificationRegex.test(
                    verificationText
                  );

                  console.log(
                    `[AGENT] Verification result: ${verified ? "SUCCESS" : "FAILED"}`
                  );

                  if (!verified) {
                    throw new Error(
                      `Verification failed: ${functionName}() does not contain ${parameterName}.`
                    );
                  }

                  developmentChangedFile = true;

                  messages.push({
                    role: "tool",
                    content: JSON.stringify({
                      success: true,
                      verified: true,
                      changedFile: developmentTargetFile,
                      change: `Added parameter ${parameterName} to ${functionName}()`
                    })
                  });

                  continue;
                }
              }
            }updateInvestigationEvidence(name, result);

            if (name.includes("search_files")) {
              investigationState.searches++;

              if (args.searchTerm) {
                investigationState.searchTerms.add(args.searchTerm);
              }
            }

            if (
              isInvestigation &&
              name.includes("read_file") &&
              typeof result === "string"
            ) {
              const matches = result.matchAll(
                /^\s*(?:async\s+)?(?:def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/gm
              );

              for (const match of matches) {
                investigationState.discoveredSymbols.add(match[1]);
              }
            }

          if (name.includes("read_file") && args.path) {
            investigationState.filesRead.add(args.path);

            const count =
              investigationState.readCounts.get(args.path) || 0;

            investigationState.readCounts.set(args.path, count + 1);
            investigationState.lastReadPath = args.path;

            if (isDevelopment) {
              developmentReadFiles.add(args.path);

              if (args.path === developmentTargetFile) {
                if (typeof result === "string") {
                  developmentLastReadContent = result;
                }

                developmentEditNeedsRefresh = false;

                if (developmentChangedFile) {
                  if (developmentExpectedContent !== null) {
                    if (developmentLastReadContent === developmentExpectedContent) {
                      developmentVerified = true;
                
                      console.log(
                        `[AGENT] Development target verified: actual content matches expected content: ${args.path}`
                      );
                    } else {
                      developmentVerified = false;
                      developmentEditNeedsRefresh = false;
                      developmentMustEdit = true;
                
                      console.log(
                        `[AGENT] Development verification FAILED: actual content does not match expected content: ${args.path}`
                      );
                    }
                  } else {
                    developmentVerified = true;
                
                    console.log(
                      `[AGENT] Development target verified by its dedicated modification handler: ${args.path}`
                    );
                  }
                } else {
                  developmentMustEdit = true;

                  console.log(
                    `[AGENT] Development target inspected: ${args.path}; edit is now required`
                  );
                }
              } else {
                console.log(
                  `[AGENT] Development supporting file inspected: ${args.path}`
                );
              }
            }
          }

            console.log(
              `[AGENT] Investigation state: searches=${investigationState.searches}, ` +
              `uniqueSearchTerms=${investigationState.searchTerms.size}, ` +
              `uniqueFilesRead=${investigationState.filesRead.size}`
            );

            if (
              isDevelopment &&
              !isSelfDevelopment &&
              (
                name === "edit_file" ||
                name === "write_file" ||
                name === "laptop_edit_file"
              )
            ) {
              if (name === "write_file") {
                developmentExpectedContent = args.content;
              } else if (
                (name === "edit_file" || name === "laptop_edit_file") &&
                developmentLastReadContent !== null &&
                typeof args.oldText === "string" &&
                typeof args.newText === "string"
              ) {
                developmentExpectedContent =
                  developmentLastReadContent.replace(args.oldText, args.newText);
              }
              developmentChangedFile = true;
              developmentVerified = false;
              developmentTested = false;
              developmentTestPassed = false;
              developmentTestFailed = false;
              developmentTestCommand = null;
              developmentMustEdit = false;
              console.log(`[AGENT] Development state: file modified; project verification required`);
            }

            console.log(`[AGENT] Tool completed: ${name}`);

            emitTaskEvent("tool_completed", {
              tool: name,
              path: args.path || null,
            });

            persistControllerState();

            if (persistentTask) {
              persistentTask = updateTask(persistentTask.id, {
                phase: getTaskPhase(),
                changedFiles: [
          ...Array.from(selfDevelopmentChangedFiles),
          ...(developmentChangedFile && developmentTargetFile
            ? [developmentTargetFile]
            : []),
        ],
                inspectedFiles: Array.from(developmentReadFiles),
                lastAction: name,
                lastError: null,
              });
            }

            messages.push({
              role: "tool",
              content:
                typeof result === "string"
                  ? result
                  : JSON.stringify(result, null, 2),
            });
          } catch (error) {
            console.error(`[AGENT] Tool error in ${name}:`, error.message);

            emitTaskEvent("tool_failed", {
              tool: name,
              path: args.path || null,
            });

            if (
              isSelfDevelopment &&
              name.startsWith("laptop_") &&
              /access denied/i.test(String(error.message || ""))
            ) {
              selfDevelopmentLaptopAccessDenied++;

              console.log(
                `[AGENT] Self-development laptop access denied count: ${selfDevelopmentLaptopAccessDenied}`
              );
            }

            const isEditTool =
              name === "edit_file" ||
              name === "write_file" ||
              name === "laptop_edit_file";

            if (isDevelopment && isEditTool && developmentTargetFile) {
              developmentEditNeedsRefresh = true;
              developmentMustEdit = true;
              developmentVerified = false;
            }


            persistControllerState();

            if (persistentTask) {
              persistentTask = updateTask(persistentTask.id, {
                phase: getTaskPhase(),
                lastAction: name,
                lastError: error.message,
              });
            }

            messages.push({
              role: "tool",
              content: JSON.stringify({
                error: error.message,
              }),
            });
          }
        }

        continue;
      }

      if (isKubeInvestigation) {
        const evidenceComplete = (
          investigationState.foundPublicOperation &&
          investigationState.foundCommandBuilder &&
          investigationState.foundSendFunction &&
          investigationState.foundBleWrite
        );
        if (!evidenceComplete) {
          console.log(
            `[AGENT] Investigation evidence incomplete: ` +
            `public=${investigationState.foundPublicOperation}, ` +
            `builder=${investigationState.foundCommandBuilder}, ` +
            `send=${investigationState.foundSendFunction}, ` +
            `bleWrite=${investigationState.foundBleWrite}`
          );

          messages.push({
            role: "user",
            content:
              "INVESTIGATION CONTROLLER:\n\n" +
              "The investigation is NOT complete.\n\n" +
              "Do NOT provide a final answer.\n" +
              "Do NOT guess or invent code.\n\n" +
              "Continue inspecting the actual source code.\n" +
              "Find the missing implementation or its callers.\n" +
              "Your next response should normally contain ONLY a tool call."
          });

          continue;
        }
      }

           if (isKubeInvestigation) {
        console.log(
          `[AGENT] Investigation incomplete: no tool call. Forcing evidence-gathering step.`
        );

        const discovered = Array.from(
          investigationState.discoveredSymbols
          );

          messages.push({
            role: "user",
          content:
            "INVESTIGATION CONTROLLER:\n\n" +
            "You MUST continue investigating. Your previous response was premature.\n\n" +
            "DO NOT provide the final answer.\n" +
            "DO NOT summarize what you have already read.\n" +
            "DO NOT guess or invent functions, files, classes, UUIDs, characteristics, " +
            "commands, encryption steps, or call chains.\n\n" +

            `Files actually read so far: ${investigationState.filesRead.size}\n` +
            `Searches performed: ${investigationState.searches}\n` +
            `Discovered symbols: ${discovered.length > 0 ? discovered.join(", ") : "none"}\n\n` +

            "The requested task requires establishing the COMPLETE ACTUAL CALL CHAIN " +
            "from the public KUBE operation to the final BLE write.\n\n" +

            "You MUST now use a tool.\n\n" +

            "Priority order for the next investigation action:\n" +
            "1. Search for callers/usages of the exact functions discovered in the source.\n" +
            "2. Search for the public operation such as open_door_async, close_door_async, " +
            "toggle_door_async, or the exact operation actually found in the source.\n" +
            "3. Search for _send_command_async and its callers.\n" +
            "4. Search for _build_c30b_command and its callers.\n" +
            "5. Search for BLE write operations such as write_gatt_char or the exact BLE " +
            "write method actually used.\n" +
            "6. Read another relevant source file that connects the discovered functions.\n\n" +

            "Do not stop until the actual chain is established across the relevant files.\n" +
            "Your next response should normally contain ONLY a tool call."
        });

        continue;
      }

      if (
        isDevelopment &&
        !isSelfDevelopment &&
        developmentChangedFile &&
        developmentTestFailed
      ) {
        console.log(
          "[AGENT] Development controller: test failed; implementation fix is required before verification."
        );

        messages.push({
          role: "user",
          content:
            "DEVELOPMENT CONTROLLER:\n\n" +
            "The latest project test/build/typecheck FAILED.\n\n" +
            "Do NOT verify the file and do NOT provide a final answer yet.\n" +
            "Inspect the actual failure output, identify the cause, and make a concrete implementation edit.\n" +
            "After the fix, run an appropriate verification command again.\n" +
            "Your next action should normally be an edit_file/write_file tool call.\n"
        });

        continue;
      }

      if (
        isDevelopment &&
        !isSelfDevelopment &&
        developmentChangedFile &&
        !developmentTested
      ) {
        console.log(
          "[AGENT] Development controller: implementation changed; testing is required."
        );

        messages.push({
          role: "user",
          content:
            "DEVELOPMENT CONTROLLER:\n\n" +
            "The implementation has changed, but no successful project verification command has been recorded.\n\n" +
            "Run an appropriate test, build, typecheck, or syntax check now.\n" +
            "The command must actually execute against the project and return exitCode 0.\n" +
            "Do NOT provide a final answer yet.\n"
        });

        continue;
      }

      if (
        isDevelopment &&
        !isSelfDevelopment &&
        developmentChangedFile &&
        developmentTested &&
        developmentTestPassed &&
        !developmentVerified
      ) {
        console.log(
          `[AGENT] Development controller: modification exists but verification is required.`
        );

        const verifyTool =
          developmentTargetFile &&
          developmentTargetFile.startsWith("C:\\Users\\hatsa\\")
            ? "laptop_read_file"
            : "read_file";

        messages.push({
          role: "user",
          content:
            "DEVELOPMENT CONTROLLER:\n\n" +
            "The requested modification has been made, but it has NOT been verified yet.\n\n" +
            `Your NEXT response MUST contain a ${verifyTool} tool call.\n` +
            `Read ONLY the target file: ${developmentTargetFile}.\n` +
            "Do NOT edit anything.\n" +
            "Do NOT explain or summarize.\n" +
            "Do NOT provide a final answer.\n" +
            "Verify that the requested modification is actually present in the file.\n"
        });

        continue;
      }

      if (
        isDocumentationTask &&
        !developmentChangedFile
      ) {
        const missingEvidence = documentationEvidenceRequired.filter(required =>
          !Array.from(developmentReadFiles).some(read =>
            read.toLowerCase().endsWith(required.toLowerCase())
          )
        );

        if (missingEvidence.length > 0) {
          console.log(
            `[AGENT] Documentation controller: missing evidence: ${missingEvidence.join(", ")} `
          );

          messages.push({
            role: "user",
            content:
              "DOCUMENTATION CONTROLLER:\n\n" +
              "This is a documentation task. Before modifying the documentation, " +
              "you MUST inspect the following project files:\n\n" +
              missingEvidence.map(file => `- ${file}`).join("\n") +
              "\n\n" +
              "Use the appropriate read tool for each file.\n" +
              "Do NOT edit the documentation yet.\n" +
              "Do NOT explain or summarize.\n" +
              "Do NOT provide a final answer.\n" +
              "Use only facts verified from the actual project files."
          });

          continue;
        }
      }
  if (isDevelopment && !isSelfDevelopment && !developmentChangedFile) {
        console.log(
          `[AGENT] Development task incomplete: no file modification performed.`
        );

        const readFiles = Array.from(developmentReadFiles);

        messages.push({
          role: "user",
          content:
            "DEVELOPMENT CONTROLLER:\n\n" +
            "The requested modification has NOT been completed.\n\n" +
            (developmentMustEdit
              ? "A relevant file has already been inspected. Use the exact text from that file as oldText.\n" +
                "Your NEXT action MUST be an editing tool call using the exact inspected source.\n\n"
              : "Inspect the relevant source first, then perform the requested edit.\n\n") +
            "Make ONLY the requested modification.\n" +
            "Use the SMALLEST possible edit.\n" +
            "Do NOT rewrite, reformat, improve, or modify unrelated code.\n" +
            "For laptop_edit_file, oldText MUST be copied exactly from the source you actually inspected, including indentation, spaces, punctuation, and line breaks.\n" +
            "Do NOT invent or reconstruct oldText from memory.\n" +
            "If an edit fails because oldText was not found, inspect the file again and use the exact text that is actually present.\n" +
            "After a successful edit, verify the requested change with a read or search tool.\n\n" +
            "DO NOT explain or review the code.`r`nDO NOT summarize the file.`r`nDO NOT invent example code.`r`nDO NOT invent oldText.\n" +
            "DO NOT provide recommendations.\n" +
            "DO NOT provide a final answer.\n\n" +
            "Perform the requested modification yourself using the appropriate editing tool.\n" +
            (readFiles.length > 0
              ? `Files already inspected: ${readFiles.join(", ")}\n`
              : "") +
            "\nThe task is not complete until the file has actually been modified and the requested change has been verified."
        });

        continue;
      }

      console.log(`[AGENT] No more tools required.`);

      if (persistentTask) {
        emitTaskEvent("task_completed", {
          message: "Cody completed the task.",
        });

        await syncShadowKeepAwake(false);

        persistentTask = updateTask(persistentTask.id, {
          status: "completed",
          phase: getTaskPhase(),
          changedFiles: [
          ...Array.from(selfDevelopmentChangedFiles),
          ...(developmentChangedFile && developmentTargetFile
            ? [developmentTargetFile]
            : []),
        ],
          inspectedFiles: Array.from(developmentReadFiles),
          lastAction: "completed",
          lastError: null,
        });
      }

      return assistantMessage.content;
    } catch (error) {
      console.error(`[AGENT] Qwen error:`, error);

      if (persistentTask) {
        emitTaskEvent("task_failed", {
          message: "Cody encountered a reasoning error.",
        });

        await syncShadowKeepAwake(false);

        persistentTask = updateTask(persistentTask.id, {
          status: "failed",
          phase: getTaskPhase(),
          lastAction: "reasoning_error",
          lastError: error.message,
        });
      }

      return `Tarvis encountered an error while reasoning: ${error.message}`;
    }
  }

  if (persistentTask) {
    const progressSignature = getCurrentProgressSignature();
    const madeProgress = progressSignature !== runStartProgressSignature;
    const previousNoProgressRuns = persistentTask.consecutiveNoProgressRuns || 0;
    const consecutiveNoProgressRuns = madeProgress
      ? 0
      : previousNoProgressRuns + 1;
    const nextAutoContinueRuns = (persistentTask.autoContinueRuns || 0) + 1;

    if (consecutiveNoProgressRuns >= MAX_NO_PROGRESS_RUNS) {
      emitTaskEvent("task_paused", {
        reason: "no_progress",
        message:
          "Cody paused because no meaningful progress was made across consecutive runs.",
      });

      await syncShadowKeepAwake(false);

      persistentTask = updateTask(persistentTask.id, {
        status: "paused",
        phase: getTaskPhase(),
        run: runNumber,
        autoContinueRuns: nextAutoContinueRuns,
        consecutiveNoProgressRuns,
        lastAction: "auto_continue_stopped_no_progress",
        lastError:
          "Agent reached the step limit without making meaningful progress across " +
          consecutiveNoProgressRuns +
          " consecutive runs.",
      });

      console.warn(
        "[AGENT] Automatic continuation stopped: no meaningful progress."
      );

      return (
        "Tarvis paused task " +
        persistentTask.id +
        " because the agent made no meaningful progress across " +
        consecutiveNoProgressRuns +
        " consecutive runs. The task state is preserved for review/resume."
      );
    }

    emitTaskEvent("auto_continue", {
      message: "Cody reached the step limit and is automatically continuing.",
      progressMade: madeProgress,
      nextRun: nextAutoContinueRuns + 1,
    });

    persistentTask = updateTask(persistentTask.id, {
      status: "running",
      phase: getTaskPhase(),
      run: runNumber,
      autoContinueRuns: nextAutoContinueRuns,
      consecutiveNoProgressRuns,
      lastAction: "auto_continue",
      lastError: null,
    });

    console.log(
      "[AGENT] Step limit reached. Automatically continuing task " +
      persistentTask.id +
      " in run " +
      (nextAutoContinueRuns + 1) +
      ". Progress made: " +
      madeProgress
    );

    return runAgent(task, {
      taskId: persistentTask.id,
      maxSteps,
    });
  }

  return "I reached my maximum number of agent steps before completing the task.";
}

module.exports = {
  runAgent,
};























