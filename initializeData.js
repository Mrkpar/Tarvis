const fs = require("fs");
const path = require("path");

const dataDir = path.join(__dirname, "data");

if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const files = {
  conversation: path.join(dataDir, "conversation.json"),
  memory: path.join(dataDir, "memory.json"),
  settings: path.join(dataDir, "tarvisSettings.json"),
};

if (!fs.existsSync(files.conversation)) {
  fs.writeFileSync(files.conversation, "[]");
}

if (!fs.existsSync(files.memory)) {
  fs.writeFileSync(files.memory, "[]");
}

if (!fs.existsSync(files.settings)) {
  fs.writeFileSync(files.settings, JSON.stringify({ humor: 50 }, null, 2));
}
