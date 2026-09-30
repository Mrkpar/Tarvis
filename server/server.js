const express = require("express");
const { execFileSync } = require("child_process");
const { controlGardenLights } = require("../agent/tools/shelly");
const { db } = require("./firebaseAdmin");
const {
  loadConversation,
  getConversation,
  askTarvis,
  askTarvisStream,
  askTarvisAgent,
} = require("../ai/tarvis");
const {
  listTasks,
  loadTask,
} = require("../agent/taskStore");
const { requestStop } = require("../agent/agent");

const {
  loadSettings,
  evaluateSettings,
  getSetting,
  setSetting,
} = require("../settings/settingsManager");

const {
  loadMemory,
  evaluateMemory,
  compareMemory,
  generateMemoryResponse,
  searchMemory,
  addMemory,
  updateMemory,
} = require("../memory/memoryManager");

const {
  requireAuth,
  requirePermission,
  requireOwner,
} = require("./authMiddleware");
const codingWorker = require("../agent/tools/codingWorker");
const app = express();
const PORT = 3000;
const PACKAGE_VERSION = require("../package.json").version;

function getBuildSha() {
  if (process.env.TARVIS_BUILD_SHA) {
    return process.env.TARVIS_BUILD_SHA.slice(0, 7);
  }

  try {
    return execFileSync(
      "git",
      ["rev-parse", "--short", "HEAD"],
      { cwd: require("path").resolve(__dirname, "..") }
    ).toString().trim();
  } catch {
    return "unknown";
  }
}

const BUILD_SHA = getBuildSha();

const ALLOWED_ORIGINS = new Set([
  "https://tarvis-d3194.web.app",
  "http://localhost:3000",
  "http://127.0.0.1:3000"
]);

app.use((req, res, next) => {
  const origin = req.headers.origin;

  if (ALLOWED_ORIGINS.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  }

  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Private-Network", "true");

  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }

  next();
});

app.use(express.json());
app.use(express.static("public"));

/* ===== AUTH / NEW USER PROFILE ===== */

app.post("/auth/profile", requireAuth, async (req, res) => {
  try {
    const userRef = db.collection("users").doc(req.user.uid);
    const existing = await userRef.get();

    if (!existing.exists) {
      await userRef.set({
        email: req.user.email || null,
        role: "member",
        "permission.chat": false,
        "permission.gate": false,
        "permission.lights": false,
        "permission.settings": false,
        "permission.users": false,
        createdAt: require("firebase-admin/firestore").FieldValue.serverTimestamp(),
        updatedAt: require("firebase-admin/firestore").FieldValue.serverTimestamp()
      });
    }

    res.json({ success: true, created: !existing.exists });
  } catch (error) {
    console.error("[AUTH PROFILE]", error);
    res.status(500).json({ error: "Could not create the Tarvis user profile." });
  }
});

app.get("/chat/history", requireAuth, requirePermission("chat"), async (req, res) => {
  try {
    res.json({
      messages: getConversation().map((message) => ({
        role: message.role,
        content: message.content,
        timestamp: message.timestamp || null
      }))
    });
  } catch (error) {
    console.error("[CHAT HISTORY]", error);
    res.status(500).json({ error: "Could not load Tarvis chat history." });
  }
});

app.get("/status/tarvis", requireAuth, requirePermission("chat"), async (req, res) => {
  try {
    if (!codingWorker.enabled()) {
      return res.json({
        online: false,
        shadow: false,
        ollama: false,
        reason: "Shadow coding worker is not configured."
      });
    }

    let shadowOnline = false;
    let ollamaOnline = false;

    try {
      await codingWorker.listWorkspaces();
      shadowOnline = true;
    } catch {}

    try {
      const ollamaHost = process.env.TARVIS_OLLAMA_HOST || "http://127.0.0.1:11434";
      const ollamaUrl = new URL("/api/tags", ollamaHost);
      const transport = ollamaUrl.protocol === "https:" ? require("https") : require("http");

      await new Promise((resolve, reject) => {
        const request = transport.get(
          ollamaUrl,
          { timeout: 3000 },
          (response) => {
            let body = "";
            response.on("data", (chunk) => {
              body += chunk;
            });
            response.on("end", () => {
              if (response.statusCode >= 200 && response.statusCode < 300) {
                try {
                  const parsed = JSON.parse(body);
                  ollamaOnline = Array.isArray(parsed.models);
                  resolve();
                } catch {
                  reject(new Error("Ollama returned invalid JSON."));
                }
              } else {
                reject(new Error("Ollama returned HTTP " + response.statusCode));
              }
            });
          }
        );

        request.on("error", reject);
        request.on("timeout", () => {
          request.destroy(new Error("Ollama status request timed out."));
        });
      });
    } catch {}

    res.json({
      online: shadowOnline && ollamaOnline,
      shadow: shadowOnline,
      ollama: ollamaOnline
    });
  } catch (error) {
    console.error("[TARVIS STATUS]", error);
    res.json({
      online: false,
      shadow: false,
      ollama: false,
      reason: "Status check failed."
    });
  }
});

