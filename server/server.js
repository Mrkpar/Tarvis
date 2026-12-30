const express = require("express");
const { execFileSync } = require("child_process");
const { controlGardenLights } = require("../agent/tools/shelly");
const { getEveStatus, controlEveLights } = require("../agent/tools/eve");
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

let gateAutoCloseTimer = null;
let gateAutoCloseAt = null;
let gateSafetyCloseTimer = null;
const GATE_SAFETY_CLOSE_MS = 15 * 60 * 1000;

function getBudapestDateParts(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Budapest",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(date)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value])
  );

  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
  };
}

function getBudapestSunsetUtc(date = new Date()) {
  const { year, month, day } = getBudapestDateParts(date);
  const currentDate = Date.UTC(year, month - 1, day);
  const startOfYear = Date.UTC(year, 0, 1);
  const dayOfYear = Math.floor((currentDate - startOfYear) / 86400000) + 1;
  const leap = new Date(Date.UTC(year, 1, 29)).getUTCDate() === 29;
  const daysInYear = leap ? 366 : 365;
  const gamma = (2 * Math.PI / daysInYear) * (dayOfYear - 1);

  const eqtime =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));

  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);

  const latitude = 47.4979 * Math.PI / 180;
  const longitude = 19.0402;
  const zenith = 90.833 * Math.PI / 180;
  const cosHourAngle =
    (Math.cos(zenith) / (Math.cos(latitude) * Math.cos(decl))) -
    Math.tan(latitude) * Math.tan(decl);

  if (cosHourAngle <= -1) {
    return new Date(Date.UTC(year, month - 1, day, 23, 59, 59));
  }

  if (cosHourAngle >= 1) {
    return new Date(Date.UTC(year, month - 1, day, 0, 0, 0));
  }

  const hourAngle = Math.acos(cosHourAngle);
  const sunsetMinutes =
    720 - 4 * (longitude - (hourAngle * 180 / Math.PI)) - eqtime;

  return new Date(Date.UTC(year, month - 1, day) + sunsetMinutes * 60000);
}

function isDarkInBudapest(date = new Date()) {
  const sunset = getBudapestSunsetUtc(date);
  return {
    dark: date >= sunset,
    sunsetAt: sunset.toISOString(),
  };
}

async function maybeTurnOnEveIfDark() {
  const sunlight = isDarkInBudapest();

  if (!sunlight.dark) {
    return {
      checked: true,
      dark: false,
      sunsetAt: sunlight.sunsetAt,
      turnedOn: false,
    };
  }

  try {
    await controlEveLights("on");
    return {
      checked: true,
      dark: true,
      sunsetAt: sunlight.sunsetAt,
      turnedOn: true,
    };
  } catch (error) {
    console.warn("[EVE AUTO GATE LIGHTS]", error.message);
    return {
      checked: true,
      dark: true,
      sunsetAt: sunlight.sunsetAt,
      turnedOn: false,
      error: error.message,
    };
  }
}

let gateStatusUnsubscribe = null;
let gateStatusListenerInitialized = false;
let lastObservedGateStatus = null;

function startGateStatusAutomation() {
  if (gateStatusUnsubscribe) {
    return;
  }

  const gateStatusRef = db.collection("gateStatus").doc("current");

  gateStatusUnsubscribe = gateStatusRef.onSnapshot(
    (snapshot) => {
      const status = snapshot.exists ? snapshot.data()?.status : null;

      if (!["open", "closed"].includes(status)) {
        return;
      }

      if (!gateStatusListenerInitialized) {
        lastObservedGateStatus = status;
        gateStatusListenerInitialized = true;

        console.log(
          "[GATE STATUS AUTOMATION] Initial physical state:",
          status.toUpperCase()
        );

        if (status === "open") {
          let openedAt = getSetting("gateSafetyOpenSince");
          if (!openedAt || !Number.isFinite(Date.parse(openedAt))) {
            openedAt = new Date().toISOString();
            setSetting("gateSafetyOpenSince", openedAt);
          }
          if (getSetting("gateSafetyCloseEnabled") === true) {
            scheduleGateSafetyClose(openedAt);
          }
        } else {
          clearGateSafetyClose();
          setSetting("gateSafetyOpenSince", null);
        }
        return;
      }

      if (status === lastObservedGateStatus) {
        return;
      }

      const previousStatus = lastObservedGateStatus;
      lastObservedGateStatus = status;

      console.log(
        "[GATE STATUS AUTOMATION] Physical state changed:",
        previousStatus,
        "->",
        status
      );

      if (status === "closed") {
        clearGateSafetyClose();
        setSetting("gateSafetyOpenSince", null);
      } else if (previousStatus === "closed" && status === "open") {
        const openedAt = new Date().toISOString();
        setSetting("gateSafetyOpenSince", openedAt);
        if (getSetting("gateSafetyCloseEnabled") === true) {
          scheduleGateSafetyClose(openedAt);
        }

        maybeTurnOnEveIfDark()
          .then((result) => {
            console.log("[EVE AUTO GATE LIGHTS]", result);
          })
          .catch((error) => {
            console.error("[EVE AUTO GATE LIGHTS] Unexpected failure:", error);
          });
      }
    },
    (error) => {
      console.error("[GATE STATUS AUTOMATION] Firestore listener failed:", error);
    }
  );
}

function clearScheduledGateAutoClose() {
  if (gateAutoCloseTimer) {
    clearTimeout(gateAutoCloseTimer);
    gateAutoCloseTimer = null;
  }
  gateAutoCloseAt = null;
}

function clearGateSafetyClose() {
  if (gateSafetyCloseTimer) {
    clearTimeout(gateSafetyCloseTimer);
    gateSafetyCloseTimer = null;
  }
}

