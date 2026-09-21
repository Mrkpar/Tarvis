const express = require("express");
const {
  loadConversation,
  askTarvis,
  askTarvisStream,
  askTarvisAgent,
} = require("../ai/tarvis");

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

const app = express();
const PORT = 3000;

app.use(express.json());
app.use(express.static("public"));

app.post("/chat", async (req, res) => {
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

app.post("/chat/stream", async (req, res) => {
  try {
    const question = req.body.message;

    if (!question || !question.trim()) {
      return res.status(400).json({
        error: "Message cannot be empty.",
      });
    }

    console.log("[CHAT STREAM] Received:", question);

    const normalizedQuestion = question
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");

    // General action detector.
    // This decides whether the request potentially requires a real-world
    // action/tool. The Agent then decides which specific tool to use.
    const actionPatterns = [
      // English
      /\b(turn|switch)\s+(it|them|this|that|the|my|your)?\s*(on|off)\b/i,
      /\b(turn|switch)\s+on\b/i,
      /\b(turn|switch)\s+off\b/i,
      /\b(play|pause|resume|stop|start|open|close|enable|disable)\b/i,
      /\b(set|change)\s+.+\s+(to|at)\b/i,

      // German
      /\b(schalte|schalten)\b.*\b(ein|aus)\b/i,
      /\b(mach|macht)\b.*\b(an|aus)\b/i,
      /\b(oeffne|offne|�ffne|schliesse|schlie�e|starte|stoppe|spiele)\b/i,

      // Hungarian
      /\b(kapcsold|kapcsolja|kapcsolj)\b.*\b(be|ki|fel|le)\b/i,
      /\b(nyisd|nyissa|nyiss)\b.*\b(ki|meg)\b/i,
      /\b(zard|z�rd|zarja|z�rja)\b.*\b(be|le)\b/i,
      /\b(inditsd|ind�tsd|indits|ind�ts|allitsd|�ll�tsd)\b/i,

      // Italian
      /\b(accendi|spegni|apri|chiudi|avvia|ferma|riproduci)\b/i,

      // Spanish
      /\b(enciende|apaga|abre|cierra|inicia|para|reproduce)\b/i,

      // French
      /\b(allume|eteins|�teins|ouvre|ferme|demarre|d�marre|arrete|arr�te|joue)\b/i,
    ];

    // Self-development detector.
    // These requests must reach the autonomous Agent even when they do not
    // contain a normal real-world action such as "play", "turn on", etc.
    const selfDevelopmentPatterns = [
      // English
      /\b(build|develop|create|implement|add|design)\b.*\b(new )?(capability|tool|feature|integration)\b.*\b(for yourself|to yourself|for tarvis|to tarvis)\b/i,
      /\b(build|develop|create|implement|add|design)\b.*\b(yourself|your own capabilities|your own tools|your own features)\b/i,
      /\b(teach|train|improve)\s+yourself\b/i,
      /\b(self[- ]development|self[- ]improvement)\b/i,
      /\b(make|enable)\s+yourself\b.*\b(able|capable)\b/i,
      /\bautonomously\b.*\b(build|develop|create|implement|add|modify)\b/i,

      // German
      /\b(baue|entwickle|erstelle|implementiere|füge|hinzu)\b.*\b(fähigkeit|faehigkeit|tool|funktion|integration)\b.*\b(für dich selbst|fuer dich selbst|für tarvis|fuer tarvis)\b/i,
      /\b(bring dir selbst|lerne selbst|entwickle dich selbst|verbessere dich selbst)\b/i,

      // Hungarian
      /\b(építsd|epitsd|fejleszd|hozd létre|hozd letre|implementáld|implementald)\b.*\b(képesség|kepesseg|eszköz|eszkoz|funkció|funkcio|integráció|integracio)\b.*\b(magadnak|magad számára|magad szamara|tarvisnak)\b/i,
      /\b(fejleszd magad|tanítsd magad|tanitsd magad)\b/i,

      // Italian
      /\b(costruisci|sviluppa|crea|implementa|aggiungi)\b.*\b(capacità|capacita|strumento|funzione|integrazione)\b.*\b(per te stesso|per tarvis)\b/i,

      // Spanish
      /\b(construye|desarrolla|crea|implementa|añade|anade)\b.*\b(capacidad|herramienta|función|funcion|integración|integracion)\b.*\b(para ti mismo|para tarvis)\b/i,

      // French
      /\b(construis|développe|developpe|crée|cree|implémente|implemente|ajoute)\b.*\b(capacité|capacite|outil|fonctionnalité|fonctionnalite|intégration|integration)\b.*\b(pour toi-même|pour toi meme|pour tarvis)\b/i,
    ];

    const requiresSelfDevelopment = selfDevelopmentPatterns.some((pattern) =>
      pattern.test(normalizedQuestion)
    );

    const requiresAgent =
      requiresSelfDevelopment ||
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

app.post("/agent", async (req, res) => {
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