app.post("/chat", requireAuth, requirePermission("chat"), async (req, res) => {
  try {
    const question = req.body.message;

    if (!question || !question.trim()) {
      return res.status(400).json({
        error: "Message cannot be empty.",
      });
    }

    const settingsDecision = await evaluateSettings(question);

    if (settingsDecision.startsWith("HUMOR|")) {
      const humor = Number(settingsDecision.split("|")[1]);

      if (humor >= 0 && humor <= 100) {
        setSetting("humor", humor);

        return res.json({
          response: `Understood. I'll set my humor level to ${humor}.`,
        });
      }
    }

    const memoryDecision = await evaluateMemory(question);

    if (memoryDecision.startsWith("YES|")) {
      const parts = memoryDecision.split("|");

      const type = parts[1];
      const memory = parts.slice(2).join("|").trim();

      const comparison = await compareMemory(memory);

      if (comparison === "DUPLICATE") {
        const response = await generateMemoryResponse(
          "DUPLICATE",
          memory,
          getSetting("humor") ?? 50,
        );

        return res.json({ response });
      }

      if (comparison.startsWith("UPDATE|")) {
        const index = Number(comparison.split("|")[1]);

        updateMemory(index, type, memory);

        const response = await generateMemoryResponse(
          "UPDATE",
          memory,
          getSetting("humor") ?? 50,
        );

        return res.json({ response });
      }

      if (comparison === "NEW") {
        addMemory(type, memory);

        const response = await generateMemoryResponse(
          "NEW",
          memory,
          getSetting("humor") ?? 50,
        );

        return res.json({ response });
      }
    }

    const response = await askTarvis(question);

    res.json({
      response,
    });
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Something went wrong while talking to Tarvis.",
    });
  }
});

