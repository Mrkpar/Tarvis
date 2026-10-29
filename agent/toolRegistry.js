const {
  listDirectory,
  readFile,
  writeFile,
  searchFiles,
} = require("./tools/filesystem");
const {
  listDirectory: laptopListDirectory,
  readFile: laptopReadFile,
  searchFiles: laptopSearchFiles,
  editFile: laptopEditFile,
} = require("./tools/laptopWorker");
const { runCommand } = require("./tools/terminal");
const { getGardenStatus, controlGardenLights } = require("./tools/shelly");
const { getEveStatus, controlEveLights } = require("./tools/eve");

const fs = require("fs");
const { listWorkspaces, resolveWorkspacePath } = require("./tools/workspace");
const { gitStatus, gitDiff } = require("./tools/git");
const { createTask, loadTask, listTasks, updateTask } = require("./taskStore");
const codingWorker = require("./tools/codingWorker");
const { buildRepoMap: localBuildRepoMap } = require("./tools/repoMap");
const { verifyDeployable } = require("./tools/deployVerify");
const { prepareSession: prepareBrevSession, inspect: inspectBrev, inspectLibrary: inspectBrevLibrary, generateMusic: generateBrevMusic, downloadSongs: downloadBrevSongs, generateAndDownload: generateBrevAndDownload } = require("./tools/brev");
const { createMusicPlan } = require("./tools/musicDirector");
const { createMusicVideo } = require("./tools/musicVideo");