async function queueGateCloseIfOpen(source, createdBy = "system") {
  const snapshot = await db.collection("gateStatus").doc("current").get();
  const status = snapshot.exists ? snapshot.data()?.status : null;

  if (status !== "open") {
    console.log(`[${source}] No toggle sent; physical gate state is ${status || "unknown"}.`);
    return { queued: false, status: status || "unknown" };
  }

  await db.collection("commands").add({
    action: "gate",
    intent: "close",
    status: "pending",
    createdBy,
    source,
    createdAt:
      require("firebase-admin/firestore").FieldValue.serverTimestamp(),
  });

  console.log(`[${source}] Gate confirmed OPEN; close toggle queued.`);
  return { queued: true, status };
}

function scheduleGateAutoClose(delaySeconds, createdBy) {
  clearScheduledGateAutoClose();

  const delayMs = Math.max(1, Number(delaySeconds || 60)) * 1000;
  gateAutoCloseAt = new Date(Date.now() + delayMs).toISOString();

  gateAutoCloseTimer = setTimeout(async () => {
    gateAutoCloseTimer = null;
    gateAutoCloseAt = null;
    try {
      await queueGateCloseIfOpen("gate_auto_close_timer", createdBy || "system");
    } catch (error) {
      console.error("[GATE AUTO CLOSE] Failed:", error);
    }
  }, delayMs);

  return {
    scheduled: true,
    delaySeconds: Math.round(delayMs / 1000),
    autoCloseAt: gateAutoCloseAt,
  };
}

function scheduleGateSafetyClose(openedAt = new Date().toISOString()) {
  clearGateSafetyClose();
  if (getSetting("gateSafetyCloseEnabled") !== true) return;

  const openedAtMs = Date.parse(openedAt);
  const remainingMs = Math.max(0, GATE_SAFETY_CLOSE_MS - (Date.now() - openedAtMs));

  gateSafetyCloseTimer = setTimeout(async () => {
    gateSafetyCloseTimer = null;
    if (getSetting("gateSafetyCloseEnabled") !== true) return;

    try {
      const result = await queueGateCloseIfOpen("gate_safety_close_15m");
      if (result.queued) {
        setSetting("gateSafetyOpenSince", null);
      }
    } catch (error) {
      console.error("[GATE SAFETY CLOSE] Failed:", error);
    }
  }, remainingMs);

  console.log("[GATE SAFETY CLOSE] Check scheduled in", Math.ceil(remainingMs / 1000), "seconds.");
}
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

      const openedAt = getSetting("gateSafetyOpenSince");
      const openedAtMs = openedAt ? Date.parse(openedAt) : NaN;
      const safetyCloseAt =
        status === "open" &&
        getSetting("gateSafetyCloseEnabled") === true &&
        Number.isFinite(openedAtMs)
          ? new Date(openedAtMs + GATE_SAFETY_CLOSE_MS).toISOString()
          : null;

      res.json({
        status,
        available: status !== "unknown",
        updatedAt: snapshot.updateTime?.toDate?.()?.toISOString?.() || null,
        autoCloseAt: status === "open" ? gateAutoCloseAt : null,
        safetyCloseAt
      });
    } catch (error) {
      console.error("[REMOTE GATE STATUS]", error);
      res.status(500).json({ error: error.message });
    }
  }
);

/* ===== REMOTE GATE API ===== */