app.post("/chat/stream", requireAuth, requirePermission("chat"), async (req, res) => {
  try {
    const question = req.body.message;

    if (!question || !question.trim()) {
      return res.status(400).json({
        error: "Message cannot be empty.",
      });
    }

    console.log("[CHAT STREAM] Received:", question);

    const pendingArchitectTask = listTasks().find(
      (item) =>
        item.status === "needs_help" &&
        item.architectHelp?.controller === "human_bridge"
    );

    if (pendingArchitectTask) {
      const response = await askTarvisAgent(pendingArchitectTask.task, {
        taskId: pendingArchitectTask.id,
        maxSteps: pendingArchitectTask.maxSteps || undefined,
        architectAnswer: question,
      });

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.write(`data: ${JSON.stringify(response)}\\n\\n`);
      res.write(`data: [DONE]\\n\\n`);
      res.end();
      return;
    }

    const pendingOwnerTask = listTasks().find((item) => item.status === "needs_owner");
    if (pendingOwnerTask) {
      const response = await askTarvisAgent(pendingOwnerTask.task, {
        taskId: pendingOwnerTask.id,
        maxSteps: pendingOwnerTask.maxSteps || undefined,
        ownerAnswer: question,
      });

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.write(`data: ${JSON.stringify(response)}\\n\\n`);
      res.write(`data: [DONE]\\n\\n`);
      res.end();
      return;
    }

    const normalizedQuestion = question
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");

    const actionPatterns = [
      /\b(turn|switch)\s+(it|them|this|that|the|my|your)?\s*(on|off)\b/i,
      /\b(turn|switch)\s+on\b/i,
      /\b(turn|switch)\s+off\b/i,
      /\b(play|pause|resume|stop|start|open|close|enable|disable)\b/i,
      /\b(set|change)\s+.+\s+(to|at)\b/i,
      /\b(schalte|schalten)\b.*\b(ein|aus)\b/i,
      /\b(mach|macht)\b.*\b(an|aus)\b/i,
      /\b(oeffne|offne|ÃƒÆ’Ã‚Â¯Ãƒâ€šÃ‚Â¿Ãƒâ€šÃ‚Â½ffne|schliesse|schlieÃƒÆ’Ã‚Â¯Ãƒâ€šÃ‚Â¿Ãƒâ€šÃ‚Â½e|starte|stoppe|spiele)\b/i,
      /\b(kapcsold|kapcsolja|kapcsolj)\b.*\b(be|ki|fel|le)\b/i,
      /\b(nyisd|nyissa|nyiss)\b.*\b(ki|meg)\b/i,
      /\b(zard|zÃƒÆ’Ã‚Â¯Ãƒâ€šÃ‚Â¿Ãƒâ€šÃ‚Â½rd|zarja|zÃƒÆ’Ã‚Â¯Ãƒâ€šÃ‚Â¿Ãƒâ€šÃ‚Â½rja)\b.*\b(be|le)\b/i,
      /\b(inditsd|indÃƒÆ’Ã‚Â¯Ãƒâ€šÃ‚Â¿Ãƒâ€šÃ‚Â½tsd|indits|indÃƒÆ’Ã‚Â¯Ãƒâ€šÃ‚Â¿Ãƒâ€šÃ‚Â½ts|allitsd|ÃƒÆ’Ã‚Â¯Ãƒâ€šÃ‚Â¿Ãƒâ€šÃ‚Â½llÃƒÆ’Ã‚Â¯Ãƒâ€šÃ‚Â¿Ãƒâ€šÃ‚Â½tsd)\b/i,
      /\b(accendi|spegni|apri|chiudi|avvia|ferma|riproduci)\b/i,
      /\b(enciende|apaga|abre|cierra|inicia|para|reproduce)\b/i,
      /\b(allume|eteins|ÃƒÆ’Ã‚Â¯Ãƒâ€šÃ‚Â¿Ãƒâ€šÃ‚Â½teins|ouvre|ferme|demarre|dÃƒÆ’Ã‚Â¯Ãƒâ€šÃ‚Â¿Ãƒâ€šÃ‚Â½marre|arrete|arrÃƒÆ’Ã‚Â¯Ãƒâ€šÃ‚Â¿Ãƒâ€šÃ‚Â½te|joue)\b/i,
    ];

    const selfDevelopmentPatterns = [
      /\b(build|develop|create|implement|add|design)\b.*\b(new )?(capability|tool|feature|integration)\b.*\b(for yourself|to yourself|for tarvis|to tarvis)\b/i,
      /\b(build|develop|create|implement|add|design)\b.*\b(yourself|your own capabilities|your own tools|your own features)\b/i,
      /\b(teach|train|improve)\s+yourself\b/i,
      /\b(self[- ]development|self[- ]improvement)\b/i,
      /\b(make|enable)\s+yourself\b.*\b(able|capable)\b/i,
      /\bautonomously\b.*\b(build|develop|create|implement|add|modify)\b/i,
      /\b(baue|entwickle|erstelle|implementiere|fÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â¼ge|hinzu)\b.*\b(fÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â¤higkeit|faehigkeit|tool|funktion|integration)\b.*\b(fÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â¼r dich selbst|fuer dich selbst|fÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â¼r tarvis|fuer tarvis)\b/i,
      /\b(bring dir selbst|lerne selbst|entwickle dich selbst|verbessere dich selbst)\b/i,
      /\b(ÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â©pÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â­tsd|epitsd|fejleszd|hozd lÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â©tre|hozd letre|implementÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â¡ld|implementald)\b.*\b(kÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â©pessÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â©g|kepesseg|eszkÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â¶z|eszkoz|funkciÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â³|funkcio|integrÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â¡ciÃƒÆ’†â€™Ãƒâ€šÃ‚Â³|integracio)\b.*\b(magadnak|magad szÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â¡mÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â¡ra|magad szamara|tarvisnak)\b/i,
      /\b(fejleszd magad|tanÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â­tsd magad|tanitsd magad)\b/i,
      /\b(costruisci|sviluppa|crea|implementa|aggiungi)\b.*\b(capacitÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â |capacita|strumento|funzione|integrazione)\b.*\b(per te stesso|per tarvis)\b/i,
      /\b(construye|desarrolla|crea|implementa|aÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â±ade|anade)\b.*\b(capacidad|herramienta|funciÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â³n|funcion|integraciÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â³n|integracion)\b.*\b(para ti mismo|para tarvis)\b/i,
      /\b(construis|dÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â©veloppe|developpe|crÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â©e|cree|implÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â©mente|implemente|ajoute)\b.*\b(capacitÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â©|capacite|outil|fonctionnalitÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â©|fonctionnalite|intÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â©gration|integration)\b.*\b(pour toi-mÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Âªme|pour toi meme|pour tarvis)\b/i,
    ];

    const requiresSelfDevelopment = selfDevelopmentPatterns.some((pattern) =>
      pattern.test(normalizedQuestion)
    );

    const codingPatterns = [
      /\b(fix|debug|implement|refactor|rewrite|modify|change|update|create|remove|delete)\b.*\b(code|project|app|application|file|function|bug|feature|component|quest|screen|button|api|endpoint)\b/i,
      /\b(fix|debug|implement|refactor|rewrite|modify|change|update|create|remove|delete)\b.*\b(in|inside|for|on)\s+(my-life-rpg|tarvis|erp|the app|the project|the repo)\b/i,
      /\b(fix|debug|implement|refactor|rewrite|modify|change|update|create|remove|delete|write|add)\b.*\b(code|project|repository|repo|source code|source|typescript|javascript|java|kotlin|python|react|node|npm|maven|gradle|file|function|component|app|application)\b/i,
      /\b(run|write|add)\b.*\b(test|tests|build|compile)\b/i,
      /(?:C:\\code\\|C:\/code\/|\.tsx?\b|\.java\b|\.kt\b|package\.json\b|pom\.xml\b)/i,
    ];

    const requiresCodingAgent = codingPatterns.some((pattern) =>
      pattern.test(question)
    );

    const requiresAgent =
      requiresSelfDevelopment ||
      requiresCodingAgent ||
      actionPatterns.some((pattern) =>
        pattern.test(normalizedQuestion)
      );

    console.log("[CHAT STREAM] Requires agent:", requiresAgent);

    if (requiresAgent) {
      const response = await askTarvisAgent(question);

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");

      res.write(`data: ${JSON.stringify(response)}\n\n`);
      res.write(`data: [DONE]\n\n`);
      res.end();

      return;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");

    await askTarvisStream(question, (text) => {
      res.write(`data: ${JSON.stringify(text)}\n\n`);
    });

    res.write(`data: [DONE]\n\n`);
    res.end();
  } catch (error) {
    console.error(error);

    res.write(
      `data: ${JSON.stringify({
        error: "Something went wrong while talking to Tarvis.",
      })}\n\n`,
    );

    res.end();
  }
});

/* ===== TICWATCH / REMOTE API ===== */

app.get(
  "/remote/lights/status",
  requireAuth,
  requirePermission("lights"),
  async (req, res) => {
    try {
      const { getGardenStatus } = require("../agent/tools/shelly");
      const result = await getGardenStatus();
      res.json(result);
    } catch (error) {
      console.error("[REMOTE LIGHTS STATUS]", error);
      res.status(500).json({ error: error.message });
    }
  }
);

app.post(
  "/remote/lights/on",
  requireAuth,
  requirePermission("lights"),
  async (req, res) => {
    try {
      const { controlGardenLights } = require("../agent/tools/shelly");
      const result = await controlGardenLights("on");
      res.json(result);
    } catch (error) {
      console.error("[REMOTE LIGHTS ON]", error);
      res.status(500).json({
        error: error.message,
      });
    }
  }
);

app.post(
  "/remote/lights/off",
  requireAuth,
  requirePermission("lights"),
  async (req, res) => {
    try {
      const { controlGardenLights } = require("../agent/tools/shelly");
      const result = await controlGardenLights("off");
      res.json(result);
    } catch (error) {
      console.error("[REMOTE LIGHTS OFF]", error);
      res.status(500).json({
        error: error.message,
      });
    }
  }
);

/* ===== GATE STATUS API ===== */

app.get(
  "/remote/gate/status",
  requireAuth,
  requirePermission("gate"),
  async (req, res) => {
    try {
      const snapshot = await db.collection("gateStatus").doc("current").get();

      if (!snapshot.exists) {
        return res.json({
          status: "unknown",
          available: false
        });
      }

      const data = snapshot.data() || {};
      const status =
        data.status === "open"
          ? "open"
          : data.status === "closed"
            ? "closed"
            : "unknown";

      res.json({
        status,
        available: status !== "unknown",
        updatedAt: snapshot.updateTime?.toDate?.()?.toISOString?.() || null
      });
    } catch (error) {
      console.error("[REMOTE GATE STATUS]", error);
      res.status(500).json({ error: error.message });
    }
  }
);

/* ===== REMOTE GATE API ===== */

async function createGateCommand(req, res, action) {
  try {
    const user = req.user;

    const docRef = await db.collection("commands").add({
      action,
      status: "pending",
      createdBy: user.uid,
      createdAt:
        require("firebase-admin/firestore")
          .FieldValue.serverTimestamp(),
    });

    res.json({
      success: true,
      action,
      commandId: docRef.id,
    });
  } catch (error) {
    console.error(
      `[REMOTE GATE ${action.toUpperCase()}]`,
      error
    );

    res.status(500).json({
      success: false,
      error: error.message,
    });
  }
}

app.post(
  "/remote/gate",
  requireAuth,
  requirePermission("gate"),
  async (req, res) => {
    await createGateCommand(req, res, "gate");
  }
);

app.post(
  "/remote/gate/partial",
  requireAuth,
  requirePermission("gate"),
  async (req, res) => {
    await createGateCommand(req, res, "partial");
  }
);

/* ===== SHADOW AWAKE CONTROL ===== */

app.post(
  "/remote/shadow/awake",
  requireAuth,
  requirePermission("settings"),
  async (req, res) => {
    try {
      if (!codingWorker.enabled()) {
        return res.status(503).json({
          active: false,
          supported: false,
          error: "Shadow coding worker is not configured.",
        });
      }

      const result = req.body?.active
        ? await codingWorker.keepAwakeAcquire("manual")
        : await codingWorker.keepAwakeRelease("manual");

      res.json(result);
    } catch (error) {
      console.error("[REMOTE SHADOW AWAKE]", error);
      res.status(502).json({
        active: false,
        error: error.message,
      });
    }
  }
);

app.get(
  "/remote/shadow/awake",
  requireAuth,
  requirePermission("settings"),
  async (req, res) => {
    try {
      if (!codingWorker.enabled()) {
        return res.json({
          active: false,
          supported: false,
          error: "Shadow coding worker is not configured.",
        });
      }

      res.json(await codingWorker.keepAwakeStatus());
    } catch (error) {
      console.error("[REMOTE SHADOW AWAKE STATUS]", error);
      res.status(502).json({
        active: false,
        error: error.message,
      });
    }
  }
);

/* ===== OWNER DEVELOPMENT CONTROLS ===== */

const DEVELOPMENT_ACTIONS = new Set(["pull", "restart", "all"]);
const DEVELOPMENT_WORKSPACE = "C:\\code\\Tarvis";

const DEVELOPMENT_RESTART_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$port = 3000",
  "$listenerPids = @()",
  "$netstat = netstat -ano | Select-String ':3000\\s+.*LISTENING\\s+(\\d+)$'",
  "foreach ($line in $netstat) {",
  "  $match = [regex]::Match($line.ToString(), ':3000\\s+.*LISTENING\\s+(\\d+)$')",
  "  if ($match.Success) { $listenerPids += [int]$match.Groups[1].Value }",
  "}",
  "$listenerPids = $listenerPids | Sort-Object -Unique | Where-Object { $_ -ne $PID }",
  "foreach ($listenerPid in $listenerPids) {",
  "  try {",
  "    taskkill.exe /PID $listenerPid /T /F 2>&1 | Out-Host",
  "  } catch {",
  "    # The process may have exited between netstat and taskkill. That is fine.",
  "  }",
  "}",
  "Start-Sleep -Milliseconds 700",
  "$stillListening = netstat -ano | Select-String ':3000\\s+.*LISTENING\\s+(\\d+)$'",
  "if ($stillListening) { throw 'Tarvis is still listening on port 3000 after the restart stop step.' }",
  "$startScript = 'C:\\code\\Tarvis\\start-tarvis.ps1'",
  "Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',$startScript) -WorkingDirectory 'C:\\code\\Tarvis' | Out-Null",
  "$deadline = (Get-Date).AddSeconds(15)",
  "do {",
  "  Start-Sleep -Milliseconds 500",
  "  $listening = netstat -ano | Select-String ':3000\\s+.*LISTENING\\s+(\\d+)$'",
  "  if ($listening) { exit 0 }",
  "} while ((Get-Date) -lt $deadline)",
  "throw 'Tarvis did not start listening on port 3000 within 15 seconds.'"
].join("; ");