const tools = {
  repo_map: {
    description: "Build a concise map of an approved project: files plus important classes/functions. Use this early for coding tasks to understand the repository before repeatedly listing/searching files.",
    execute: async ({ path, maxFiles, maxFileChars }) => {
      if (codingWorker.enabled()) {
        return codingWorker.buildRepoMap(path, { maxFiles, maxFileChars });
      }
      return localBuildRepoMap(path, { maxFiles, maxFileChars });
    },
  },

  list_workspaces: {
    description: "List the approved project workspace roots Tarvis may access.",
    execute: async () => codingWorker.enabled()
      ? codingWorker.listWorkspaces()
      : listWorkspaces(),
  },

  create_task_state: {
    description: "Create persistent state for a long-running coding task.",
    execute: async ({ task, workspace, maxSteps }) =>
      createTask(task, { workspace, maxSteps }),
  },

  get_task_state: {
    description: "Load persistent state for a Tarvis coding task.",
    execute: async ({ taskId }) => loadTask(taskId),
  },

  list_task_states: {
    description: "List recent persistent Tarvis coding tasks.",
    execute: async () => listTasks(),
  },

  update_task_state: {
    description: "Update persistent state for a Tarvis coding task.",
    execute: async ({ taskId, patch }) => updateTask(taskId, patch),
  },

  git_status: {
    description: "Show Git status for the current project workspace.",
    execute: async ({ cwd }, options = {}) => codingWorker.enabled() ? codingWorker.gitStatus(cwd, options.signal) : gitStatus(cwd),
  },

  git_diff: {
    description: "Show the current Git diff for the current project workspace.",
    execute: async ({ cwd }, options = {}) => codingWorker.enabled() ? codingWorker.gitDiff(cwd, options.signal) : gitDiff(cwd),
  },

  verify_deployable: {
    description: "Mechanically verify that the saved coding changes exist in the approved workspace, that required project files are present, and that the project test command passes when available. This NEVER deploys or publishes anything.",
    execute: async ({ cwd, expectedChangedFiles = [], baselineDiff = "", baselineStatus = "" }, options = {}) =>
      verifyDeployable(cwd, expectedChangedFiles, baselineDiff, baselineStatus, options.signal),
  },


list_directory: {
description:
"List files and directories on the SHADOW PC only. Do NOT use this for paths under C:\\Users\\hatsa on the laptop.",
execute: async ({ path }, options = {}) => {
return codingWorker.enabled()
        ? codingWorker.listDirectory(path, options.signal)
        : listDirectory(path);
},
},

read_file: {
description:
"Read a text file on the SHADOW PC only. Do NOT use this for files under C:\\Users\\hatsa on the laptop.",
execute: async ({ path }, options = {}) => {
return codingWorker.enabled()
        ? codingWorker.readFile(path, options.signal)
        : readFile(path);
},
},

laptop_list_directory: {
description:
"List files and directories on the LAPTOP only. Use this for paths under C:\\Users\\hatsa. Do NOT use list_directory for laptop paths.",
execute: async ({ path }) => {
return laptopListDirectory(path);
},
},

laptop_read_file: {
description:
"Read a text file on the LAPTOP only. Use this for paths under C:\\Users\\hatsa. Do NOT use read_file for laptop files.",
execute: async ({ path }) => {
return laptopReadFile(path);
},
},

laptop_search_files: {
description:
"Search files recursively on the LAPTOP only. Use this for projects under C:\\Users\\hatsa. Do NOT use search_files for laptop projects.",
execute: async ({ path, searchTerm }) => {
return laptopSearchFiles(path, searchTerm);
},
},

  laptop_edit_file: {
    description:
      "Safely edit an existing text file on the LAPTOP. The oldText must exist exactly once.",
    execute: async ({ path, oldText, newText }) => {
      return laptopEditFile(path, oldText, newText);
    },
  },

write_file: {
description:
"Create or completely replace a text file. Use edit_file for targeted changes to existing files.",
execute: async ({ path, content }, options = {}) => {
return codingWorker.enabled()
        ? codingWorker.writeFile(path, content, options.signal)
        : writeFile(path, content);
},
},

edit_file: {
description:
"Safely edit an existing text file by replacing one exact text block with another. The old text must exist exactly once. Use this for targeted code changes instead of rewriting the whole file.",
execute: async ({ path, oldText, newText }) => {
if (codingWorker.enabled()) {
    return codingWorker.editFile(path, oldText, newText);
  }

  const safePath = resolveWorkspacePath(path);

  if (!fs.existsSync(safePath)) {
    throw new Error(`File does not exist: ${safePath}`);
  }

  const content = fs.readFileSync(safePath, "utf8");

  const occurrences = content.split(oldText).length - 1;

  if (occurrences === 0) {
    throw new Error(
      `The exact oldText was not found in ${path}. No changes were made.`
    );
  }

  if (occurrences > 1) {
    throw new Error(
      `The exact oldText occurs ${occurrences} times in ${path}. No changes were made because the edit is ambiguous.`
    );
  }

  const newContent = content.replace(oldText, newText);
  fs.writeFileSync(safePath, newContent, "utf8");

  return {
    success: true,
    path: safePath,
    message: "File edited successfully.",
  };
},

},

search_files: {
description:
"Search files recursively on the SHADOW PC only. Do NOT use this for files under C:\\Users\\hatsa on the laptop.",
execute: async ({ path, searchTerm }, options = {}) => {
return codingWorker.enabled()
        ? codingWorker.searchFiles(path, searchTerm, options.signal)
        : searchFiles(path, searchTerm);
},
},

run_command: {
description:
"Run a PowerShell command and return stdout, stderr and exit code.",
execute: async ({ command, cwd }, options = {}) => {
return codingWorker.enabled()
        ? codingWorker.runCommand(command, cwd, options.signal)
        : runCommand(command, cwd);
},
},


  shelly_garden_status: {
    description:
      "Get the current ON/OFF state of the garden lights through the local Shelly Plug S.",
    execute: async () => {
      return getGardenStatus();
    },
  },

  shelly_garden_control: {
    description:
      "Control the garden lights through the local Shelly Plug S. Use action on, off, or toggle. The tool verifies the resulting state.",
    execute: async ({ action }) => {
      return controlGardenLights(action);
    },
  },

  eve_status: {
    description:
      "Get the current ON/OFF state of Eve, the SONOFF MINIR4 eWeLink lights. Eve is the user's name for this eWeLink light device.",
    execute: async () => {
      return getEveStatus();
    },
  },

  brev_prepare_session: {
    description:
      "Open a persistent Brev.ai browser session on Shadow. Use this for first-time Brev authentication; the user logs in manually once and the saved browser profile is reused for future music jobs.",
    execute: async () => prepareBrevSession(),
  },

  brev_inspect: {
    description:
      "Inspect the currently available Brev.ai page controls and visible text. Use this to discover the current Brev UI before implementing or running generation automation.",
    execute: async () => inspectBrev(),
  },

  brev_inspect_library: {
    description:
      "Safely inspect the authenticated Brev.ai library and discover existing tracks plus download controls. This NEVER generates music and never clicks Generate or Download.",
    execute: async () => inspectBrevLibrary(),
  },

  brev_download: {
    description:
      "Test and perform Brev.ai's Download Songs action on the currently available library selection. This does not generate music. It captures any browser downloads and saves them under data/brev-downloads.",
    execute: async () => downloadBrevSongs(),
  },

  brev_generate: {
    description:
      "Generate music in the authenticated Brev.ai account. The prompt MUST be 400 characters or fewer. One generation normally produces two distinct songs. This performs a real paid-account generation and should only be used when the user has requested music generation.",
    execute: async ({ prompt, instrumental = true, private: isPrivate = true }) =>
      generateBrevMusic({ prompt, instrumental, private: isPrivate }),
  },

  brev_generate_and_download: {
    description:
      "Generate one Brev.ai music pair, wait for the two new songs to appear in the library, and download them to data/brev-downloads. This performs a real Brev generation and should only be used when the user has requested music generation and wants the resulting files.",
    execute: async ({ prompt, instrumental = true, private: isPrivate = true, waitTimeoutMs = 180000 }) =>
      generateBrevAndDownload({ prompt, instrumental, private: isPrivate, waitTimeoutMs }),
  },

  music_plan: {
    description:
      "Turn one user music request into a coherent playlist plan. Produces exactly the number of Brev prompts needed for the requested duration, normally using two songs per Brev generation. Every prompt is validated at 400 characters or fewer and intentionally varied to reduce repetitive songs. This only plans prompts; it does not generate music or spend Brev credits.",
    execute: async ({ request, durationMinutes, trackMinutes }) =>
      createMusicPlan({ request, durationMinutes, trackMinutes }),
  },

  music_create_video: {
    description:
      "Create a music video end to end: plan related but varied Brev prompts, generate and download the tracks, transfer archives to Shadow, concatenate tracks with generated pairs separated, create mood-specific artwork, and render an MP4 with FFmpeg. This spends Brev credits and runs a real generation. Default testMode is true and intentionally generates exactly two prompts/four songs (about 12 minutes). Do not upload to YouTube.",
    execute: async (args, options = {}) => createMusicVideo(args, options),
  },

  eve_control: {
    description:
      "Control Eve, the SONOFF MINIR4 eWeLink lights. Use action on or off. Eve is a real home device and this performs the requested physical action.",
    execute: async ({ action }) => {
      return controlEveLights(action);
    },
  },
};

