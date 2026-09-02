const { chat } = require("../ai/ollama");
const fs = require("fs");
const path = require("path");

let settings = {};

function loadSettings() {
  const filePath = path.join(
    __dirname,
    "../data/tarvisSettings.json"
  );

  if (fs.existsSync(filePath)) {
    const savedSettings = fs.readFileSync(
      filePath,
      "utf-8"
    );

    settings = JSON.parse(savedSettings);
  }
}

function saveSettings() {
  const filePath = path.join(
    __dirname,
    "../data/tarvisSettings.json"
  );

  fs.writeFileSync(
    filePath,
    JSON.stringify(settings, null, 2)
  );
}

async function evaluateSettings(question) {
  const response = await chat([
    {
      role: "system",
      content: `
You are Tarvis's settings manager.

Determine whether the user is asking Tarvis to change one of its settings.

Currently available settings:

humor: a number from 0 to 100.

If the user wants to change the humor level, respond ONLY:

HUMOR|number

Examples:

User:
"Set your humor to 80."

Response:
HUMOR|80

User:
"Be a little less serious."

Response:
HUMOR|40

User:
"I want you to be very funny."

Response:
HUMOR|80

If the user is not asking to change a setting, respond ONLY:

NO

Do not explain your answer.
`,
    },
    {
      role: "user",
      content: question,
    },
  ]);

  return response.trim();
}

function getSetting(name) {
  return settings[name];
}

function setSetting(name, value) {
  settings[name] = value;
  saveSettings();
}

function getSettings() {
  return settings;
}

module.exports = {
  loadSettings,
  saveSettings,
  evaluateSettings,
  getSetting,
  setSetting,
  getSettings,
};