const DEVELOPMENT_COMMANDS = {
  pull: "git pull --ff-only origin main",
  restart: DEVELOPMENT_RESTART_SCRIPT,
  all: `git pull --ff-only origin main; if ($LASTEXITCODE -eq 0) { ${DEVELOPMENT_RESTART_SCRIPT} } else { exit $LASTEXITCODE }`,
};

app.post(
  "/admin/development",
  requireAuth,
  requireOwner,
  async (req, res) => {
    const action = String(req.body?.action || "").trim().toLowerCase();

    if (!DEVELOPMENT_ACTIONS.has(action)) {
      return res.status(400).json({
        error: "Unsupported development action."
      });
    }

    if (!codingWorker.enabled()) {
      return res.status(503).json({
        error: "Shadow coding worker is not configured."
      });
    }

    try {
      const result = await codingWorker.runCommand(
        DEVELOPMENT_COMMANDS[action],
        DEVELOPMENT_WORKSPACE
      );

      const success = Number(result?.exitCode ?? 1) === 0;

      if (!success) {
        console.error("[ADMIN DEVELOPMENT FAILED]", action, {
          exitCode: result?.exitCode ?? 1,
          stdout: result?.stdout || "",
          stderr: result?.stderr || "",
        });
      }

      res.status(success ? 200 : 500).json({
        success,
        action,
        command: DEVELOPMENT_COMMANDS[action],
        message: success
          ? action === "pull"
            ? "Tarvis development copy pulled successfully on Shadow."
            : action === "restart"
              ? "Tarvis development instance restarted successfully on Shadow."
              : "Tarvis development copy pulled and restarted successfully on Shadow."
          : "Development action failed on Shadow.",
        stdout: result?.stdout || "",
        stderr: result?.stderr || "",
        exitCode: result?.exitCode ?? 1,
      });
    } catch (error) {
      console.error("[ADMIN DEVELOPMENT]", action, error);
      res.status(502).json({
        success: false,
        action,
        error: error.message,
      });
    }
  }
);