async function createGateCommand(req, res, action, intent = null) {
  try {
    const user = req.user;

    clearScheduledGateAutoClose();

    const docRef = await db.collection("commands").add({
      action,
      intent,
      status: "pending",
      createdBy: user.uid,
      createdAt:
        require("firebase-admin/firestore")
          .FieldValue.serverTimestamp(),
    });

    res.json({
      success: true,
      action,
      intent,
      commandId: docRef.id,
      eveAuto: null,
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
    await createGateCommand(req, res, "gate", "open");
  }
);

app.get(
  "/remote/gate/safety-close",
  requireAuth,
  requirePermission("gate"),
  (req, res) => {
    res.json({ enabled: getSetting("gateSafetyCloseEnabled") === true, delayMinutes: 15 });
  }
);

app.post(
  "/remote/gate/safety-close",
  requireAuth,
  requirePermission("gate"),
  async (req, res) => {
    try {
      if (typeof req.body?.enabled !== "boolean") {
        return res.status(400).json({ success: false, error: "enabled must be true or false." });
      }

      const enabled = req.body.enabled;
      setSetting("gateSafetyCloseEnabled", enabled);

      if (!enabled) {
        clearGateSafetyClose();
      } else {
        const snapshot = await db.collection("gateStatus").doc("current").get();
        const status = snapshot.exists ? snapshot.data()?.status : null;
        if (status === "open") {
          let openedAt = getSetting("gateSafetyOpenSince");
          if (!openedAt || !Number.isFinite(Date.parse(openedAt))) {
            openedAt = new Date().toISOString();
            setSetting("gateSafetyOpenSince", openedAt);
          }
          scheduleGateSafetyClose(openedAt);
        }
      }

      res.json({ success: true, enabled, delayMinutes: 15 });
    } catch (error) {
      console.error("[GATE SAFETY CLOSE SETTING]", error);
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

app.post(
  "/remote/gate/auto-close",
  requireAuth,
  requirePermission("gate"),
  async (req, res) => {
    try {
      const delaySeconds = Number(req.body?.delaySeconds);

      if (!Number.isFinite(delaySeconds) || delaySeconds < 1 || delaySeconds > 999) {
        return res.status(400).json({
          success: false,
          error: "Auto-close delay must be between 1 and 999 seconds.",
        });
      }

      res.json({
        success: true,
        ...scheduleGateAutoClose(delaySeconds, req.user.uid),
      });
    } catch (error) {
      console.error("[REMOTE GATE AUTO CLOSE]", error);
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  }
);

app.post(
  "/remote/gate/auto-close/cancel",
  requireAuth,
  requirePermission("gate"),
  (req, res) => {
    try {
      const hadScheduledClose = Boolean(gateAutoCloseTimer || gateAutoCloseAt);
      clearScheduledGateAutoClose();
      console.log("[REMOTE GATE AUTO CLOSE] Cancelled by", req.user.uid);
      res.json({ success: true, cancelled: hadScheduledClose, autoCloseAt: null });
    } catch (error) {
      console.error("[REMOTE GATE AUTO CLOSE CANCEL]", error);
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

app.post(
  "/remote/gate/partial",
  requireAuth,
  requirePermission("gate"),
  async (req, res) => {
    await createGateCommand(req, res, "partial", "partial");
  }
);

app.post(
  "/remote/eve/status",
  requireAuth,
  requirePermission("lights"),
  async (req, res) => {
    try {
      res.json(await getEveStatus());
    } catch (error) {
      console.error("[REMOTE EVE STATUS]", error);
      res.status(500).json({ error: error.message });
    }
  }
);

app.post(
  "/remote/eve/on",
  requireAuth,
  requirePermission("lights"),
  async (req, res) => {
    try {
      res.json(await controlEveLights("on"));
    } catch (error) {
      console.error("[REMOTE EVE ON]", error);
      res.status(500).json({ error: error.message });
    }
  }
);

app.post(
  "/remote/eve/off",
  requireAuth,
  requirePermission("lights"),
  async (req, res) => {
    try {
      res.json(await controlEveLights("off"));
    } catch (error) {
      console.error("[REMOTE EVE OFF]", error);
      res.status(500).json({ error: error.message });
    }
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

const DEVELOPMENT_RESTART_PS1 = [
  "$ErrorActionPreference = 'Stop'",
  "$workspace = 'C:\\code\\Tarvis'",
  "$stdoutLog = Join-Path $workspace 'shadow-start.stdout.log'",
  "$stderrLog = Join-Path $workspace 'shadow-start.stderr.log'",
  "$connections = @(Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue)",
  "$ownerIds = @($connections | ForEach-Object { [int]$_.OwningProcess } | Sort-Object -Unique)",
  "foreach ($processId in $ownerIds) {",
  "  if ($processId -gt 0 -and $processId -ne $PID) { taskkill.exe /PID $processId /T /F | Out-Host }",
  "}",
  "Start-Sleep -Milliseconds 1000",
  "$stillListening = @(Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue)",
  "$remainingIds = @($stillListening | ForEach-Object { [int]$_.OwningProcess } | Sort-Object -Unique)",
  "foreach ($processId in $remainingIds) {",
  "  if ($processId -gt 0 -and $processId -ne $PID) { taskkill.exe /PID $processId /T /F | Out-Host }",
  "}",
  "Start-Sleep -Milliseconds 500",
  "$stillListening = @(Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue)",
  "if ($stillListening.Count -gt 0) {",
  "  $remaining = ($stillListening | ForEach-Object { $_.OwningProcess } | Sort-Object -Unique) -join ', '",
  "  throw ('Tarvis is still listening on port 3000 after the restart stop step. Process IDs: ' + $remaining)",
  "}",
  "Remove-Item $stdoutLog,$stderrLog -Force -ErrorAction SilentlyContinue",
  "$env:SHELLY_GARDEN_IP = '192.168.100.21'",
  "Start-Process -FilePath 'C:\\Program Files\\nodejs\\node.exe' -ArgumentList @('index.js') -WorkingDirectory $workspace -WindowStyle Hidden -RedirectStandardOutput $stdoutLog -RedirectStandardError $stderrLog | Out-Null",
  "$deadline = (Get-Date).AddSeconds(15)",
  "while ((Get-Date) -lt $deadline) {",
  "  Start-Sleep -Milliseconds 500",
  "  try {",
  "    $client = [System.Net.Sockets.TcpClient]::new()",
  "    $client.Connect('127.0.0.1', 3000)",
  "    $client.Dispose()",
  "    exit 0",
  "  } catch {",
  "    if ($client) { $client.Dispose() }",
  "  }",
  "}",
  "$stdout = if (Test-Path $stdoutLog) { (Get-Content $stdoutLog -Tail 30 -ErrorAction SilentlyContinue) -join [Environment]::NewLine } else { '' }",
  "$stderr = if (Test-Path $stderrLog) { (Get-Content $stderrLog -Tail 30 -ErrorAction SilentlyContinue) -join [Environment]::NewLine } else { '' }",
  "throw ('Tarvis did not start listening on port 3000 within 15 seconds. STDOUT: ' + $stdout + ' STDERR: ' + $stderr)"
].join("; ");
const DEVELOPMENT_RESTART_COMMAND =
  "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " +
  Buffer.from(DEVELOPMENT_RESTART_PS1, "utf16le").toString("base64");

const DEVELOPMENT_ALL_PS1 =
  "Set-Location 'C:\\code\\Tarvis'; git pull --ff-only origin main; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; " +
  DEVELOPMENT_RESTART_PS1;

const DEVELOPMENT_ALL_COMMAND =
  "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " +
  Buffer.from(DEVELOPMENT_ALL_PS1, "utf16le").toString("base64");

const DEVELOPMENT_COMMANDS = {
  pull: "git pull --ff-only origin main",
  restart: DEVELOPMENT_RESTART_COMMAND,
  all: DEVELOPMENT_ALL_COMMAND,
};

app.post(
  "/admin/development",
  requireAuth,
  requireOwner,
  async (req, res) => {
    const action = String(req.body?.action || "").trim().toLowerCase();

    if (!DEVELOPMENT_ACTIONS.has(action)) {
      return res.status(400).json({ error: "Unsupported development action." });
    }

    if (!codingWorker.enabled()) {
      return res.status(503).json({ error: "Shadow coding worker is not configured." });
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

      if (success) {
        try {
          const shadowBuild = String(
            (await codingWorker.runCommand("git rev-parse --short HEAD", DEVELOPMENT_WORKSPACE))?.stdout || ""
          ).trim().split(/\r?\n/)[0];
          if (shadowBuild) {
            writeDeploymentMetadata("cody", shadowBuild);
          }
        } catch (metadataError) {
          console.warn("[VERSION] Could not record Cody deployment:", metadataError.message);
        }
      }

      return res.status(success ? 200 : 500).json({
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
      return res.status(502).json({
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

/* ===== PHYSIOKERT CLOUD DEPLOYMENT ===== */

// This workflow runs on GitHub-hosted runners. It does not depend on Shadow
// or Berry being connected to the Physiokert source checkout.
const PHYSIOKERT_REPOSITORY = process.env.TARVIS_PHYSIOKERT_REPOSITORY || "Mrkpar/physiokert";
const PHYSIOKERT_WORKFLOW = process.env.TARVIS_PHYSIOKERT_WORKFLOW || "deploy.yml";
let physiokertDeploymentRequestedAt = null;

function getPhysiokertGitHubHeaders() {
  const token = process.env.TARVIS_PHYSIOKERT_GITHUB_TOKEN;
  if (!token) {
    const error = new Error("Physiokert remote deployment is not configured on Berry. Set TARVIS_PHYSIOKERT_GITHUB_TOKEN.");
    error.statusCode = 503;
    throw error;
  }

  return {
    "Accept": "application/vnd.github+json",
    "Authorization": `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
  };
}

async function getPhysiokertWorkflowRuns() {
  const headers = getPhysiokertGitHubHeaders();
  const url = `https://api.github.com/repos/${PHYSIOKERT_REPOSITORY}/actions/workflows/${PHYSIOKERT_WORKFLOW}/runs?branch=main&per_page=5`;
  const response = await fetch(url, { headers, cache: "no-store" });
  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(data.message || `GitHub returned HTTP ${response.status} while checking Physiokert deployment status.`);
    error.statusCode = response.status === 401 || response.status === 403 ? 503 : 502;
    throw error;
  }

  return Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
}

app.post(
  "/admin/physiokert/deploy",
  requireAuth,
  requireOwner,
  async (req, res) => {
    try {
      const runs = await getPhysiokertWorkflowRuns();
      const activeRun = runs.find((run) => ["queued", "in_progress"].includes(run.status));

      if (activeRun) {
        return res.status(409).json({
          error: "A Physiokert deployment is already running.",
          runUrl: activeRun.html_url || null,
          runNumber: activeRun.run_number || null,
        });
      }

      const headers = getPhysiokertGitHubHeaders();
      const dispatchUrl = `https://api.github.com/repos/${PHYSIOKERT_REPOSITORY}/actions/workflows/${PHYSIOKERT_WORKFLOW}/dispatches`;
      physiokertDeploymentRequestedAt = new Date();
      const response = await fetch(dispatchUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({ ref: "main" }),
      });

      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        physiokertDeploymentRequestedAt = null;
        const error = new Error(data.message || `GitHub rejected the deployment request (HTTP ${response.status}).`);
        error.statusCode = response.status === 401 || response.status === 403 ? 503 : 502;
        throw error;
      }

      return res.status(202).json({
        success: true,
        state: "queued",
        message: "Physiokert deployment queued on GitHub. This runs independently of Shadow and Berry.",
      });
    } catch (error) {
      console.error("[PHYSIOKERT DEPLOY START]", error);
      return res.status(error.statusCode || 502).json({ error: error.message });
    }
  }
);

app.get(
  "/admin/physiokert/deploy/status",
  requireAuth,
  requireOwner,
  async (req, res) => {
    try {
      const runs = await getPhysiokertWorkflowRuns();
      const run = runs[0];

      if (physiokertDeploymentRequestedAt && (!run || new Date(run.created_at).getTime() < physiokertDeploymentRequestedAt.getTime())) {
        return res.json({ state: "running", status: "queued", message: "GitHub accepted the request. Waiting for the new workflow run to appear..." });
      }

      if (!run) {
        return res.json({ state: "idle", message: "No Physiokert deployment has run yet." });
      }

      const state = ["queued", "in_progress"].includes(run.status)
        ? "running"
        : run.conclusion === "success"
          ? "completed"
          : run.conclusion === "failure" || run.conclusion === "cancelled" || run.conclusion === "timed_out"
            ? "failed"
            : "idle";

      return res.json({
        state,
        status: run.status || null,
        conclusion: run.conclusion || null,
        runNumber: run.run_number || null,
        runUrl: run.html_url || null,
        branch: run.head_branch || "main",
        commit: String(run.head_sha || "").slice(0, 7),
        createdAt: run.created_at || null,
        updatedAt: run.updated_at || null,
        message: state === "running"
          ? "Physiokert deployment is running on GitHub."
          : state === "completed"
            ? "Physiokert was deployed successfully."
            : state === "failed"
              ? `Physiokert deployment ${run.conclusion || "failed"}.`
              : "Ready for deployment.",
      });
    } catch (error) {
      console.error("[PHYSIOKERT DEPLOY STATUS]", error);
      return res.status(error.statusCode || 502).json({ error: error.message });
    }
  }
);

/* ===== CSALADKONYV CLOUD DEPLOYMENT ===== */

// This workflow runs on GitHub-hosted runners. It does not depend on Shadow
// or Berry being connected to the Csaladkonyv source checkout.
const CSALADKONYV_REPOSITORY = process.env.TARVIS_CSALADKONYV_REPOSITORY || "Mrkpar/Csaladkonyv";
const CSALADKONYV_WORKFLOW = process.env.TARVIS_CSALADKONYV_WORKFLOW || "deploy.yml";
let csaladkonyvDeploymentRequestedAt = null;

function getCsaladkonyvGitHubHeaders() {
  const token = process.env.TARVIS_CSALADKONYV_GITHUB_TOKEN;
  if (!token) {
    const error = new Error("Csaladkonyv remote deployment is not configured on Berry. Set TARVIS_CSALADKONYV_GITHUB_TOKEN.");
    error.statusCode = 503;
    throw error;
  }

  return {
    "Accept": "application/vnd.github+json",
    "Authorization": `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
  };
}

async function getCsaladkonyvWorkflowRuns() {
  const headers = getCsaladkonyvGitHubHeaders();
  const url = `https://api.github.com/repos/${CSALADKONYV_REPOSITORY}/actions/workflows/${CSALADKONYV_WORKFLOW}/runs?branch=main&per_page=5`;
  const response = await fetch(url, { headers, cache: "no-store" });
  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(data.message || `GitHub returned HTTP ${response.status} while checking Csaladkonyv deployment status.`);
    error.statusCode = response.status === 401 || response.status === 403 ? 503 : 502;
    throw error;
  }

  return Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
}

app.post(
  "/admin/csaladkonyv/deploy",
  requireAuth,
  requireOwner,
  async (req, res) => {
    try {
      const runs = await getCsaladkonyvWorkflowRuns();
      const activeRun = runs.find((run) => ["queued", "in_progress"].includes(run.status));

      if (activeRun) {
        return res.status(409).json({
          error: "A Csaladkonyv deployment is already running.",
          runUrl: activeRun.html_url || null,
          runNumber: activeRun.run_number || null,
        });
      }

      const headers = getCsaladkonyvGitHubHeaders();
      const dispatchUrl = `https://api.github.com/repos/${CSALADKONYV_REPOSITORY}/actions/workflows/${CSALADKONYV_WORKFLOW}/dispatches`;
      csaladkonyvDeploymentRequestedAt = new Date();
      const response = await fetch(dispatchUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({ ref: "main" }),
      });

      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        csaladkonyvDeploymentRequestedAt = null;
        const error = new Error(data.message || `GitHub rejected the deployment request (HTTP ${response.status}).`);
        error.statusCode = response.status === 401 || response.status === 403 ? 503 : 502;
        throw error;
      }

      return res.status(202).json({
        success: true,
        state: "queued",
        message: "Csaladkonyv deployment queued on GitHub. This runs independently of Shadow and Berry.",
      });
    } catch (error) {
      console.error("[CSALADKONYV DEPLOY START]", error);
      return res.status(error.statusCode || 502).json({ error: error.message });
    }
  }
);

app.get(
  "/admin/csaladkonyv/deploy/status",
  requireAuth,
  requireOwner,
  async (req, res) => {
    try {
      const runs = await getCsaladkonyvWorkflowRuns();
      const run = runs[0];

      if (csaladkonyvDeploymentRequestedAt && (!run || new Date(run.created_at).getTime() < csaladkonyvDeploymentRequestedAt.getTime())) {
        return res.json({ state: "running", status: "queued", message: "GitHub accepted the request. Waiting for the new workflow run to appear..." });
      }

      if (!run) {
        return res.json({ state: "idle", message: "No Csaladkonyv deployment has run yet." });
      }

      const state = ["queued", "in_progress"].includes(run.status)
        ? "running"
        : run.conclusion === "success"
          ? "completed"
          : run.conclusion === "failure" || run.conclusion === "cancelled" || run.conclusion === "timed_out"
            ? "failed"
            : "idle";

      return res.json({
        state,
        status: run.status || null,
        conclusion: run.conclusion || null,
        runNumber: run.run_number || null,
        runUrl: run.html_url || null,
        branch: run.head_branch || "main",
        commit: String(run.head_sha || "").slice(0, 7),
        createdAt: run.created_at || null,
        updatedAt: run.updated_at || null,
        message: state === "running"
          ? "Csaladkonyv deployment is running on GitHub."
          : state === "completed"
            ? "Csaladkonyv was deployed successfully."
            : state === "failed"
              ? `Csaladkonyv deployment ${run.conclusion || "failed"}.`
              : "Ready for deployment.",
      });
    } catch (error) {
      console.error("[CSALADKONYV DEPLOY STATUS]", error);
      return res.status(error.statusCode || 502).json({ error: error.message });
    }
  }
);

const DEPLOYMENT_METADATA_FILE = require("path").join(require("os").homedir(), ".tarvis", "component-deployments.json");

function readDeploymentMetadata() {
  try {
    if (!require("fs").existsSync(DEPLOYMENT_METADATA_FILE)) return {};
    return JSON.parse(require("fs").readFileSync(DEPLOYMENT_METADATA_FILE, "utf8"));
  } catch (error) {
    console.warn("[VERSION] Deployment metadata lookup failed:", error.message);
    return {};
  }
}

function writeDeploymentMetadata(component, build, deployedAt = new Date().toISOString()) {
  try {
    const fs = require("fs");
    const path = require("path");
    const dir = path.dirname(DEPLOYMENT_METADATA_FILE);
    fs.mkdirSync(dir, { recursive: true });
    const metadata = readDeploymentMetadata();
    metadata[component] = { build, deployedAt };
    fs.writeFileSync(DEPLOYMENT_METADATA_FILE, JSON.stringify(metadata, null, 2) + "\n", "utf8");
  } catch (error) {
    console.warn("[VERSION] Could not write deployment metadata:", error.message);
  }
}

function getLocalBuildCommittedAt() {
  try {
    return require("child_process")
      .execFileSync("git", ["show", "-s", "--format=%cI", "HEAD"], { cwd: require("path").resolve(__dirname, "..") })
      .toString()
      .trim() || null;
  } catch {
    return null;
  }
}

app.get("/version", requireAuth, async (req, res) => {
  let codyBuild = "unavailable";

  if (codingWorker.enabled()) {
    try {
      const result = await codingWorker.runCommand(
        "git rev-parse --short HEAD",
        "C:\\code\\Tarvis"
      );
      const output = String(result?.stdout || "").trim();
      if (Number(result?.exitCode ?? 1) === 0 && output) {
        codyBuild = output.split(/\r?\n/)[0].trim();
      }
    } catch (error) {
      console.warn("[VERSION] Cody build lookup failed:", error.message);
    }
  }

  const deploymentMetadata = readDeploymentMetadata();
  let codyBuildCommittedAt = null;

  if (codingWorker.enabled()) {
    try {
      const result = await codingWorker.runCommand(
        "git show -s --format=%cI HEAD",
        "C:\\code\\Tarvis"
      );
      const output = String(result?.stdout || "").trim();
      if (Number(result?.exitCode ?? 1) === 0 && output) {
        codyBuildCommittedAt = output.split(/\r?\n/)[0].trim();
      }
    } catch (error) {
      console.warn("[VERSION] Cody commit time lookup failed:", error.message);
    }
  }

  res.json({
    version: PACKAGE_VERSION,
    build: BUILD_SHA,
    codyBuild,
    buildCommittedAt: getLocalBuildCommittedAt(),
    codyBuildCommittedAt,
    berryDeployedAt: deploymentMetadata.berry?.deployedAt || null,
    webDeployedAt: deploymentMetadata.web?.deployedAt || null,
    codyDeployedAt: deploymentMetadata.cody?.deployedAt || null,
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



/* ===== GEORGE ARRIVAL AUTOMATION ===== */

const GEORGE_DEFAULT_CONFIG = {
  schemaVersion: 1,
  enabled: false,
  home: { lat: null, lng: null, radiusM: 180 },
  zones: [
    { id: "A", name: "Approach A", enabled: true, lat: null, lng: null, radiusM: 120 },
    { id: "B", name: "Approach B", enabled: true, lat: null, lng: null, radiusM: 120 },
    { id: "C", name: "Approach C", enabled: true, lat: null, lng: null, radiusM: 120 }
  ]
};

function georgeValidCoordinate(value, min, max) {
  const number = Number(value);
  return Number.isFinite(number) && number >= min && number <= max ? number : null;
}

function georgeNormalizePoint(point, fallbackRadius) {
  const source = point && typeof point === "object" ? point : {};
  const lat = source.lat == null ? null : georgeValidCoordinate(source.lat, -90, 90);
  const lng = source.lng == null ? null : georgeValidCoordinate(source.lng, -180, 180);
  const radius = Number(source.radiusM);
  return {
    lat: lat !== null && lng !== null ? lat : null,
    lng: lat !== null && lng !== null ? lng : null,
    radiusM: Number.isFinite(radius) ? Math.min(1000, Math.max(30, Math.round(radius))) : fallbackRadius
  };
}

function georgeNormalizeConfig(input) {
  const source = input && typeof input === "object" ? input : {};
  const home = georgeNormalizePoint(source.home, GEORGE_DEFAULT_CONFIG.home.radiusM);
  const incomingZones = Array.isArray(source.zones) ? source.zones : [];
  const zones = ["A", "B", "C"].map((id) => {
    const found = incomingZones.find((zone) => zone && zone.id === id) || {};
    const point = georgeNormalizePoint(found, 120);
    return {
      id,
      name: "Approach " + id,
      enabled: found.enabled !== false,
      ...point
    };
  });
  const complete = home.lat !== null && zones.every((zone) => zone.lat !== null && zone.enabled);
  return {
    schemaVersion: 1,
    enabled: source.enabled === true && complete,
    home,
    zones
  };
}

function georgeDistanceMeters(a, b) {
  const radians = (value) => value * Math.PI / 180;
  const earthRadius = 6371000;
  const dLat = radians(b.lat - a.lat);
  const dLng = radians(b.lng - a.lng);
  const lat1 = radians(a.lat);
  const lat2 = radians(b.lat);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * earthRadius * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function georgeDeviceRef(uid, deviceId) {
  return db.collection("georgeDevices").doc(uid + "_" + deviceId);
}

app.get("/george/config", requireAuth, requirePermission("gate"), async (req, res) => {
  try {
    const snapshot = await db.collection("george").doc("config").get();
    res.json({ config: snapshot.exists ? georgeNormalizeConfig(snapshot.data()) : GEORGE_DEFAULT_CONFIG });
  } catch (error) {
    console.error("[GEORGE CONFIG GET]", error);
    res.status(500).json({ error: "Could not load George configuration." });
  }
});

app.put("/george/config", requireAuth, requireOwner, async (req, res) => {
  try {
    const config = georgeNormalizeConfig(req.body);
    if (req.body?.enabled === true && !config.enabled) {
      return res.status(400).json({ error: "Set the home marker and all three approach pins before enabling George." });
    }
    await db.collection("george").doc("config").set({
      ...config,
      updatedAt: require("firebase-admin/firestore").FieldValue.serverTimestamp(),
      updatedBy: req.user.uid
    }, { merge: false });
    res.json({ success: true, config });
  } catch (error) {
    console.error("[GEORGE CONFIG SAVE]", error);
    res.status(500).json({ error: "Could not save George configuration." });
  }
});

app.get("/george/devices", requireAuth, requireOwner, async (req, res) => {
  try {
    const snapshot = await db.collection("georgeDevices").limit(100).get();
    const devices = snapshot.docs.map((doc) => {
      const data = doc.data() || {};
      return {
        deviceId: data.deviceId || "",
        deviceName: data.deviceName || "Android device",
        uid: data.uid || "",
        enabled: data.enabled === true,
        armed: data.armed === true,
        registeredAt: data.registeredAt?.toDate?.()?.toISOString?.() || null,
        lastSeenAt: data.lastSeenAt?.toDate?.()?.toISOString?.() || null,
        lastDepartureAt: data.lastDepartureAt?.toDate?.()?.toISOString?.() || null
      };
    });
    res.json({ devices });
  } catch (error) {
    console.error("[GEORGE DEVICES]", error);
    res.status(500).json({ error: "Could not load George devices." });
  }
});

app.post("/george/devices/register", requireAuth, requirePermission("gate"), async (req, res) => {
  try {
    const deviceId = String(req.body?.deviceId || "").trim();
    const deviceName = String(req.body?.deviceName || "Android device").trim().slice(0, 80);
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(deviceId)) {
      return res.status(400).json({ error: "A valid device identifier is required." });
    }
    const ref = georgeDeviceRef(req.user.uid, deviceId);
    const existing = await ref.get();
    await ref.set({
      uid: req.user.uid,
      deviceId,
      deviceName: deviceName || "Android device",
      platform: "android",
      enabled: true,
      armed: existing.exists ? existing.data()?.armed === true : false,
      registeredAt: existing.exists
        ? existing.data()?.registeredAt || require("firebase-admin/firestore").FieldValue.serverTimestamp()
        : require("firebase-admin/firestore").FieldValue.serverTimestamp(),
      lastSeenAt: require("firebase-admin/firestore").FieldValue.serverTimestamp()
    }, { merge: true });
    res.json({ success: true, deviceId, enabled: true });
  } catch (error) {
    console.error("[GEORGE DEVICE REGISTER]", error);
    res.status(500).json({ error: "Could not register this device." });
  }
});

app.post("/george/devices/:deviceId/disable", requireAuth, requireOwner, async (req, res) => {
  try {
    const deviceId = String(req.params.deviceId || "");
    const snapshot = await db.collection("georgeDevices").where("deviceId", "==", deviceId).get();
    if (snapshot.empty) return res.status(404).json({ error: "Device not found." });
    const batch = db.batch();
    snapshot.docs.forEach((doc) => batch.set(doc.ref, { enabled: false, armed: false, disabledAt: require("firebase-admin/firestore").FieldValue.serverTimestamp() }, { merge: true }));
    await batch.commit();
    res.json({ success: true });
  } catch (error) {
    console.error("[GEORGE DEVICE DISABLE]", error);
    res.status(500).json({ error: "Could not disable this device." });
  }
});

app.post("/george/events/departed", requireAuth, requirePermission("gate"), async (req, res) => {
  try {
    const deviceId = String(req.body?.deviceId || "");
    const lat = georgeValidCoordinate(req.body?.lat, -90, 90);
    const lng = georgeValidCoordinate(req.body?.lng, -180, 180);
    const accuracy = Number(req.body?.accuracy);
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(deviceId) || lat === null || lng === null ||
        !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100) {
      return res.status(400).json({ error: "Invalid departure location." });
    }

    const [configSnapshot, deviceSnapshot] = await Promise.all([
      db.collection("george").doc("config").get(),
      georgeDeviceRef(req.user.uid, deviceId).get()
    ]);
    const config = configSnapshot.exists ? georgeNormalizeConfig(configSnapshot.data()) : GEORGE_DEFAULT_CONFIG;
    if (!config.enabled) return res.status(409).json({ error: "George is not enabled." });
    if (!deviceSnapshot.exists || deviceSnapshot.data()?.enabled !== true) {
      return res.status(403).json({ error: "This phone is not registered with George." });
    }

    const distance = georgeDistanceMeters({ lat, lng }, config.home);
    if (distance <= config.home.radiusM) {
      return res.status(409).json({ error: "Phone is still inside the home zone.", armed: false });
    }

    await deviceSnapshot.ref.set({
      armed: true,
      lastDepartureAt: require("firebase-admin/firestore").FieldValue.serverTimestamp(),
      lastSeenAt: require("firebase-admin/firestore").FieldValue.serverTimestamp()
    }, { merge: true });
    res.json({ success: true, armed: true });
  } catch (error) {
    console.error("[GEORGE DEPARTURE]", error);
    res.status(500).json({ error: "Could not arm George for this phone." });
  }
});

app.post("/george/events/arrived", requireAuth, requirePermission("gate"), async (req, res) => {
  try {
    const deviceId = String(req.body?.deviceId || "");
    const eventId = String(req.body?.eventId || "");
    const zoneId = String(req.body?.zoneId || "").toUpperCase();
    const lat = georgeValidCoordinate(req.body?.lat, -90, 90);
    const lng = georgeValidCoordinate(req.body?.lng, -180, 180);
    const accuracy = Number(req.body?.accuracy);

    if (!/^[A-Za-z0-9_-]{8,80}$/.test(deviceId) ||
        !/^[A-Za-z0-9_-]{8,80}$/.test(eventId) ||
        !["A", "B", "C"].includes(zoneId) ||
        lat === null || lng === null ||
        !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 60) {
      return res.status(400).json({ error: "Invalid arrival event or GPS accuracy." });
    }

    const [configSnapshot, deviceSnapshot] = await Promise.all([
      db.collection("george").doc("config").get(),
      georgeDeviceRef(req.user.uid, deviceId).get()
    ]);
    const config = configSnapshot.exists ? georgeNormalizeConfig(configSnapshot.data()) : GEORGE_DEFAULT_CONFIG;
    const zone = config.zones.find((item) => item.id === zoneId);
    if (!config.enabled || !zone || !zone.enabled || zone.lat === null) {
      return res.status(409).json({ error: "George or this approach zone is disabled." });
    }
    if (!deviceSnapshot.exists || deviceSnapshot.data()?.enabled !== true) {
      return res.status(403).json({ error: "This phone is not registered with George." });
    }

    const distance = georgeDistanceMeters({ lat, lng }, zone);
    if (distance > zone.radiusM + Math.min(accuracy, 15)) {
      return res.status(422).json({ error: "Phone is outside the configured approach zone.", retryable: false });
    }

    const firestore = require("firebase-admin/firestore");
    const deviceRef = deviceSnapshot.ref;
    const eventRef = db.collection("georgeEvents").doc(deviceId + "_" + eventId);
    const stateRef = db.collection("georgeState").doc("arrival");
    const gateStatusRef = db.collection("gateStatus").doc("current");
    const commandRef = db.collection("commands").doc();
    const now = Date.now();

    const result = await db.runTransaction(async (transaction) => {
      const [device, gate, state, previousEvent] = await Promise.all([
        transaction.get(deviceRef),
        transaction.get(gateStatusRef),
        transaction.get(stateRef),
        transaction.get(eventRef)
      ]);

      if (previousEvent.exists) return { accepted: false, reason: "duplicate_event" };
      if (!device.exists || device.data()?.uid !== req.user.uid || device.data()?.enabled !== true) {
        return { accepted: false, reason: "device_disabled" };
      }
      if (device.data()?.armed !== true) return { accepted: false, reason: "not_armed" };

      const physicalStatus = gate.exists ? gate.data()?.status : "unknown";
      if (physicalStatus === "unknown" || !["open", "closed"].includes(physicalStatus)) {
        return { accepted: false, reason: "gate_status_unknown", retryable: true };
      }

      if (physicalStatus === "open") {
        transaction.set(deviceRef, {
          armed: false,
          lastSeenAt: firestore.FieldValue.serverTimestamp()
        }, { merge: true });
        transaction.create(eventRef, {
          uid: req.user.uid, deviceId, zoneId, outcome: "gate_already_open",
          createdAt: firestore.FieldValue.serverTimestamp()
        });
        return { accepted: true, opened: false, reason: "gate_already_open" };
      }

      const cooldownUntil = state.exists ? state.data()?.cooldownUntil?.toDate?.()?.getTime?.() || 0 : 0;
      if (cooldownUntil > now) {
        transaction.set(deviceRef, {
          armed: false,
          lastSeenAt: firestore.FieldValue.serverTimestamp()
        }, { merge: true });
        transaction.create(eventRef, {
          uid: req.user.uid, deviceId, zoneId, outcome: "coalesced",
          createdAt: firestore.FieldValue.serverTimestamp()
        });
        return { accepted: true, opened: false, reason: "coalesced" };
      }

      transaction.create(commandRef, {
        action: "gate",
        intent: "open",
        status: "pending",
        createdBy: req.user.uid,
        source: "george",
        george: { deviceId, zoneId, eventId },
        createdAt: firestore.FieldValue.serverTimestamp()
      });
      transaction.set(stateRef, {
        lastCommandAt: firestore.FieldValue.serverTimestamp(),
        lastCommandId: commandRef.id,
        cooldownUntil: firestore.Timestamp.fromDate(new Date(now + 60000))
      }, { merge: true });
      transaction.set(deviceRef, {
        armed: false,
        lastArrivalAt: firestore.FieldValue.serverTimestamp(),
        lastArrivalZone: zoneId,
        lastSeenAt: firestore.FieldValue.serverTimestamp()
      }, { merge: true });
      transaction.create(eventRef, {
        uid: req.user.uid, deviceId, zoneId, outcome: "command_queued",
        commandId: commandRef.id,
        createdAt: firestore.FieldValue.serverTimestamp()
      });
      return { accepted: true, opened: true, commandId: commandRef.id, reason: "command_queued" };
    });

    res.json({ success: true, ...result });
  } catch (error) {
    console.error("[GEORGE ARRIVAL]", error);
    res.status(500).json({ error: "Could not process George arrival event." });
  }
});

app.get("/george/events", requireAuth, requireOwner, async (req, res) => {
  try {
    const snapshot = await db.collection("georgeEvents").orderBy("createdAt", "desc").limit(30).get();
    res.json({
      events: snapshot.docs.map((doc) => {
        const data = doc.data() || {};
        return {
          deviceId: data.deviceId || "",
          zoneId: data.zoneId || "",
          outcome: data.outcome || "",
          createdAt: data.createdAt?.toDate?.()?.toISOString?.() || null
        };
      })
    });
  } catch (error) {
    console.error("[GEORGE EVENTS]", error);
    res.status(500).json({ error: "Could not load George event history." });
  }
});


function startServer() {
  loadMemory();
  loadConversation();
  loadSettings();
  startGateStatusAutomation();

  app.listen(PORT, () => {
    console.log(`Tarvis is running at http://localhost:${PORT}`);
  });
}

module.exports = {
  startServer,
};

