const API_BASE_URL = "https://raspberrypi.tail02e614.ts.net";
﻿const chat = document.getElementById("chat");
const form = document.getElementById("chat-form");
const input = document.getElementById("message-input");


// --------------------------------------------------
// Chat
// --------------------------------------------------

if (form && input && chat) {

  function addMessage(sender, text) {
    const message = document.createElement("div");

    message.classList.add("message");

    if (sender === "You") {
      message.classList.add("user-message");
    } else {
      message.classList.add("tarvis-message");
    }

    message.innerHTML = `
      <div class="message-name">${sender}</div>
      <div class="message-text"></div>
    `;

    const textElement = message.querySelector(".message-text");

    if (sender === "Tarvis") {
      textElement.innerHTML = marked.parse(text);
    } else {
      textElement.textContent = text;
    }

    chat.appendChild(message);
    chat.scrollTop = chat.scrollHeight;

    return message;
  }


  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    const message = input.value.trim();

    if (!message) {
      return;
    }

    addMessage("You", message);

    input.value = "";
    input.disabled = true;

    const tarvisMessage = addMessage("Tarvis", "Thinking...");
    const textElement = tarvisMessage.querySelector(".message-text");

    let fullResponse = "";
    let streamFinished = false;

    try {

      const user = auth.currentUser;

      if (!user) {
        throw new Error("Not signed in.");
      }

      const idToken = await user.getIdToken();

      const response = await fetch(`${API_BASE_URL}/chat/stream`, {
        method: "POST",

        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${idToken}`,
        },

        body: JSON.stringify({
          message,
        }),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      if (!response.body) {
        throw new Error("Streaming is not supported by this browser.");
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();

      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();

        if (done) {
          break;
        }

        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {

          if (!line.startsWith("data: ")) {
            continue;
          }

          const rawData = line.slice(6);

          let data;

          try {
            data = JSON.parse(rawData);
          } catch (error) {
            console.warn("Could not parse stream data:", rawData);
            continue;
          }

          if (data === "[DONE]") {
            streamFinished = true;
            continue;
          }

          if (
            typeof data === "object" &&
            data !== null &&
            data.error
          ) {
            if (fullResponse) {
              console.error(
                "Tarvis stream error after partial response:",
                data.error
              );
              continue;
            }

            throw new Error(data.error);
          }

          if (typeof data === "string") {
            fullResponse += data;

            textElement.innerHTML = marked.parse(fullResponse);

            chat.scrollTop = chat.scrollHeight;
          }
        }
      }

      if (!fullResponse && !streamFinished) {
        textElement.textContent =
          "Tarvis finished without returning a response.";
      }

    } catch (error) {

      console.error("Tarvis streaming error:", error);

      if (fullResponse) {
        textElement.innerHTML = marked.parse(fullResponse);
      } else {
        textElement.textContent =
          "I couldn't connect to the Tarvis server.";
      }

    } finally {
      input.disabled = false;
      input.focus();
    }
  });
}


// --------------------------------------------------
// Gate control
// --------------------------------------------------

const openGateButton =
  document.getElementById("open-gate-button");

const closeGateButton =
  document.getElementById("close-gate-button");

const gateStatus =
  document.getElementById("gate-status");


async function sendGateCommand(command) {

  gateStatus.textContent =
    command === "open"
      ? "Opening gate..."
      : "Closing gate...";

  openGateButton.disabled = true;
  closeGateButton.disabled = true;

  try {

    const user = auth.currentUser;

    if (!user) {
      throw new Error("Not signed in.");
    }

    await db.collection("commands").add({
      action: command,
      status: "pending",
      createdBy: user.uid,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });

    gateStatus.textContent =
      command === "open"
        ? "Open command queued."
        : "Close command queued.";

  } catch (error) {

    console.error("Gate error:", error);

    gateStatus.textContent =
      "Could not send gate command.";

  } finally {

    openGateButton.disabled = false;
    closeGateButton.disabled = false;

  }
}


if (openGateButton && closeGateButton && gateStatus) {

  openGateButton.addEventListener("click", () => {
    sendGateCommand("open");
  });

  closeGateButton.addEventListener("click", () => {
    sendGateCommand("close");
  });

}

/* ===== GARDEN LIGHTS ===== */

const lightStatus = document.getElementById("light-status");
const lightStatusText = document.getElementById("light-status-text");

async function updateLightStatus() {
  try {
    const user = auth.currentUser;
    if (!user) return;

    const idToken = await user.getIdToken();

    const response = await fetch(`${API_BASE_URL}/remote/lights/status`, {
      method: "GET",
      headers: {
        "Authorization": `Bearer ${idToken}`
      }
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Could not read light status.");
    }

    if (data.isOn) {
      lightStatusText.textContent = "ON";
      lightStatus.classList.add("is-on");
      lightStatus.classList.remove("is-off");
    } else {
      lightStatusText.textContent = "OFF";
      lightStatus.classList.add("is-off");
      lightStatus.classList.remove("is-on");
    }
  } catch (error) {
    console.error("Light status error:", error);
    lightStatusText.textContent = "Unavailable";
    lightStatus.classList.remove("is-on", "is-off");
  }
}

const lightButtons = document.querySelectorAll(".light-button");

async function sendLightCommand(command) {

  console.log("GARDEN LIGHT BUTTON:", command);

  try {

    const user = auth.currentUser;

    if (!user) {
      throw new Error("Not signed in.");
    }

    const idToken = await user.getIdToken();

    const endpoint =
      command === "on"
        ? `${API_BASE_URL}/remote/lights/on`
        : `${API_BASE_URL}/remote/lights/off`;

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${idToken}`
      }
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Garden light command failed.");
    }

    console.log("GARDEN LIGHT RESULT:", data.response);
    await updateLightStatus();

  } catch (error) {

    console.error("Garden light error:", error);

  }

}