/* ===== OWNER DEPLOYMENT CONTROLS ===== */

const DEPLOY_ACTIONS = new Set(["pull", "hosting", "restart", "all"]);

app.post(
  "/admin/deploy",
  requireAuth,
  requireOwner,
  async (req, res) => {
    const action = String(req.body?.action || "").trim().toLowerCase();

    if (!DEPLOY_ACTIONS.has(action)) {
      return res.status(400).json({
        error: "Unsupported deployment action."
      });
    }

    try {
      const fs = require("fs");
      const os = require("os");
      const path = require("path");
      const statusFile = path.join(os.homedir(), ".tarvis", "deploy-status.json");

      if (fs.existsSync(statusFile)) {
        try {
          const status = JSON.parse(fs.readFileSync(statusFile, "utf8"));
          if (status.state === "running") {
            return res.status(409).json({
              error: "Another deployment is already running."
            });
          }
        } catch {
          // Ignore a partially written status file and let systemd report the real state.
        }
      }

      const { execFile } = require("child_process");
      const unit = "tarvis-deploy-" + action + ".service";

      execFile(
        "sudo",
        ["-n", "/usr/bin/systemctl", "start", unit],
        {
          cwd: require("path").resolve(__dirname, ".."),
          timeout: 30 * 1000,
          maxBuffer: 1024 * 1024,
        },
        (error, stdout, stderr) => {
          if (error) {
            console.error("[ADMIN DEPLOY START FAILED]", action, stderr || error.message);
            return;
          }

          console.log("[ADMIN DEPLOY STARTED]", action, stdout || stderr || unit);
        }
      );

      res.status(202).json({
        success: true,
        action,
        message: action === "all"
          ? "Deployment started: Git pull, dependency sync, Firebase Hosting deploy, then Tarvis restart."
          : action === "pull"
            ? "Git pull started."
            : action === "hosting"
              ? "Firebase Hosting deployment started."
              : "Tarvis restart requested."
      });
    } catch (error) {
      console.error("[ADMIN DEPLOY]", error);
      res.status(500).json({ error: error.message });
    }
  }
);