function getToolDefinitions(options = {}) {
  const { machine } = options;

  const internalTools = new Set([
    "create_task_state",
    "get_task_state",
    "list_task_states",
    "update_task_state",
  ]);

  let availableTools = Object.entries(tools).filter(
    ([name]) => !internalTools.has(name)
  );

  if (machine === "local") {
    availableTools = availableTools.filter(([name]) => !name.startsWith("laptop_"));
  }

  if (machine === "laptop") {
    availableTools = availableTools.filter(([name]) =>
      name.startsWith("laptop_")
    );
  }

  return availableTools.map(([name, tool]) => ({
    type: "function",
    function: {
      name,
      description: tool.description,
      parameters: {
        type: "object",
        properties: getParameters(name),
        required: getRequired(name),
      },
    },
  }));
}

function getParameters(name) {
switch (name) {
case "repo_map":
  return {
    path: { type: "string", description: "Approved project workspace path." },
    maxFiles: { type: "integer", description: "Maximum source files to include." },
    maxFileChars: { type: "integer", description: "Maximum characters inspected per file." },
  };

case "create_task_state":
  return {
    task: { type: "string", description: "Original user task." },
    workspace: { type: "string", description: "Approved project workspace path." },
    maxSteps: { type: "integer", description: "Optional maximum agent steps." },
  };

case "get_task_state":
case "list_task_states":
  return name === "get_task_state"
    ? { taskId: { type: "string", description: "Persistent task ID." } }
    : {};

case "update_task_state":
  return {
    taskId: { type: "string", description: "Persistent task ID." },
    patch: { type: "object", description: "Fields to update in the task state." },
  };

case "git_status":
case "git_diff":
  return {
    cwd: { type: "string", description: "Approved project workspace path." },
  };

case "verify_deployable":
  return {
    cwd: { type: "string", description: "Approved project workspace path." },
    expectedChangedFiles: { type: "array", items: { type: "string" }, description: "Files Tarvis claims to have changed. The verifier checks that they actually exist in the saved workspace." },
    baselineDiff: { type: "string", description: "Git diff captured before the task started." },
    baselineStatus: { type: "string", description: "Git status captured before the task started." },
  };
case "list_directory":
return {
path: {
type: "string",
description: "Directory path.",
},
};

case "read_file":
  return {
    path: {
      type: "string",
      description: "Path to the file.",
    },
  };

case "write_file":
  return {
    path: {
      type: "string",
      description: "Path to the file.",
    },
    content: {
      type: "string",
      description: "Complete new file contents.",
    },
  };

case "edit_file":
  return {
    path: {
      type: "string",
      description: "Path to the existing file.",
    },
    oldText: {
      type: "string",
      description:
        "The exact text block to replace. It must occur exactly once.",
    },
    newText: {
      type: "string",
      description: "The replacement text.",
    },
  };

case "search_files":
  return {
    path: {
      type: "string",
      description: "Directory to search.",
    },
    searchTerm: {
      type: "string",
      description: "Text to search for.",
    },
  };

case "run_command":
  return {
    command: {
      type: "string",
      description: "PowerShell command to execute.",
    },
    cwd: {
      type: "string",
      description: "Working directory.",
    },
  };

case "shelly_garden_control":
  return {
    action: {
      type: "string",
      enum: ["on", "off", "toggle"],
      description:
        "Desired garden-light action: on, off, or toggle.",
    },
  };

case "brev_prepare_session":
case "brev_inspect":
case "brev_inspect_library":
case "brev_download":
  return {};

case "brev_generate":
  return {
    prompt: {
      type: "string",
      description: "Music description sent to Brev.ai. Maximum 400 characters.",
      maxLength: 400,
    },
    instrumental: {
      type: "boolean",
      description: "Whether the Brev instrumental switch should be enabled.",
    },
    private: {
      type: "boolean",
      description: "Whether the Brev private switch should be enabled.",
    },
  };

case "brev_generate_and_download":
  return {
    prompt: {
      type: "string",
      description: "Music description sent to Brev.ai. Maximum 400 characters.",
      maxLength: 400,
    },
    instrumental: {
      type: "boolean",
      description: "Whether the Brev instrumental switch should be enabled.",
    },
    private: {
      type: "boolean",
      description: "Whether the Brev private switch should be enabled.",
    },
    waitTimeoutMs: {
      type: "integer",
      description: "Maximum time to wait for the two generated songs to appear. Defaults to 180000 ms.",
      minimum: 30000,
      maximum: 600000,
    },
  };

case "music_plan":
  return {
    request: {
      type: "string",
      description: "The user's natural-language music request.",
    },
    durationMinutes: {
      type: "integer",
      description: "Optional target playlist duration in minutes. Defaults to 60.",
    },
    trackMinutes: {
      type: "number",
      description: "Optional expected average track length in minutes. Defaults to 3.",
    },
  };

case "music_create_video":
  return {
    request: {
      type: "string",
      description: "Describe the music and mood for the playlist.",
    },
    mood: {
      type: "string",
      description: "Visual mood or theme, for example rain and lightning. Defaults to auto.",
    },
    durationMinutes: {
      type: "integer",
      description: "Target playlist duration in minutes. Defaults to 60 outside test mode.",
      minimum: 1,
      maximum: 240,
    },
    testMode: {
      type: "boolean",
      description: "When true, generate exactly two prompts/four songs for the first end-to-end test. Defaults to true.",
    },
    instrumental: {
      type: "boolean",
      description: "Whether generated music should be instrumental. Defaults to true.",
    },
    private: {
      type: "boolean",
      description: "Whether Brev generations should be private. Defaults to true.",
    },
    waitTimeoutMs: {
      type: "integer",
      description: "Maximum time to wait for each Brev pair, in milliseconds.",
      minimum: 30000,
      maximum: 600000,
    },
  };

case "eve_control":
  return {
    action: {
      type: "string",
      enum: ["on", "off"],
      description: "Desired Eve light action: on or off.",
    },
  };

case "laptop_list_directory":
  return {
    path: {
      type: "string",
      description: "Directory path on the laptop.",
    },
  };

case "laptop_read_file":
  return {
    path: {
      type: "string",
      description: "File path on the laptop.",
    },
  };

case "laptop_search_files":
  return {
    path: {
      type: "string",
      description: "Directory on the laptop to search.",
    },
    searchTerm: {
      type: "string",
      description: "Text to search for.",
    },
  };

case "shelly_garden_control":
case "eve_control":
  return ["action"];

case "laptop_edit_file":
  return {
    path: {
      type: "string",
      description: "File path on the laptop.",
    },
    oldText: {
      type: "string",
      description: "Exact text to replace. Must occur exactly once.",
    },
    newText: {
      type: "string",
      description: "Replacement text.",
    },

  };
default:
  return {};
}
}

function getRequired(name) {
switch (name) {
case "repo_map":
  return ["path"];

case "create_task_state":
  return ["task"];

case "get_task_state":
  return ["taskId"];

case "update_task_state":
  return ["taskId", "patch"];

case "git_status":
case "git_diff":
  return ["cwd"];

case "verify_deployable":
  return ["cwd"];
case "list_directory":
case "read_file":
case "laptop_list_directory":
case "laptop_read_file":
return ["path"];

case "laptop_search_files":
  return ["path", "searchTerm"];

case "write_file":
  return ["path", "content"];

case "edit_file":
  return ["path", "oldText", "newText"];

case "search_files":
  return ["path", "searchTerm"];

case "run_command":
  return ["command"];

case "music_create_video":
  return ["request"];

case "laptop_edit_file":
  return ["path", "oldText", "newText"];

default:
  return [];

}
}

async function executeTool(name, args, options = {}) {
if (!tools[name]) {
throw new Error(`Unknown tool: ${name}`);
}

console.log(`[TOOL] ${name}`, args);

return await tools[name].execute(args, options);
}

module.exports = {
getToolDefinitions,
executeTool,
};



