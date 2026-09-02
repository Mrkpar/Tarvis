const { Ollama } = require("ollama");
const {
  getToolDefinitions,
  executeTool,
} = require("./toolRegistry");

const ollama = new Ollama();

const MODEL = "qwen3:8b";

async function runAgent(task, options = {}) {
  const maxSteps = options.maxSteps || 20;
  const isInvestigation =
    /\b(investigate|trace|find the code|find where|analyze the code|understand the code)\b/i.test(
      task
    );

  const isDevelopment =
    /\b(add|change|modify|edit|update|fix|implement|create|remove|delete|refactor|rewrite)\b/i.test(
      task
    );

  let developmentChangedFile = false;
  const developmentReadFiles = new Set();
  let developmentMustEdit = false;
  let developmentTargetFile = null;
  let developmentLastReadContent = null;

  if (isDevelopment) {
    const laptopPathMatch = task.match(/C:\\Users\\User\\[^"`\r\n]+?\.(?:py|js|jsx|ts|tsx|json|md|css|html|java|cpp|h|hpp|cs|go|rs|php|rb|sh|yml|yaml|xml|txt)\b/i);

    if (laptopPathMatch) {
      developmentTargetFile = laptopPathMatch[0].replace(/[.,;]+$/, "");
      console.log(`[AGENT] Development target from task: ${developmentTargetFile}`);
    }
  }

  const investigationState = {
    searches: 0,
    searchTerms: new Set(),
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
    if (!isInvestigation) return;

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
2. Search for relevant code instead of guessing.
3. Read the relevant files.
4. Make the smallest sensible changes.
5. Run tests or commands after making changes.
6. If something fails, inspect the error and fix the problem.
7. Continue until the task is actually completed or you genuinely cannot
   continue.
8. Never pretend that something worked if you did not verify it.
9. Explain what you did after finishing.

You are operating as an engineer, not just a chatbot.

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
- C:\Users\User
- The user's development projects may exist here.
- Use laptop_* tools for files on the laptop.

IMPORTANT MACHINE ROUTING:
- C:\Users\User\kube-homeassistant-integration is on the LAPTOP.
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

  const tools = getToolDefinitions();

  for (let step = 1; step <= maxSteps; step++) {
    console.log(`\n[AGENT] Step ${step}/${maxSteps}`);
    console.log(`[AGENT] Asking Qwen to decide the next action...`);

    const startTime = Date.now();

    try {
      const response = await ollama.chat({
  model: MODEL,
  messages,
  tools,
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
        console.log(
          `[AGENT] Qwen content: ${assistantMessage.content.substring(0, 500)}`
        );
      }

      if (isDevelopment && developmentMustEdit && (!assistantMessage.tool_calls || assistantMessage.tool_calls.length === 0)) {
        console.log(`[AGENT] Development controller: Qwen returned no edit tool call. Forcing edit.`);

        messages.push({
          role: "user",
          content:
            "DEVELOPMENT CONTROLLER:\\n\\n" +
            "You MUST edit the file now.\\n" +
            "Do NOT explain, review, summarize, or recommend.\\n" +
            "Your NEXT response MUST contain an editing tool call.\\n" +
            "Use laptop_edit_file because the target file is on the laptop.\\n" +
            "The requested change is still incomplete."
        });

        continue;
      }

      messages.push(assistantMessage);

      if (assistantMessage.tool_calls && assistantMessage.tool_calls.length > 0) {
        for (const toolCall of assistantMessage.tool_calls) {
          const name = toolCall.function.name;
          const args = toolCall.function.arguments || {};

          console.log(`[AGENT] Calling tool: ${name}`);
          console.log(`[AGENT] Arguments:`, args);

          try {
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
              (
                name === "edit_file" ||
                name === "write_file" ||
                name === "laptop_edit_file"
              )
            ) {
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

            const result = await executeTool(name, args);

            updateInvestigationEvidence(name, result);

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

              if (!developmentTargetFile) {
                developmentTargetFile = args.path;
                console.log(
                  `[AGENT] Development target locked: ${developmentTargetFile}`
                );
              }

              if (args.path === developmentTargetFile && typeof result === "string") {
                developmentLastReadContent = result;
              }

              developmentMustEdit = true;
              console.log(
                `[AGENT] Development state: inspected ${args.path}; edit is now required`
              );
            }
          }

            console.log(
              `[AGENT] Investigation state: searches=${investigationState.searches}, ` +
              `uniqueSearchTerms=${investigationState.searchTerms.size}, ` +
              `uniqueFilesRead=${investigationState.filesRead.size}`
            );

            if (
              isDevelopment &&
              (
                name === "edit_file" ||
                name === "write_file" ||
                name === "laptop_edit_file"
              )
            ) {
              developmentChangedFile = true;
              developmentMustEdit = false;
              console.log(`[AGENT] Development state: file modified`);
            }

            console.log(`[AGENT] Tool completed: ${name}`);

            messages.push({
              role: "tool",
              content:
                typeof result === "string"
                  ? result
                  : JSON.stringify(result, null, 2),
            });
          } catch (error) {
            console.error(`[AGENT] Tool error in ${name}:`, error.message);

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

      if (isInvestigation) {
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

           if (isInvestigation) {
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

      if (isDevelopment && !developmentChangedFile) {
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
              ? "A relevant file has already been inspected. DO NOT read it again unless an edit failed because the exact text was not found.\n" +
                "Your NEXT action MUST be an editing tool call.\n\n"
              : "Inspect the relevant source first, then perform the requested edit.\n\n") +
            "Make ONLY the requested modification.\n" +
            "Use the SMALLEST possible edit.\n" +
            "Do NOT rewrite, reformat, improve, or modify unrelated code.\n" +
            "For laptop_edit_file, oldText MUST be copied exactly from the source you actually inspected, including indentation, spaces, punctuation, and line breaks.\n" +
            "Do NOT invent or reconstruct oldText from memory.\n" +
            "If an edit fails because oldText was not found, inspect the file again and use the exact text that is actually present.\n" +
            "After a successful edit, verify the requested change with a read or search tool.\n\n" +
            "DO NOT explain or review the code.\n" +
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
      return assistantMessage.content;
    } catch (error) {
      console.error(`[AGENT] Qwen error:`, error);

      return `Tarvis encountered an error while reasoning: ${error.message}`;
    }
  }

  return "I reached my maximum number of agent steps before completing the task.";
}

module.exports = {
  runAgent,
};