app.get(
  "/admin/deploy/status",
  requireAuth,
  requireOwner,
  async (req, res) => {
    try {
      const fs = require("fs");
      const path = require("path");
      const statusFile = path.join(require("os").homedir(), ".tarvis", "deploy-status.json");

      if (!fs.existsSync(statusFile)) {
        return res.json({ state: "idle" });
      }

      const data = JSON.parse(fs.readFileSync(statusFile, "utf8"));
      res.json(data);
    } catch (error) {
      console.error("[ADMIN DEPLOY STATUS]", error);
      res.status(500).json({ error: error.message });
    }
  }
);

app.get("/version", requireAuth, requirePermission("chat"), async (req, res) => {
  res.json({
    version: PACKAGE_VERSION,
    build: BUILD_SHA,
  });
});

app.get("/agent/tasks", requireAuth, requirePermission("chat"), async (req, res) => {
  try {
    res.json({ tasks: listTasks() });
  } catch (error) {
    console.error("[AGENT TASKS]", error);
    res.status(500).json({ error: error.message });
  }
});

app.get("/agent/tasks/:taskId", requireAuth, requirePermission("chat"), async (req, res) => {
  try {
    res.json({ task: loadTask(req.params.taskId) });
  } catch (error) {
    console.error("[AGENT TASK]", error);
    res.status(404).json({ error: error.message });
  }
});

app.get("/agent/tasks/:taskId/events", requireAuth, requirePermission("chat"), async (req, res) => {
  try {
    const task = loadTask(req.params.taskId);
    const since = Math.max(0, Number.parseInt(req.query.since || "0", 10) || 0);
    const events = Array.isArray(task.events) ? task.events.slice(since) : [];

    res.json({
      taskId: task.id,
      status: task.status,
      phase: task.phase,
      run: task.run,
      step: task.step,
      events,
      nextIndex: since + events.length,
    });
  } catch (error) {
    console.error("[AGENT TASK EVENTS]", error);
    res.status(404).json({ error: error.message });
  }
});

app.post("/agent/tasks/active/stop", requireAuth, requirePermission("chat"), async (req, res) => {
  try {
    const task = listTasks().find((item) => item.status === "running");
    if (!task) {
      return res.json({ success: true, stopped: false, message: "No active Cody task." });
    }

    const stopped = requestStop(task.id);

    res.json({
      success: true,
      stopped,
      taskId: task.id,
      message: stopped ? "Cody stop requested." : "Cody task is no longer running."
    });
  } catch (error) {
    console.error("[AGENT STOP]", error);
    res.status(500).json({ error: error.message });
  }
});

app.post("/agent/tasks/:taskId/resume", requireAuth, requirePermission("chat"), async (req, res) => {
  try {
    const task = loadTask(req.params.taskId);
    const response = await askTarvisAgent(task.task, {
      taskId: task.id,
      maxSteps: task.maxSteps || undefined,
    });

    res.json({
      taskId: task.id,
      response,
    });
  } catch (error) {
    console.error("[AGENT TASK RESUME]", error);
    res.status(500).json({ error: error.message });
  }
});