lightButtons.forEach((button) => {

  button.addEventListener("click", () => {

    const command = button.dataset.action;

    if (command === "on" || command === "off") {
      sendLightCommand(command);
    }

  });

});

/* ===== TARVIS NAVIGATION ===== */

const homeNavButton = document.getElementById("home-nav-button");
const chatNavButton = document.getElementById("chat-nav-button");
const settingsNavButton = document.getElementById("settings-nav-button");

const homeView = document.querySelector(".dashboard");
const chatView = document.getElementById("chat-view");

function showHome() {
  if (homeView) homeView.style.display = "block";
  if (chatView) chatView.style.display = "none";

  if (homeNavButton) homeNavButton.classList.add("active");
  if (chatNavButton) chatNavButton.classList.remove("active");
  if (settingsNavButton) settingsNavButton.classList.remove("active");
}

function showChat() {
  if (homeView) homeView.style.display = "none";
  if (chatView) chatView.style.display = "block";

  if (homeNavButton) homeNavButton.classList.remove("active");
  if (chatNavButton) chatNavButton.classList.add("active");
  if (settingsNavButton) settingsNavButton.classList.remove("active");

  const messageInput = document.getElementById("message-input");
  if (messageInput) messageInput.focus();
}

if (homeNavButton) {
  homeNavButton.addEventListener("click", showHome);
}

if (chatNavButton) {
  chatNavButton.addEventListener("click", showChat);
}


/* ===== TARVIS PERMISSION UI ===== */

function applyPermissionsToUI() {

  console.log("APPLYING PERMISSIONS TO UI:", tarvisPermissions);

  const chatNavButton = document.getElementById("chat-nav-button");
  const settingsNavButton = document.getElementById("settings-nav-button");

  const openGateButton = document.getElementById("open-gate-button");
  const closeGateButton = document.getElementById("close-gate-button");
  const gateStatus = document.getElementById("gate-status");

  const lightButtons = document.querySelectorAll(".light-button");

  /* CHAT */
  if (chatNavButton) {
    chatNavButton.style.display =
      hasPermission("chat") ? "" : "none";
  }

  /* SETTINGS */
  if (settingsNavButton) {
    settingsNavButton.style.display =
      hasPermission("settings") ? "" : "none";
  }

  /* GATE */
  if (openGateButton) {
    openGateButton.style.display =
      hasPermission("gate") ? "" : "none";
  }

  if (closeGateButton) {
    closeGateButton.style.display =
      hasPermission("gate") ? "" : "none";
  }

  if (gateStatus && !hasPermission("gate")) {
    gateStatus.style.display = "none";
  }

  /* GARDEN LIGHTS */
  lightButtons.forEach((button) => {
    button.style.display =
      hasPermission("lights") ? "" : "none";
  });

  console.log("PERMISSION UI APPLIED");
}






auth.onAuthStateChanged((user) => {
  if (user) {
    updateLightStatus();
  }
});