app.post("/agent", requireAuth, requirePermission("chat"), async (req, res) => {
  try {
    const task = req.body.message;

    if (!task || !task.trim()) {
      return res.status(400).json({
        error: "Task cannot be empty.",
      });
    }

    console.log(`\n========================================`);
    console.log(`[TARVIS AGENT] ${task}`);
    console.log(`========================================`);

    const response = await askTarvisAgent(task);

    res.json({
      response,
    });
  } catch (error) {
    console.error("[AGENT ERROR]", error);

    res.status(500).json({
      error: error.message,
    });
  }
});

function startServer() {
  loadMemory();
  loadConversation();
  loadSettings();

  app.listen(PORT, () => {
    console.log(`Tarvis is running at http://localhost:${PORT}`);
  });
}

module.exports = {
  startServer,
};
",
  "if ($stillListening) { throw 'Tarvis is still listening on port 3000 after the restart stop step.' }",
  "$startScript = 'C:\\code\\Tarvis\\start-tarvis.ps1'",
  "Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',$startScript) -WorkingDirectory 'C:\\code\\Tarvis' | Out-Null",
  "$deadline = (Get-Date).AddSeconds(15)",
  "do {",
  "  Start-Sleep -Milliseconds 500",
  "  $listening = netstat -ano | Select-String ':3000\\s+.*LISTENING\\s+\\d+$'",
  "  if ($listening) { exit 0 }",
  "} while ((Get-Date) -lt $deadline)",
  "throw 'Tarvis did not start listening on port 3000 within 15 seconds.'"
].join("; ");

const DEVELOPMENT_COMMANDS = {
  pull: "git pull --ff-only origin main",
  restart: DEVELOPMENT_RESTART_SCRIPT,
  all: `git pull --ff-only origin main; if ($LASTEXITCODE -eq 0) { ${DEVELOPMENT_RESTART_SCRIPT} } else { exit $LASTEXITCODE }`,
};

app.post(
  "/admin/development",
  requireAuth,
  requireOwner,
  async (req, res) => {
    const action = String(req.body?.action || "").trim().toLowerCase();

    if (!DEVELOPMENT_ACTIONS.has(action)) {
      return res.status(400).json({
        error: "Unsupported development action."
      });
    }

    if (!codingWorker.enabled()) {
      return res.status(503).json({
        error: "Shadow coding worker is not configured."
      });
    }

    try {
      const result = await codingWorker.runCommand(
        DEVELOPMENT_COMMANDS[action],
        DEVELOPMENT_WORKSPACE
      );

      const success = Number(result?.exitCode ?? 1) === 0;

      if (!success) {
        console.error("[ADMIN DEVELOPMENT FAILED]", action, {
          exitCode: result?.exitCode ?? 1,
          stdout: result?.stdout || "",
          stderr: result?.stderr || "",
        });
      }

      res.status(success ? 200 : 500).json({
        success,
        action,
        command: DEVELOPMENT_COMMANDS[action],
        message: success
          ? action === "pull"
            ? "Tarvis development copy pulled successfully on Shadow."
            : action === "restart"
              ? "Tarvis development instance restarted successfully on Shadow."
              : "Tarvis development copy pulled and restarted successfully on Shadow."
          : "Development action failed on Shadow.",
        stdout: result?.stdout || "",
        stderr: result?.stderr || "",
        exitCode: result?.exitCode ?? 1,
      });
    } catch (error) {
      console.error("[ADMIN DEVELOPMENT]", action, error);
      res.status(502).json({
        success: false,
        action,
        error: error.message,
      });
    }
  }
);

/* ===== OWNER DEPLOYMENT CONTROLS ===== */

const DEPLOY_ACTIONS = new Set(["pull", "hosting", "restart", "all"]);

app.post(
  "/admin/deploy",
  requireAuth,
  requireOwner,
  async (req, res) => {
    const action = String(req.body?.action || "").trim().toLowerCase();

    if (!DEPLOY_ACTIONS.has(action)) {
      return res.status(400).json({
        error: "Unsupported deployment action."
      });
    }

    try {
      const fs = require("fs");
      const os = require("os");
      const path = require("path");
      const statusFile = path.join(os.homedir(), ".tarvis", "deploy-status.json");

      if (fs.existsSync(statusFile)) {
        try {
          const status = JSON.parse(fs.readFileSync(statusFile, "utf8"));
          if (status.state === "running") {
            return res.status(409).json({
              error: "Another deployment is already running."
            });
          }
        } catch {
          // Ignore a partially written status file and let systemd report the real state.
        }
      }

      const { execFile } = require("child_process");
      const unit = "tarvis-deploy-" + action + ".service";

      execFile(
        "sudo",
        ["-n", "/usr/bin/systemctl", "start", unit],
        {
          cwd: require("path").resolve(__dirname, ".."),
          timeout: 30 * 1000,
          maxBuffer: 1024 * 1024,
        },
        (error, stdout, stderr) => {
          if (error) {
            console.error("[ADMIN DEPLOY START FAILED]", action, stderr || error.message);
            return;
          }

          console.log("[ADMIN DEPLOY STARTED]", action, stdout || stderr || unit);
        }
      );

      res.status(202).json({
        success: true,
        action,
        message: action === "all"
          ? "Deployment started: Git pull, dependency sync, Firebase Hosting deploy, then Tarvis restart."
          : action === "pull"
            ? "Git pull started."
            : action === "hosting"
              ? "Firebase Hosting deployment started."
              : "Tarvis restart requested."
      });
    } catch (error) {
      console.error("[ADMIN DEPLOY]", error);
      res.status(500).json({ error: error.message });
    }
  }
);

app.get(
  "/admin/deploy/status",
  requireAuth,
  requireOwner,
  async (req, res) => {
    try {
      const fs = require("fs");
      const path = require("path");
      const statusFile = path.join(require("os").homedir(), ".tarvis", "deploy-status.json");

      if (!fs.existsSync(statusFile)) {
        return res.json({ state: "idle" });
      }

      const data = JSON.parse(fs.readFileSync(statusFile, "utf8"));
      res.json(data);
    } catch (error) {
      console.error("[ADMIN DEPLOY STATUS]", error);
      res.status(500).json({ error: error.message });
    }
  }
);

app.get("/version", requireAuth, requirePermission("chat"), async (req, res) => {
  res.json({
    version: PACKAGE_VERSION,
    build: BUILD_SHA,
  });
});

app.get("/agent/tasks", requireAuth, requirePermission("chat"), async (req, res) => {
  try {
    res.json({ tasks: listTasks() });
  } catch (error) {
    console.error("[AGENT TASKS]", error);
    res.status(500).json({ error: error.message });
  }
});

app.get("/agent/tasks/:taskId", requireAuth, requirePermission("chat"), async (req, res) => {
  try {
    res.json({ task: loadTask(req.params.taskId) });
  } catch (error) {
    console.error("[AGENT TASK]", error);
    res.status(404).json({ error: error.message });
  }
});

app.get("/agent/tasks/:taskId/events", requireAuth, requirePermission("chat"), async (req, res) => {
  try {
    const task = loadTask(req.params.taskId);
    const since = Math.max(0, Number.parseInt(req.query.since || "0", 10) || 0);
    const events = Array.isArray(task.events) ? task.events.slice(since) : [];

    res.json({
      taskId: task.id,
      status: task.status,
      phase: task.phase,
      run: task.run,
      step: task.step,
      events,
      nextIndex: since + events.length,
    });
  } catch (error) {
    console.error("[AGENT TASK EVENTS]", error);
    res.status(404).json({ error: error.message });
  }
});

app.post("/agent/tasks/active/stop", requireAuth, requirePermission("chat"), async (req, res) => {
  try {
    const task = listTasks().find((item) => item.status === "running");
    if (!task) {
      return res.json({ success: true, stopped: false, message: "No active Cody task." });
    }

    const stopped = requestStop(task.id);

    res.json({
      success: true,
      stopped,
      taskId: task.id,
      message: stopped ? "Cody stop requested." : "Cody task is no longer running."
    });
  } catch (error) {
    console.error("[AGENT STOP]", error);
    res.status(500).json({ error: error.message });
  }
});

app.post("/agent/tasks/:taskId/resume", requireAuth, requirePermission("chat"), async (req, res) => {
  try {
    const task = loadTask(req.params.taskId);
    const response = await askTarvisAgent(task.task, {
      taskId: task.id,
      maxSteps: task.maxSteps || undefined,
    });

    res.json({
      taskId: task.id,
      response,
    });
  } catch (error) {
    console.error("[AGENT TASK RESUME]", error);
    res.status(500).json({ error: error.message });
  }
});

app.post("/agent", requireAuth, requirePermission("chat"), async (req, res) => {
  try {
    const task = req.body.message;

    if (!task || !task.trim()) {
      return res.status(400).json({
        error: "Task cannot be empty.",
      });
    }

    console.log(`\n========================================`);
    console.log(`[TARVIS AGENT] ${task}`);
    console.log(`========================================`);

    const response = await askTarvisAgent(task);

    res.json({
      response,
    });
  } catch (error) {
    console.error("[AGENT ERROR]", error);

    res.status(500).json({
      error: error.message,
    });
  }
});

function startServer() {
  loadMemory();
  loadConversation();
  loadSettings();

  app.listen(PORT, () => {
    console.log(`Tarvis is running at http://localhost:${PORT}`);
  });
}

module.exports = {
  startServer,
};
