const API_BASE_URL = "https://raspberrypi.tail02e614.ts.net";
const chat = document.getElementById("chat");
const form = document.getElementById("chat-form");
const input = document.getElementById("message-input");
const stopCodyButton = document.getElementById("stop-tarvis-button");
let activeChatAbortController = null;

function setCodyStopVisible(active = false) {
  if (!stopCodyButton) return;

  stopCodyButton.style.display = "inline-flex";
  stopCodyButton.disabled = !active;
  stopCodyButton.setAttribute("aria-disabled", active ? "false" : "true");
}

async function stopActiveCody() {
  try {
    if (!auth.currentUser) return;
    const token = await auth.currentUser.getIdToken();
    const response = await fetch(API_BASE_URL + "/agent/tasks/active/stop", {
      method: "POST",
      headers: { "Authorization": "Bearer " + token }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not stop Tarvis.");
    if (activeChatAbortController) activeChatAbortController.abort();
  } catch (error) {
    console.error("Tarvis stop error:", error);
  }
}

stopCodyButton?.addEventListener("click", stopActiveCody);


// --------------------------------------------------
// Chat
// --------------------------------------------------

const codyLiveStatus = document.getElementById("tarvis-live-status");
const codyLiveStep = document.getElementById("tarvis-live-step");
const codyLiveActivity = document.getElementById("tarvis-live-activity");
let codyLiveTimer = null;

function renderCodyLiveStatus(task) {
  if (!codyLiveStatus) return;
  const running = task && task.status === "running";
  const stopping = task && task.status === "stopping";
  const needsHelp = task && task.status === "needs_help";
  const needsOwner = task && task.status === "needs_owner";
  const active = running || stopping || needsHelp || needsOwner;
  codyLiveStatus.style.display = active ? "flex" : "none";
  if (!active) return;
  const step = Number(task.step || 0);
  const max = Number(task.maxSteps || 0);
  codyLiveStep.textContent = max ? "Step " + step + " / " + max : "Step " + step;
  const humanBridge = needsHelp && task.architectHelp?.controller === "human_bridge";
  codyLiveActivity.textContent = needsOwner
    ? "Needs your decision: " + (task.architectHelp?.question || "Tarvis needs your input before continuing.")
    : humanBridge
      ? "Needs your external AI answer: " + (task.architectHelp?.question || "Tarvis is waiting for an Architect answer.")
      : needsHelp
        ? "Needs architect review: " + (task.architectHelp?.reason || "Tarvis needs help before continuing.")
        : (
      task.currentActivity ||
      task.lastEvent?.activity ||
      task.lastEvent?.message ||
      task.lastAction ||
      "Working..."
    );
}

async function pollCodyLiveStatus() {
  if (!auth.currentUser || !codyLiveStatus) return;
  try {
    const token = await auth.currentUser.getIdToken();
    const response = await fetch(API_BASE_URL + "/agent/tasks", {
      headers: { "Authorization": "Bearer " + token }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load Tarvis status.");
    const tasks = Array.isArray(data.tasks) ? data.tasks : [];
    const task = tasks[0] || null;

    renderCodyLiveStatus(task);

    if (task && (task.status === "running" || task.status === "stopping")) {
      setCodyStopVisible(true);
      restoreActiveTaskInChat(task);
    } else {
      setCodyStopVisible(false);
    }
  } catch (error) {
    console.debug("Tarvis live status unavailable:", error.message);
  }
}

function scrollChatToBottom() {
  if (!chat) return;
  requestAnimationFrame(() => {
    chat.scrollTop = chat.scrollHeight;
    requestAnimationFrame(() => {
      chat.scrollTop = chat.scrollHeight;
    });
  });
}

function startCodyLiveStatus() {
  if (codyLiveTimer) clearInterval(codyLiveTimer);
  pollCodyLiveStatus();
  codyLiveTimer = setInterval(pollCodyLiveStatus, 1200);
}

function stopCodyLiveStatus() {
  if (codyLiveTimer) {
    clearInterval(codyLiveTimer);
    codyLiveTimer = null;
  }
  renderCodyLiveStatus(null);
}


function restoreActiveTaskInChat(task) {
  if (!chat || !task || (task.status !== "running" && task.status !== "stopping")) {
    return;
  }

  const taskText = String(task.task || "").trim();
  if (!taskText) return;

  const existingRestored = chat.querySelector('[data-restored-task-id="' + CSS.escape(String(task.id || "")) + '"]');
  if (existingRestored) return;

  const message = document.createElement("div");
  message.classList.add("message", "user-message");
  message.dataset.restoredTaskId = String(task.id || "");
  message.innerHTML = `
    <div class="message-name">You</div>
    <div class="message-text"></div>
  `;
  message.querySelector(".message-text").textContent = taskText;
  addChatTimestamp(message, task.createdAt);
  chat.appendChild(message);

  const tarvisMessage = document.createElement("div");
  tarvisMessage.classList.add("message", "tarvis-message");
  tarvisMessage.dataset.restoredTaskId = String(task.id || "");
  tarvisMessage.innerHTML = `
    <div class="message-name">Tarvis</div>
    <div class="message-text"></div>
    <div class="tarvis-message-actions">
      <button type="button" class="tarvis-copy-button" aria-label="Copy answer" style="display:none;">
        Copy answer
      </button>
    </div>
  `;
  tarvisMessage.querySelector(".message-text").textContent =
    task.status === "running" || task.status === "stopping"
      ? "Tarvis is still working on this task. This page was refreshed, so the live response is not shown here."
      : String(task.report?.summary || task.report?.response || "Tarvis finished this task. The final response is available in the task log.");
  addChatTimestamp(tarvisMessage, task.updatedAt || task.createdAt);
  chat.appendChild(tarvisMessage);

  chat.scrollTop = chat.scrollHeight;
}

function formatChatTimestamp(timestamp) {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString();
}

function addChatTimestamp(message, timestamp) {
  const time = document.createElement("div");
  time.className = "message-time";
  time.textContent = formatChatTimestamp(timestamp);
  message.appendChild(time);
}

async function loadChatHistory() {
  if (!chat || !auth.currentUser) return;

  try {
    const token = await auth.currentUser.getIdToken();
    const response = await fetch(API_BASE_URL + "/chat/history", {
      headers: { "Authorization": "Bearer " + token }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load chat history.");

    chat.innerHTML = "";
    const messages = Array.isArray(data.messages) ? data.messages : [];

    messages.forEach((message) => {
      const sender = message.role === "user" ? "You" : "Tarvis";
      addMessage(sender, message.content, message.timestamp);
    });

    scrollChatToBottom();
  } catch (error) {
    console.error("Chat history error:", error);
  }
}

if (form && input && chat) {

  function resizeMessageInput() {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 180) + "px";
  }

  input.addEventListener("input", resizeMessageInput);

  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;

    if (event.shiftKey) {
      return;
    }

    event.preventDefault();
    form.requestSubmit();
  });

  resizeMessageInput();

  function addMessage(sender, text, timestamp = new Date().toISOString()) {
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
      ${sender === "Tarvis" ? `
        <div class="tarvis-message-actions">
          <button type="button" class="tarvis-copy-button" aria-label="Copy answer">
            Copy answer
          </button>
        </div>
      ` : ""}
    `;

    const textElement = message.querySelector(".message-text");

    if (sender === "Tarvis") {
      textElement.innerHTML = marked.parse(text);

      const copyButton = message.querySelector(".tarvis-copy-button");

      copyButton.addEventListener("click", async () => {
        const answer = textElement.innerText || textElement.textContent || "";

        try {
          await navigator.clipboard.writeText(answer);
          copyButton.textContent = "Copied";
          setTimeout(() => {
            copyButton.textContent = "Copy answer";
          }, 1500);
        } catch (error) {
          console.error("Copy answer failed:", error);
          copyButton.textContent = "Copy failed";
          setTimeout(() => {
            copyButton.textContent = "Copy answer";
          }, 1500);
        }
      });
    } else {
      textElement.textContent = text;
    }

    addChatTimestamp(message, timestamp);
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
    input.style.height = "auto";
    input.disabled = true;

    const tarvisMessage = addMessage("Tarvis", "Thinking...");
    const tarvisCopyButton = tarvisMessage.querySelector(".tarvis-copy-button");
    if (tarvisCopyButton) tarvisCopyButton.style.display = "none";

    activeChatAbortController = new AbortController();
    setCodyStopVisible(true);
    startCodyLiveStatus();
    const textElement = tarvisMessage.querySelector(".message-text");
    const tarvisMessageTime = tarvisMessage.querySelector(".message-time");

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
        signal: activeChatAbortController.signal,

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

      if (error.name === "AbortError") {
        textElement.textContent = "Tarvis stopped.";
        return;
      }

      console.error("Tarvis streaming error:", error);

      if (fullResponse) {
        textElement.innerHTML = marked.parse(fullResponse);
      } else {
        textElement.textContent =
          "I couldn't connect to the Tarvis server.";
      }

    } finally {
      if (tarvisCopyButton) {
        tarvisCopyButton.style.display = fullResponse ? "inline-flex" : "none";
      }
      if (tarvisMessageTime) {
        tarvisMessageTime.textContent = formatChatTimestamp(new Date().toISOString());
      }

      activeChatAbortController = null;
      setCodyStopVisible(false);
      stopCodyLiveStatus();
      input.disabled = false;
      input.focus();
    }
  });
}


// --------------------------------------------------
// Gate control
// --------------------------------------------------

const gateOpenButton =
  document.getElementById("gate-open-button");

const gateCloseButton =
  document.getElementById("gate-close-button");

const partialGateButton =
  document.getElementById("partial-gate-button");

const gateStatus =
  document.getElementById("gate-status-text");

const gateSafetyOnButton = document.getElementById("gate-safety-on");
const gateSafetyOffButton = document.getElementById("gate-safety-off");
const gateSafetyStatus = document.getElementById("gate-safety-status");
const gateSafetyStatusText = document.getElementById("gate-safety-status-text");
let gateSafetyEnabled = false;
let gateSafetyRequestPending = false;

function renderGateSafetyStatus(enabled, available = true) {
  gateSafetyEnabled = Boolean(enabled);
  if (gateSafetyStatus) {
    gateSafetyStatus.classList.remove("is-closed", "is-open", "is-moving", "is-unavailable");
    gateSafetyStatus.classList.add(!available ? "is-unavailable" : enabled ? "is-closed" : "is-unavailable");
  }
  if (gateSafetyStatusText) {
    gateSafetyStatusText.textContent = !available
      ? "Safety setting unavailable"
      : enabled
        ? "15-minute auto-close ON"
        : "15-minute auto-close OFF";
  }
  if (gateSafetyOnButton) gateSafetyOnButton.disabled = gateSafetyRequestPending || !available || enabled;
  if (gateSafetyOffButton) gateSafetyOffButton.disabled = gateSafetyRequestPending || !available || !enabled;
}

async function updateGateSafetyStatus() {
  try {
    const user = auth.currentUser;
    if (!user) return;
    const token = await user.getIdToken();
    const response = await fetch(`${API_BASE_URL}/remote/gate/safety-close`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not read gate safety setting.");
    renderGateSafetyStatus(data.enabled, true);
  } catch (error) {
    console.error("Gate safety setting error:", error);
    renderGateSafetyStatus(false, false);
  }
}

async function setGateSafetyEnabled(enabled) {
  if (gateSafetyRequestPending) return;
  const user = auth.currentUser;
  if (!user) {
    showTarvisToast("Please sign in to change gate safety.");
    return;
  }
  gateSafetyRequestPending = true;
  if (gateSafetyOnButton) gateSafetyOnButton.disabled = true;
  if (gateSafetyOffButton) gateSafetyOffButton.disabled = true;
  try {
    const token = await user.getIdToken();
    const response = await fetch(`${API_BASE_URL}/remote/gate/safety-close`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ enabled })
    });
    const data = await response.json();
    if (!response.ok || !data.success) throw new Error(data.error || "Could not change gate safety setting.");
    renderGateSafetyStatus(data.enabled, true);
    showTarvisToast(enabled
      ? "15-minute gate safety close enabled."
      : "15-minute gate safety close disabled.");
  } catch (error) {
    console.error("Gate safety setting update failed:", error);
    showTarvisToast(error.message || "Could not change gate safety setting.");
    await updateGateSafetyStatus();
  } finally {
    gateSafetyRequestPending = false;
    if (gateSafetyOnButton) gateSafetyOnButton.disabled = gateSafetyEnabled;
    if (gateSafetyOffButton) gateSafetyOffButton.disabled = !gateSafetyEnabled;
  }
}

gateSafetyOnButton?.addEventListener("click", () => setGateSafetyEnabled(true));
gateSafetyOffButton?.addEventListener("click", () => setGateSafetyEnabled(false));

const gateAutoCloseModal = document.getElementById("gate-auto-close-modal");
const gateAutoCloseYes = document.getElementById("gate-auto-close-yes");
const gateAutoCloseNo = document.getElementById("gate-auto-close-no");
const gateTimerDigitValues = Array.from(document.querySelectorAll("[data-digit]"));
const gateClosingCountdown = document.getElementById("gate-closing-countdown");
let selectedGateCloseSeconds = 60;
let gateAutoCloseAt = null;
let gateSafetyCloseAt = null;
let gateCountdownInterval = null;
const tarvisToast = document.getElementById("tarvis-toast");
let gateAutoCloseResolver = null;
let tarvisToastTimer = null;

function showTarvisToast(message, duration = 3500) {
  if (!tarvisToast) return;
  tarvisToast.textContent = message;
  tarvisToast.classList.add("is-visible");
  if (tarvisToastTimer) clearTimeout(tarvisToastTimer);
  tarvisToastTimer = setTimeout(() => {
    tarvisToast.classList.remove("is-visible");
  }, duration);
}

function renderGateTimerDigits() {
  const digits = String(selectedGateCloseSeconds).padStart(3, "0");
  gateTimerDigitValues.forEach((element) => {
    const place = Number(element.dataset.digit);
    const index = place === 100 ? 0 : place === 10 ? 1 : 2;
    element.textContent = digits[index];
  });
}

function formatGateSeconds(seconds) {
  const safeSeconds = Math.max(0, Math.ceil(seconds));
  return `${safeSeconds} sec`;
}

function renderGateClosingCountdown() {
  if (!gateClosingCountdown) return;
  if (gateCurrentStatus !== "open") {
    gateClosingCountdown.textContent = "";
    gateClosingCountdown.style.display = "none";
    return;
  }
  gateClosingCountdown.style.display = "";
  const cancelButton = document.getElementById("gate-cancel-auto-close");
  if (cancelButton) {
    cancelButton.style.display = gateAutoCloseAt ? "" : "none";
    cancelButton.disabled = gateCancelAutoClosePending || !gateAutoCloseAt;
  }
  const deadlines = [gateAutoCloseAt, gateSafetyCloseAt]
    .filter(Boolean)
    .map((value) => Date.parse(value))
    .filter(Number.isFinite);
  if (!deadlines.length) {
    gateClosingCountdown.textContent = "No closing timer set";
    return;
  }
  const remaining = Math.max(0, (Math.min(...deadlines) - Date.now()) / 1000);
  gateClosingCountdown.textContent = `Gate closes in: ${formatGateSeconds(remaining)}`;
}

const gateCancelAutoCloseButton = document.getElementById("gate-cancel-auto-close");
let gateCancelAutoClosePending = false;

async function cancelGateAutoClose() {
  if (gateCancelAutoClosePending) return;
  const user = auth.currentUser;
  if (!user) {
    showTarvisToast("Please sign in to cancel automatic closing.");
    return;
  }
  gateCancelAutoClosePending = true;
  if (gateCancelAutoCloseButton) gateCancelAutoCloseButton.disabled = true;
  try {
    const token = await user.getIdToken();
    const response = await fetch(`${API_BASE_URL}/remote/gate/auto-close/cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` }
    });
    const data = await response.json();
    if (!response.ok || !data.success) {
      throw new Error(data.error || "Could not cancel automatic gate closing.");
    }
    gateAutoCloseAt = null;
    renderGateClosingCountdown();
    showTarvisToast(data.cancelled
      ? "Automatic gate closing cancelled. The gate will remain open until you close it manually or set another timer."
      : "No automatic gate-closing timer was active.");
  } catch (error) {
    console.error("Cancel gate auto-close failed:", error);
    showTarvisToast(error.message || "Could not cancel automatic gate closing.");
  } finally {
    gateCancelAutoClosePending = false;
    renderGateClosingCountdown();
    if (gateCancelAutoCloseButton) {
      gateCancelAutoCloseButton.disabled = !gateAutoCloseAt;
    }
  }
}

gateCancelAutoCloseButton?.addEventListener("click", cancelGateAutoClose);

function closeGateAutoClosePrompt(answer) {
  if (gateAutoCloseModal) gateAutoCloseModal.style.display = "none";
  const resolver = gateAutoCloseResolver;
  gateAutoCloseResolver = null;
  if (resolver) resolver(answer ? selectedGateCloseSeconds : false);
}

function showGateAutoClosePrompt() {
  return new Promise((resolve) => {
    gateAutoCloseResolver = resolve;
    if (!gateAutoCloseModal) {
      resolve(false);
      return;
    }
    selectedGateCloseSeconds = 60;
    renderGateTimerDigits();
    gateAutoCloseModal.style.display = "flex";
    gateAutoCloseYes?.focus();
  });
}

gateAutoCloseYes?.addEventListener("click", () => closeGateAutoClosePrompt(true));
gateAutoCloseModal?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-step]");
  if (!button) return;
  const step = Number(button.dataset.step);
  const digits = String(selectedGateCloseSeconds).padStart(3, "0").split("");
  const index = Math.abs(step) === 100 ? 0 : Math.abs(step) === 10 ? 1 : 2;
  const currentDigit = Number(digits[index]);
  digits[index] = String((currentDigit + (step > 0 ? 1 : 9)) % 10);
  const nextSeconds = Number(digits.join(""));
  if (nextSeconds > 0) selectedGateCloseSeconds = nextSeconds;
  renderGateTimerDigits();
});
renderGateTimerDigits();
if (!gateCountdownInterval) gateCountdownInterval = setInterval(renderGateClosingCountdown, 1000);
gateAutoCloseNo?.addEventListener("click", () => closeGateAutoClosePrompt(false));
gateAutoCloseModal?.addEventListener("click", (event) => {
  if (event.target === gateAutoCloseModal) closeGateAutoClosePrompt(false);
});

let gateCommandTimeout = null;
let gateCommandUnsubscribe = null;
let gateCommandPending = false;
let gateCommandLockUntil = 0;
let gateCommandLockTimer = null;
let gateCurrentStatus = null;

function isGateCommandLocked() {
  return gateCommandPending || Date.now() < gateCommandLockUntil;
}

function updateGateControlButtons() {
  if (!gateOpenButton || !gateCloseButton || !partialGateButton) {
    return;
  }

  const commandLocked = isGateCommandLocked();

  gateOpenButton.disabled = commandLocked || gateCurrentStatus === "open";
  gateCloseButton.disabled = commandLocked || gateCurrentStatus === "closed";
  partialGateButton.disabled = commandLocked;
}

function startGateCommandLock(action) {
  const lockDuration = action === "partial" ? 9000 : 20000;

  gateCommandLockUntil = Date.now() + lockDuration;

  if (gateCommandLockTimer) {
    clearTimeout(gateCommandLockTimer);
  }

  gateCommandLockTimer = setTimeout(() => {
    gateCommandLockUntil = 0;
    gateCommandLockTimer = null;
    updateGateControlButtons();
    updateDashboardGateStatus();
  }, lockDuration + 50);

  updateGateControlButtons();
}

function setGateStatusDisplay(status) {
  gateCurrentStatus = status;
  renderGateClosingCountdown();

  if (gateStatus && !isGateCommandLocked()) {
    if (status === "open") {
      gateStatus.textContent = "Gate is OPEN.";
    } else if (status === "closed") {
      gateStatus.textContent = "Gate is CLOSED.";
    } else {
      gateStatus.textContent = "Gate status unavailable.";
    }
  }

  const container = document.getElementById("gate-status");

  if (!container) {
    return;
  }

  container.classList.remove(
    "is-open",
    "is-closed",
    "is-moving",
    "is-unavailable"
  );

  if (isGateCommandLocked()) {
    container.classList.add("is-moving");
  } else if (status === "open") {
    container.classList.add("is-open");
  } else if (status === "closed") {
    container.classList.add("is-closed");
  } else {
    container.classList.add("is-unavailable");
  }

  updateGateControlButtons();
}

async function sendGateCommand(action) {
  if (!gateOpenButton || !gateCloseButton || !partialGateButton || !gateStatus) {
    return;
  }

  if (isGateCommandLocked()) {
    return;
  }

  const user = auth.currentUser;

  if (!user) {
    gateStatus.textContent = "Not signed in.";
    return;
  }

  const endpoint =
    action === "partial"
      ? `${API_BASE_URL}/remote/gate/partial`
      : `${API_BASE_URL}/remote/gate`;

  gateCommandPending = true;
  updateGateControlButtons();

  gateStatus.textContent =
    action === "open"
      ? "Opening gate..."
      : action === "close"
        ? "Closing gate..."
        : "Opening gate partially...";

  try {
    const token = await user.getIdToken();

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${token}`,
        "Content-Type": "application/json"
      }
    });

    const data = await response.json();

    if (!response.ok || !data.success || !data.commandId) {
      throw new Error(data.error || "Gate command failed.");
    }

    const commandId = data.commandId;

    gateCommandPending = false;
    startGateCommandLock(action);

    if (action === "open" || action === "partial") {
      const closeTimerSeconds = await showGateAutoClosePrompt();
      const shouldScheduleClose = Number.isInteger(closeTimerSeconds) && closeTimerSeconds >= 1;

      showTarvisToast(
        shouldScheduleClose
          ? `Gate ${action === "partial" ? "partially opening" : "opening"}! It will close automatically in ${formatGateSeconds(closeTimerSeconds)}.`
          : action === "partial" ? "Gate partially opening! No closing timer set." : "Gate opening! No closing timer set."
      );

      if (shouldScheduleClose) {
        try {
          const scheduleResponse = await fetch(
            `${API_BASE_URL}/remote/gate/auto-close`,
            {
              method: "POST",
              headers: {
                "Authorization": `Bearer ${token}`,
                "Content-Type": "application/json"
              },
              body: JSON.stringify({ delaySeconds: closeTimerSeconds })
            }
          );

          const scheduleData = await scheduleResponse.json();

          if (!scheduleResponse.ok || !scheduleData.success) {
            throw new Error(scheduleData.error || "Could not schedule automatic gate closing.");
          }

          gateAutoCloseAt = scheduleData.autoCloseAt || new Date(Date.now() + closeTimerSeconds * 1000).toISOString();
          renderGateClosingCountdown();
          showTarvisToast(`Automatic closing scheduled in ${formatGateSeconds(closeTimerSeconds)}.`, 4500);
        } catch (scheduleError) {
          console.error("Gate auto-close scheduling error:", scheduleError);
          showTarvisToast("Gate opening! Automatic closing could not be scheduled.", 5000);
        }
      }
    } else if (action === "close") {
      showTarvisToast("Gate closing!");
    } else {
      showTarvisToast("Gate opening!");
    }

    gateStatus.textContent =
      action === "open"
        ? "Open command queued. Waiting for HAL..."
        : action === "close"
          ? "Close command queued. Waiting for HAL..."
          : "Partial-open command queued. Waiting for HAL...";

    const commandRef =
      db.collection("commands").doc(commandId);

    gateCommandUnsubscribe = commandRef.onSnapshot(
      (snapshot) => {
        if (!snapshot.exists) {
          return;
        }

        const command = snapshot.data();

        if (command.status === "processing") {
          gateStatus.textContent =
            action === "open"
              ? "Opening gate..."
              : action === "close"
                ? "Closing gate..."
                : "Opening gate partially...";
        }

        if (command.status === "completed") {
          gateStatus.textContent = "Command completed.";
          cleanupGateCommand();
          updateDashboardGateStatus();
        }

        if (command.status === "failed") {
          gateStatus.textContent = "Command failed.";
          cleanupGateCommand();
        }
      },
      (error) => {
        console.error(
          "Gate status listener error:",
          error
        );

        gateStatus.textContent =
          "Command sent. Status unavailable.";

        cleanupGateCommand();
      }
    );

    gateCommandTimeout = setTimeout(() => {
      gateStatus.textContent =
        "Command sent. Status unavailable.";

      cleanupGateCommand();
    }, 30000);

  } catch (error) {
    console.error(
      "Gate command error:",
      error
    );

    gateCommandPending = false;
    gateStatus.textContent =
      error.message ||
      "Gate command failed.";

    cleanupGateCommand();
  }
}

function cleanupGateCommand() {
  if (gateCommandUnsubscribe) {
    gateCommandUnsubscribe();
    gateCommandUnsubscribe = null;
  }

  if (gateCommandTimeout) {
    clearTimeout(gateCommandTimeout);
    gateCommandTimeout = null;
  }

  gateCommandPending = false;
  updateGateControlButtons();
}

if (
  gateOpenButton &&
  gateCloseButton &&
  partialGateButton &&
  gateStatus
) {
  gateOpenButton.addEventListener(
    "click",
    () => {
      sendGateCommand("open");
    }
  );

  gateCloseButton.addEventListener(
    "click",
    () => {
      sendGateCommand("close");
    }
  );

  partialGateButton.addEventListener(
    "click",
    () => {
      sendGateCommand("partial");
    }
  );

  updateGateControlButtons();
}

/* ===== DASHBOARD STATUS ===== */

const dashboardGateStatus = document.getElementById("dashboard-gate-status");
const dashboardLightStatus = document.getElementById("dashboard-light-status");

function renderDashboardStatus(element, text, state) {
  if (!element) return;

  element.classList.remove(
    "is-on", "is-off", "is-open", "is-closed", "is-unavailable"
  );

  const dot = element.querySelector(".status-dot");
  if (dot) {
    dot.classList.remove(
      "is-on", "is-off", "is-open", "is-closed", "is-unavailable"
    );
    dot.classList.add(state);
  }

  Array.from(element.childNodes)
    .filter((node) => node.nodeType === Node.TEXT_NODE)
    .forEach((node) => node.remove());

  element.appendChild(document.createTextNode(text));
  element.classList.add(state);
}

async function updateDashboardGateStatus() {
  if (!dashboardGateStatus) return;

  try {
    const user = auth.currentUser;
    if (!user) return;

    const idToken = await user.getIdToken();

    const response = await fetch(`${API_BASE_URL}/remote/gate/status`, {
      method: "GET",
      headers: {
        "Authorization": `Bearer ${idToken}`
      }
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Could not read gate status.");
    }

    gateAutoCloseAt = data.status === "open" && data.autoCloseAt
      ? data.autoCloseAt
      : null;
    gateSafetyCloseAt = data.status === "open" && data.safetyCloseAt
      ? data.safetyCloseAt
      : null;
    if (data.status === "open") {
      renderDashboardStatus(dashboardGateStatus, "OPEN", "is-open");
      setGateStatusDisplay("open");
    } else if (data.status === "closed") {
      renderDashboardStatus(dashboardGateStatus, "CLOSED", "is-closed");
      setGateStatusDisplay("closed");
    } else {
      renderDashboardStatus(dashboardGateStatus, "Unknown", "is-unavailable");
      setGateStatusDisplay("unknown");
    }
  } catch (error) {
    console.error("Gate status error:", error);
    gateAutoCloseAt = null;
    gateSafetyCloseAt = null;
    renderGateClosingCountdown();
    renderDashboardStatus(
      dashboardGateStatus,
      "Unavailable",
      "is-unavailable"
    );
    setGateStatusDisplay("unknown");
  }
}

function renderDashboardLightStatus(isOn) {
  renderDashboardStatus(
    dashboardLightStatus,
    isOn ? "ON" : "OFF",
    isOn ? "is-on" : "is-off"
  );
}

/* ===== GARDEN LIGHTS ===== */

const lightStatus = document.getElementById("light-status");
const lightStatusText = document.getElementById("light-status-text");
const tarvisStatus = document.getElementById("tarvis-status");
const tarvisStatusText = document.getElementById("tarvis-status-text");

function renderTarvisStatus(online) {
  if (!tarvisStatus || !tarvisStatusText) return;
  tarvisStatus.classList.toggle("is-online", Boolean(online));
  tarvisStatus.classList.toggle("is-offline", !online);
  tarvisStatusText.textContent = online ? "online" : "offline";
}

async function updateTarvisStatus() {
  if (!tarvisStatus || !auth.currentUser) return;

  try {
    const token = await auth.currentUser.getIdToken();
    const response = await fetch(API_BASE_URL + "/status/tarvis", {
      headers: { "Authorization": "Bearer " + token }
    });
    const data = await response.json();
    const online =
      response.ok &&
      data.shadow === true &&
      data.ollama === true;
    renderTarvisStatus(online);
  } catch (error) {
    console.debug("Tarvis status unavailable:", error.message);
    renderTarvisStatus(false);
  }
}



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
      renderDashboardLightStatus(true);
    } else {
      lightStatusText.textContent = "OFF";
      lightStatus.classList.add("is-off");
      lightStatus.classList.remove("is-on");
      renderDashboardLightStatus(false);
    }
  } catch (error) {
    console.error("Light status error:", error);
    lightStatusText.textContent = "Unavailable";
    lightStatus.classList.remove("is-on", "is-off");
    renderDashboardStatus(
      dashboardLightStatus,
      "Unavailable",
      "is-unavailable"
    );
  }
}

const lightButtons = document.querySelectorAll(".light-button:not(.eve-button)");
const eveButtons = document.querySelectorAll(".eve-button");
const eveStatus = document.getElementById("eve-status");
const eveStatusText = document.getElementById("eve-status-text");
const dashboardEveStatus = document.getElementById("dashboard-eve-status");

function renderEveStatus(isOn) {
  if (eveStatus && eveStatusText) {
    eveStatus.classList.remove("is-on", "is-off");
    if (isOn === true) {
      eveStatus.classList.add("is-on");
      eveStatusText.textContent = "ON";
    } else if (isOn === false) {
      eveStatus.classList.add("is-off");
      eveStatusText.textContent = "OFF";
    } else {
      eveStatusText.textContent = "Unavailable";
    }
  }

  if (dashboardEveStatus) {
    renderDashboardStatus(
      dashboardEveStatus,
      isOn === true ? "ON" : isOn === false ? "OFF" : "Unavailable",
      isOn === true ? "is-on" : isOn === false ? "is-off" : "is-unavailable"
    );
  }
}

async function updateEveStatus() {
  try {
    const user = auth.currentUser;
    if (!user) return;
    const idToken = await user.getIdToken();
    const response = await fetch(API_BASE_URL + "/remote/eve/status", {
      method: "POST",
      headers: { "Authorization": "Bearer " + idToken }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not read Eve status.");
    renderEveStatus(data.isOn);
  } catch (error) {
    console.debug("Eve status unavailable:", error.message);
    renderEveStatus(null);
  }
}

async function sendEveCommand(action) {
  try {
    const user = auth.currentUser;
    if (!user) throw new Error("Not signed in.");
    const idToken = await user.getIdToken();
    const endpoint = action === "on"
      ? API_BASE_URL + "/remote/eve/on"
      : API_BASE_URL + "/remote/eve/off";
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Authorization": "Bearer " + idToken }
    });
    const data = await response.json();
    if (!response.ok || !data.success) throw new Error(data.error || "Eve command failed.");
    renderEveStatus(action === "on");
  } catch (error) {
    console.error("Eve command error:", error);
    if (eveStatusText) eveStatusText.textContent = error.message || "Unavailable";
  }
}

eveButtons.forEach((button) => {
  button.addEventListener("click", () => {
    const action = button.dataset.action;
    if (action === "on" || action === "off") sendEveCommand(action);
  });
});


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

/* ===== SHADOW AWAKE CONTROL ===== */

const shadowAwakeButton = document.getElementById("shadow-awake-button");
const shadowAwakeLabel = document.getElementById("shadow-awake-label");
const shadowAwakeStatus = document.getElementById("shadow-awake-status");

function renderShadowAwake(active, supported = true) {
  if (!shadowAwakeButton || !shadowAwakeLabel || !shadowAwakeStatus) return;
  shadowAwakeButton.classList.toggle("is-active", Boolean(active));
  shadowAwakeStatus.classList.toggle("is-active", Boolean(active));
  if (!supported) {
    shadowAwakeLabel.textContent = "Unavailable";
    shadowAwakeStatus.textContent = "Shadow worker unavailable";
    shadowAwakeButton.disabled = true;
    return;
  }
  shadowAwakeButton.disabled = false;
  shadowAwakeLabel.textContent = active ? "Awake" : "Keep Awake";
  shadowAwakeStatus.textContent = active ? "Windows sleep prevented" : "Normal idle behavior";
}

async function updateShadowAwakeStatus() {
  if (!shadowAwakeButton) return;
  try {
    const user = auth.currentUser;
    if (!user) return;
    const idToken = await user.getIdToken();
    const response = await fetch(`${API_BASE_URL}/remote/shadow/awake`, {
      method: "GET",
      headers: { "Authorization": `Bearer ${idToken}` }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not read Shadow awake status.");
    renderShadowAwake(data.active, data.supported !== false);
  } catch (error) {
    console.error("Shadow awake status error:", error);
    renderShadowAwake(false, false);
  }
}

async function setShadowAwake(active) {
  if (!shadowAwakeButton) return;
  try {
    shadowAwakeButton.disabled = true;
    const user = auth.currentUser;
    if (!user) throw new Error("Not signed in.");
    const idToken = await user.getIdToken();
    const response = await fetch(`${API_BASE_URL}/remote/shadow/awake`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${idToken}`
      },
      body: JSON.stringify({ active })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not change Shadow awake state.");
    renderShadowAwake(data.active, data.supported !== false);
  } catch (error) {
    console.error("Shadow awake control error:", error);
    shadowAwakeStatus.textContent = "Unavailable";
    shadowAwakeButton.disabled = false;
  }
}

if (shadowAwakeButton) {
  shadowAwakeButton.addEventListener("click", async () => {
    const active = shadowAwakeButton.classList.contains("is-active");
    await setShadowAwake(!active);
  });
}

/* ===== TARVIS NAVIGATION ===== */

const homeNavButton = document.getElementById("home-nav-button");
const chatNavButton = document.getElementById("chat-nav-button");
const codyLogNavButton = document.getElementById("tarvis-log-nav-button");
const settingsNavButton = document.getElementById("settings-nav-button");
const signalEditNavButton = document.getElementById("signal-edit-nav-button");
const signalEditView = document.getElementById("signal-edit-view");
const notesView = document.getElementById("notes-view");
const notesNavButton = document.getElementById("notes-nav-button");
const settingsView = document.getElementById("settings-view");
const ownerDeploymentSection = document.getElementById("owner-deployment-section");
const physiokertDeploymentSection = document.getElementById("physiokert-deployment-section");
const csaladkonyvDeploymentSection = document.getElementById("csaladkonyv-deployment-section");
const ownerDevelopmentSection = document.getElementById("owner-development-section");
const developmentStatus = document.getElementById("development-status");
const developmentOutput = document.getElementById("development-output");
const developmentButtons = [
  document.getElementById("development-pull-button"),
  document.getElementById("development-restart-button"),
  document.getElementById("development-all-button"),
];
const deploymentStatus = document.getElementById("deployment-status");
const deploymentOutput = document.getElementById("deployment-output");
const deploymentButtons = [
  document.getElementById("deployment-pull-button"),
  document.getElementById("deployment-hosting-button"),
  document.getElementById("deployment-restart-button"),
  document.getElementById("deployment-all-button"),
];

const homeView = document.querySelector(".dashboard");
const chatView = document.getElementById("chat-view");
const codyLogView = document.getElementById("tarvis-log-view");
const codyLog = document.getElementById("tarvis-log");
const codyLogRefreshButton = document.getElementById("tarvis-log-refresh-button");
const codyLogCopyButton = document.getElementById("tarvis-log-copy-button");
const codyLogClearButton = document.getElementById("tarvis-log-clear-button");
let codyLogTimer = null;
let codyLogClearedAt = 0;

function readTarvisLogClearedAt() {
  try {
    return Number(window.sessionStorage.getItem("tarvis-tarvis-log-cleared-at") || 0);
  } catch (error) {
    console.warn("Tarvis log session storage unavailable:", error);
    return 0;
  }
}

function writeTarvisLogClearedAt(value) {
  try {
    window.sessionStorage.setItem("tarvis-tarvis-log-cleared-at", String(value));
  } catch (error) {
    console.warn("Tarvis log session storage unavailable:", error);
  }
}

function clearTarvisLogClearedAt() {
  try {
    window.sessionStorage.removeItem("tarvis-tarvis-log-cleared-at");
  } catch (error) {
    console.warn("Tarvis log session storage unavailable:", error);
  }
}

codyLogClearedAt = readTarvisLogClearedAt();
let codyLogViewCleared = false;
let codyLogPlainText = "";

function stopCodyLogPolling() {
  if (codyLogTimer) {
    clearInterval(codyLogTimer);
    codyLogTimer = null;
  }
}

function codyLogEventKind(event) {
  switch (event.type) {
    case "tool_failed":
    case "task_failed":
    case "baseline_capture_failed":
    case "repo_map_failed":
    case "verification_failed":
      return "error";
    case "tool_blocked":
      return "warning";
    case "tool_completed":
    case "task_completed":
    case "verification_passed":
    case "change_recorded":
      return "success";
    case "task_stopped":
    case "stop_requested":
      return "warning";
    default:
      return "info";
  }
}

function codyLogEventLabel(event) {
  const labels = {
    task_started: "TASK STARTED",
    task_resumed: "TASK RESUMED",
    plan_created: "PLAN CREATED",
    baseline_captured: "BASELINE CAPTURED",
    baseline_capture_failed: "BASELINE CAPTURE FAILED",
    repo_map_failed: "REPO MAP FAILED",
    step_started: "STEP",
    tool_started: "TOOL",
    tool_failed: "FAILED",
    tool_blocked: "BLOCKED",
    tool_completed: "SUCCESS",
    change_recorded: "CHANGE",
    verification_failed: "TEST FAILED",
    verification_passed: "TEST PASSED",
    review_completed: "REVIEW",
    task_completed: "COMPLETED",
    task_paused: "PAUSED",
    task_stopped: "STOPPED",
    stop_requested: "STOP REQUESTED",
    auto_continue: "AUTO CONTINUE",
  };
  return labels[event.type] || String(event.type || "EVENT").replace(/_/g, " ").toUpperCase();
}

function codyLogEventDetail(event) {
  const details = [];
  if (event.tool) details.push(event.tool);
  if (event.path) details.push(event.path);
  if (event.command) details.push(event.command);
  if (event.activity) details.push(event.activity);
  if (event.message && event.message !== event.activity) details.push(event.message);
  if (event.reason && event.reason !== event.message) details.push(event.reason);
  if (event.error && event.error !== event.message) details.push(event.error);
  if (event.step && event.type === "step_started") {
    details.unshift(event.maxSteps ? "Step " + event.step + " / " + event.maxSteps : "Step " + event.step);
  }
  return details.join(" · ");
}

function formatCodyLogEvent(event) {
  const time = event.at ? new Date(event.at).toLocaleTimeString() : "";
  const label = codyLogEventLabel(event);
  const detail = codyLogEventDetail(event);
  return (time + "  " + label + (detail ? "\n        " + detail : "")).trim();
}

function renderCodyLog(task) {
  if (!codyLog || !task) return;

  const events = (Array.isArray(task.events) ? task.events : [])
    .filter(event => {
      const eventTime = event.at ? new Date(event.at).getTime() : 0;
      return !codyLogClearedAt || eventTime > codyLogClearedAt;
    });

  const wasNearBottom =
    codyLog.scrollHeight - codyLog.scrollTop - codyLog.clientHeight < 80;

  codyLog.innerHTML = "";

  if (!events.length) {
    codyLogPlainText = "";
    codyLog.innerHTML = '<div class="tarvis-log-empty">No visible Tarvis activity. Persistent task history is still intact.</div>';
    return;
  }

  codyLogPlainText = events.map(formatCodyLogEvent).join("\n\n");

  events.forEach((event) => {
    const row = document.createElement("div");
    row.className = "tarvis-log-entry tarvis-log-" + (event.type || "event") + " is-" + codyLogEventKind(event);

    const time = document.createElement("div");
    time.className = "tarvis-log-time";
    time.textContent = event.at ? new Date(event.at).toLocaleTimeString() : "";

    const marker = document.createElement("div");
    marker.className = "tarvis-log-marker";
    marker.textContent =
      codyLogEventKind(event) === "error" ? "!" :
      codyLogEventKind(event) === "success" ? "✓" :
      codyLogEventKind(event) === "warning" ? "!" : "•";

    const body = document.createElement("div");
    body.className = "tarvis-log-body";

    const title = document.createElement("div");
    title.className = "tarvis-log-event-title";
    title.textContent = codyLogEventLabel(event);

    const detail = document.createElement("div");
    detail.className = "tarvis-log-event-detail";
    detail.textContent = codyLogEventDetail(event);

    body.appendChild(title);
    if (detail.textContent) body.appendChild(detail);
    row.appendChild(time);
    row.appendChild(marker);
    row.appendChild(body);
    codyLog.appendChild(row);
  });

  if (wasNearBottom || task.status === "running" || task.status === "stopping") {
    codyLog.scrollTop = codyLog.scrollHeight;
  }
}

async function loadCodyLog(forceRender = false) {
  if (!codyLog || !auth.currentUser) return;

  if (codyLogViewCleared && !forceRender) {
    return;
  }

  try {
    const token = await auth.currentUser.getIdToken();
    const response = await fetch(API_BASE_URL + "/agent/tasks", {
      headers: { "Authorization": "Bearer " + token }
    });
    const data = await response.json();

    if (!response.ok) throw new Error(data.error || "Could not load Tarvis tasks.");

    const tasks = Array.isArray(data.tasks) ? data.tasks : [];
    const task = tasks
      .slice()
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0] || null;

    if (!task) {
      codyLogPlainText = "";
      codyLog.innerHTML = '<div class="tarvis-log-empty">No Tarvis tasks have been recorded yet.</div>';
      return;
    }

    renderCodyLog(task);
  } catch (error) {
    console.error("Tarvis log error:", error);
    codyLog.innerHTML = '<div class="tarvis-log-empty">Tarvis activity is temporarily unavailable.</div>';
  }
}

function startCodyLogPolling() {
  stopCodyLogPolling();
  loadCodyLog();
  codyLogTimer = setInterval(() => loadCodyLog(false), 1500);
}

async function copyCodyLog() {
  if (!codyLogPlainText && !codyLogViewCleared) {
    await loadCodyLog(true);
  }

  if (!codyLogPlainText) {
    if (codyLogCopyButton) {
      const original = codyLogCopyButton.textContent;
      codyLogCopyButton.textContent = "Nothing to Copy";
      setTimeout(() => {
        codyLogCopyButton.textContent = original;
      }, 1200);
    }
    return;
  }

  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(codyLogPlainText);
    } else {
      const helper = document.createElement("textarea");
      helper.value = codyLogPlainText;
      helper.style.position = "fixed";
      helper.style.left = "-9999px";
      helper.style.top = "0";
      document.body.appendChild(helper);
      helper.focus();
      helper.select();
      const copied = document.execCommand("copy");
      helper.remove();
      if (!copied) throw new Error("Clipboard copy was blocked by the browser.");
    }

    const original = codyLogCopyButton.textContent;
    codyLogCopyButton.textContent = "Copied";
    setTimeout(() => {
      codyLogCopyButton.textContent = original;
    }, 1200);
  } catch (error) {
    console.error("Could not copy Tarvis log:", error);
    const original = codyLogCopyButton.textContent;
    codyLogCopyButton.textContent = "Copy Failed";
    setTimeout(() => {
      codyLogCopyButton.textContent = original;
    }, 1500);
  }
}

function clearCodyLogView() {
  codyLogClearedAt = Date.now();
  codyLogViewCleared = true;
  writeTarvisLogClearedAt(codyLogClearedAt);
  codyLogPlainText = "";
  if (codyLog) {
    codyLog.innerHTML = '<div class="tarvis-log-empty">Log cleared from this screen. Persistent Tarvis history was not deleted.</div>';
  }
}



function showHome() {
  stopCodyLogPolling();
  if (homeView) homeView.style.display = "block";
  if (chatView) chatView.style.display = "none";
  if (codyLogView) codyLogView.style.display = "none";
  if (settingsView) settingsView.style.display = "none";
  if (notesView) notesView.style.display = "none";
  if (signalEditView) signalEditView.style.display = "none";

  if (homeNavButton) homeNavButton.classList.add("active");
  if (chatNavButton) chatNavButton.classList.remove("active");
  if (codyLogNavButton) codyLogNavButton.classList.remove("active");
  if (settingsNavButton) settingsNavButton.classList.remove("active");
  if (notesNavButton) notesNavButton.classList.remove("active");
}

function showChat() {
  stopCodyLogPolling();
  if (homeView) homeView.style.display = "none";
  if (chatView) chatView.style.display = "flex";
  if (codyLogView) codyLogView.style.display = "none";
  if (settingsView) settingsView.style.display = "none";
  if (notesView) notesView.style.display = "none";
  if (signalEditView) signalEditView.style.display = "none";

  if (homeNavButton) homeNavButton.classList.remove("active");
  if (chatNavButton) chatNavButton.classList.add("active");
  if (codyLogNavButton) codyLogNavButton.classList.remove("active");
  if (settingsNavButton) settingsNavButton.classList.remove("active");
  if (notesNavButton) notesNavButton.classList.remove("active");

  const messageInput = document.getElementById("message-input");
  if (messageInput) messageInput.focus();

  // The chat view was hidden before this function ran. Scroll only
  // after it is visible so the browser can calculate the real viewport.
  requestAnimationFrame(() => {
    scrollChatToBottom();
    requestAnimationFrame(() => {
      scrollChatToBottom();
    });
  });
}

function showCodyLog() {
  if (homeView) homeView.style.display = "none";
  if (chatView) chatView.style.display = "none";
  if (codyLogView) codyLogView.style.display = "flex";
  if (settingsView) settingsView.style.display = "none";
  if (notesView) notesView.style.display = "none";
  if (signalEditView) signalEditView.style.display = "none";

  if (homeNavButton) homeNavButton.classList.remove("active");
  if (chatNavButton) chatNavButton.classList.remove("active");
  if (codyLogNavButton) codyLogNavButton.classList.add("active");
  if (notesNavButton) notesNavButton.classList.remove("active");
  if (settingsNavButton) settingsNavButton.classList.remove("active");

  startCodyLogPolling();
}

if (homeNavButton) {
  homeNavButton.addEventListener("click", showHome);
}

if (chatNavButton) {
  chatNavButton.addEventListener("click", showChat);
}

if (codyLogNavButton) {
  codyLogNavButton.addEventListener("click", showCodyLog);
}

if (codyLogRefreshButton) {
  codyLogRefreshButton.addEventListener("click", () => {
    codyLogViewCleared = false;
    codyLogClearedAt = 0;
    clearTarvisLogClearedAt();
    loadCodyLog(true);
  });
}

if (codyLogCopyButton) {
  codyLogCopyButton.addEventListener("click", copyCodyLog);
}

if (codyLogClearButton) {
  codyLogClearButton.addEventListener("click", clearCodyLogView);
}


function showSignalEdit() {
  stopCodyLogPolling();
  if (homeView) homeView.style.display = "none";
  if (chatView) chatView.style.display = "none";
  if (codyLogView) codyLogView.style.display = "none";
  if (settingsView) settingsView.style.display = "none";
  if (notesView) notesView.style.display = "none";
  if (signalEditView) signalEditView.style.display = "block";

  if (homeNavButton) homeNavButton.classList.remove("active");
  if (chatNavButton) chatNavButton.classList.remove("active");
  if (codyLogNavButton) codyLogNavButton.classList.remove("active");
  if (settingsNavButton) settingsNavButton.classList.remove("active");
  if (notesNavButton) notesNavButton.classList.remove("active");
  if (signalEditNavButton) signalEditNavButton.classList.add("active");
}

if (signalEditNavButton) {
  signalEditNavButton.addEventListener("click", showSignalEdit);
}

function showSettings() {
  stopCodyLogPolling();
  if (homeView) homeView.style.display = "none";
  if (chatView) chatView.style.display = "none";
  if (codyLogView) codyLogView.style.display = "none";
  if (settingsView) settingsView.style.display = "flex";
  if (notesView) notesView.style.display = "none";
  if (signalEditView) signalEditView.style.display = "none";

  if (homeNavButton) homeNavButton.classList.remove("active");
  if (chatNavButton) chatNavButton.classList.remove("active");
  if (codyLogNavButton) codyLogNavButton.classList.remove("active");
  if (settingsNavButton) settingsNavButton.classList.add("active");
  if (notesNavButton) notesNavButton.classList.remove("active");

  updateDeploymentStatus();
  updatePhysiokertDeploymentStatus();
}

if (settingsNavButton) {
  settingsNavButton.addEventListener("click", showSettings);
}

function setDeploymentBusy(busy) {
  deploymentButtons.forEach((button) => {
    if (button) button.disabled = busy;
  });
}

function renderDeploymentStatus(data) {
  if (!deploymentStatus) return;

  const state = String(data?.state || "idle").toUpperCase();
  deploymentStatus.textContent = state === "RUNNING"
    ? "Deployment in progress..."
    : state === "COMPLETED"
      ? "Last deployment completed successfully."
      : state === "FAILED"
        ? "Last deployment failed."
        : "Ready for deployment.";

  if (deploymentOutput) {
    if (Array.isArray(data?.results)) {
      deploymentOutput.textContent = data.results
        .map(item => "[" + String(item.action || "").toUpperCase() + "]" + (item.build ? " · build " + String(item.build) : "") + "\\n" + String(item.output || ""))
        .join("\\n\\n");
    } else if (data?.error) {
      deploymentOutput.textContent = String(data.error);
    } else {
      deploymentOutput.textContent = "";
    }
  }
}

async function updateDeploymentStatus() {
  if (!ownerDeploymentSection || !tarvisPermissions?.owner || !auth.currentUser) return;

  try {
    const token = await auth.currentUser.getIdToken();
    const response = await fetch(API_BASE_URL + "/admin/deploy/status", {
      headers: { "Authorization": "Bearer " + token }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not read deployment status.");
    renderDeploymentStatus(data);
    setDeploymentBusy(data.state === "running");
  } catch (error) {
    console.error("Deployment status error:", error);
    if (deploymentStatus) deploymentStatus.textContent = "Deployment controls unavailable.";
  }
}

async function runDeploymentAction(action) {
  if (!auth.currentUser || !tarvisPermissions?.owner) return;

  try {
    setDeploymentBusy(true);
    if (deploymentStatus) deploymentStatus.textContent = "Starting " + action + "...";
    if (deploymentOutput) deploymentOutput.textContent = "";

    const token = await auth.currentUser.getIdToken();
    const response = await fetch(API_BASE_URL + "/admin/deploy", {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ action })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not start deployment.");

    if (deploymentStatus) deploymentStatus.textContent = data.message || "Deployment started.";

    for (let attempt = 0; attempt < 360; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      try {
        const statusToken = await auth.currentUser.getIdToken(true);
        const statusResponse = await fetch(API_BASE_URL + "/admin/deploy/status", {
          headers: { "Authorization": "Bearer " + statusToken }
        });
        if (!statusResponse.ok) continue;
        const status = await statusResponse.json();
        renderDeploymentStatus(status);
        if (status.state === "completed" || status.state === "failed") {
          break;
        }
      } catch (pollError) {
        console.warn("Deployment status polling:", pollError);
      }
    }
  } catch (error) {
    console.error("Deployment error:", error);
    if (deploymentStatus) deploymentStatus.textContent = "Deployment failed: " + error.message;
  } finally {
    setDeploymentBusy(false);
    updateDeploymentStatus();
  }
}

if (deploymentButtons[0]) deploymentButtons[0].addEventListener("click", () => runDeploymentAction("pull"));
if (deploymentButtons[1]) deploymentButtons[1].addEventListener("click", () => runDeploymentAction("hosting"));
if (deploymentButtons[2]) deploymentButtons[2].addEventListener("click", () => {
  if (window.confirm("Restart the Tarvis worker on Berry now?")) {
    runDeploymentAction("restart");
  }
});
if (deploymentButtons[3]) deploymentButtons[3].addEventListener("click", () => {
  if (window.confirm("Pull main, deploy the Tarvis website, update Project Signal, and restart both services on Berry now?")) {
    runDeploymentAction("all");
  }
});

const physiokertDeploymentStatus = document.getElementById("physiokert-deployment-status");
const physiokertDeploymentOutput = document.getElementById("physiokert-deployment-output");
const physiokertDeployButton = document.getElementById("physiokert-deploy-button");
const physiokertDeploymentRefreshButton = document.getElementById("physiokert-deployment-refresh-button");
const physiokertDeploymentRunLink = document.getElementById("physiokert-deployment-run-link");

function setPhysiokertDeploymentBusy(busy) {
  if (physiokertDeployButton) physiokertDeployButton.disabled = busy;
  if (physiokertDeploymentRefreshButton) physiokertDeploymentRefreshButton.disabled = busy;
}

function renderPhysiokertDeploymentStatus(data) {
  if (!physiokertDeploymentStatus) return;

  const state = String(data?.state || "idle").toLowerCase();
  physiokertDeploymentStatus.textContent =
    data?.message ||
    (state === "running" ? "Physiokert deployment is running on GitHub." :
      state === "completed" ? "Physiokert was deployed successfully." :
      state === "failed" ? "Physiokert deployment failed." : "Ready for deployment.");

  if (physiokertDeploymentOutput) {
    const details = [];
    if (data?.runNumber) details.push("GitHub Actions run #" + data.runNumber);
    if (data?.branch) details.push("Branch: " + data.branch);
    if (data?.commit) details.push("Commit: " + data.commit);
    if (data?.conclusion) details.push("Result: " + data.conclusion);
    if (data?.createdAt) details.push("Started: " + new Date(data.createdAt).toLocaleString());
    physiokertDeploymentOutput.textContent = details.join("\n");
  }

  if (physiokertDeploymentRunLink) {
    if (data?.runUrl) {
      physiokertDeploymentRunLink.href = data.runUrl;
      physiokertDeploymentRunLink.style.display = "inline-block";
    } else {
      physiokertDeploymentRunLink.style.display = "none";
      physiokertDeploymentRunLink.removeAttribute("href");
    }
  }

  setPhysiokertDeploymentBusy(state === "running");
}

async function updatePhysiokertDeploymentStatus() {
  if (!physiokertDeploymentSection || !tarvisPermissions?.owner || !auth.currentUser) return;

  try {
    const token = await auth.currentUser.getIdToken();
    const response = await fetch(API_BASE_URL + "/admin/physiokert/deploy/status", {
      headers: { "Authorization": "Bearer " + token },
      cache: "no-store"
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not read Physiokert deployment status.");
    renderPhysiokertDeploymentStatus(data);
    return data;
  } catch (error) {
    console.error("Physiokert deployment status error:", error);
    if (physiokertDeploymentStatus) {
      physiokertDeploymentStatus.textContent = "Remote deployment unavailable: " + error.message;
    }
    setPhysiokertDeploymentBusy(false);
    return null;
  }
}

async function runPhysiokertDeployment() {
  if (!auth.currentUser || !tarvisPermissions?.owner) return;

  if (!window.confirm("Build and publish the latest Physiokert main branch to its live Firebase Hosting project?")) {
    return;
  }

  try {
    setPhysiokertDeploymentBusy(true);
    if (physiokertDeploymentStatus) {
      physiokertDeploymentStatus.textContent = "Sending deployment request to GitHub...";
    }
    if (physiokertDeploymentOutput) physiokertDeploymentOutput.textContent = "";

    const token = await auth.currentUser.getIdToken();
    const response = await fetch(API_BASE_URL + "/admin/physiokert/deploy", {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({})
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not start Physiokert deployment.");

    if (physiokertDeploymentStatus) {
      physiokertDeploymentStatus.textContent = data.message || "Deployment queued on GitHub.";
    }

    for (let attempt = 0; attempt < 90; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 3000));
      const status = await updatePhysiokertDeploymentStatus();
      if (!status || ["completed", "failed"].includes(status.state)) break;
    }
  } catch (error) {
    console.error("Physiokert deployment error:", error);
    if (physiokertDeploymentStatus) {
      physiokertDeploymentStatus.textContent = "Deployment could not be started: " + error.message;
    }
    setPhysiokertDeploymentBusy(false);
  } finally {
    await updatePhysiokertDeploymentStatus();
  }
}

if (physiokertDeployButton) {
  physiokertDeployButton.addEventListener("click", runPhysiokertDeployment);
}
if (physiokertDeploymentRefreshButton) {
  physiokertDeploymentRefreshButton.addEventListener("click", updatePhysiokertDeploymentStatus);
}

const csaladkonyvDeploymentStatus = document.getElementById("csaladkonyv-deployment-status");
const csaladkonyvDeploymentOutput = document.getElementById("csaladkonyv-deployment-output");
const csaladkonyvDeployButton = document.getElementById("csaladkonyv-deploy-button");
const csaladkonyvDeploymentRefreshButton = document.getElementById("csaladkonyv-deployment-refresh-button");
const csaladkonyvDeploymentRunLink = document.getElementById("csaladkonyv-deployment-run-link");

function setCsaladkonyvDeploymentBusy(busy) {
  if (csaladkonyvDeployButton) csaladkonyvDeployButton.disabled = busy;
  if (csaladkonyvDeploymentRefreshButton) csaladkonyvDeploymentRefreshButton.disabled = busy;
}

function renderCsaladkonyvDeploymentStatus(data) {
  if (!csaladkonyvDeploymentStatus) return;

  const state = String(data?.state || "idle").toLowerCase();
  csaladkonyvDeploymentStatus.textContent =
    data?.message ||
    (state === "running" ? "Csaladkonyv deployment is running on GitHub." :
      state === "completed" ? "Csaladkonyv was deployed successfully." :
      state === "failed" ? "Csaladkonyv deployment failed." : "Ready for deployment.");

  if (csaladkonyvDeploymentOutput) {
    const details = [];
    if (data?.runNumber) details.push("GitHub Actions run #" + data.runNumber);
    if (data?.branch) details.push("Branch: " + data.branch);
    if (data?.commit) details.push("Commit: " + data.commit);
    if (data?.conclusion) details.push("Result: " + data.conclusion);
    if (data?.createdAt) details.push("Started: " + new Date(data.createdAt).toLocaleString());
    csaladkonyvDeploymentOutput.textContent = details.join("\n");
  }

  if (csaladkonyvDeploymentRunLink) {
    if (data?.runUrl) {
      csaladkonyvDeploymentRunLink.href = data.runUrl;
      csaladkonyvDeploymentRunLink.style.display = "inline-block";
    } else {
      csaladkonyvDeploymentRunLink.style.display = "none";
      csaladkonyvDeploymentRunLink.removeAttribute("href");
    }
  }

  setCsaladkonyvDeploymentBusy(state === "running");
}

async function updateCsaladkonyvDeploymentStatus() {
  if (!csaladkonyvDeploymentSection || !tarvisPermissions?.owner || !auth.currentUser) return;

  try {
    const token = await auth.currentUser.getIdToken();
    const response = await fetch(API_BASE_URL + "/admin/csaladkonyv/deploy/status", {
      headers: { "Authorization": "Bearer " + token },
      cache: "no-store"
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not read Csaladkonyv deployment status.");
    renderCsaladkonyvDeploymentStatus(data);
    return data;
  } catch (error) {
    console.error("Csaladkonyv deployment status error:", error);
    if (csaladkonyvDeploymentStatus) {
      csaladkonyvDeploymentStatus.textContent = "Remote deployment unavailable: " + error.message;
    }
    setCsaladkonyvDeploymentBusy(false);
    return null;
  }
}

async function runCsaladkonyvDeployment() {
  if (!auth.currentUser || !tarvisPermissions?.owner) return;

  if (!window.confirm("Build and publish the latest Csaladkonyv main branch to its live Firebase Hosting project?")) {
    return;
  }

  try {
    setCsaladkonyvDeploymentBusy(true);
    if (csaladkonyvDeploymentStatus) {
      csaladkonyvDeploymentStatus.textContent = "Sending deployment request to GitHub...";
    }
    if (csaladkonyvDeploymentOutput) csaladkonyvDeploymentOutput.textContent = "";

    const token = await auth.currentUser.getIdToken();
    const response = await fetch(API_BASE_URL + "/admin/csaladkonyv/deploy", {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({})
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not start Csaladkonyv deployment.");

    if (csaladkonyvDeploymentStatus) {
      csaladkonyvDeploymentStatus.textContent = data.message || "Deployment queued on GitHub.";
    }

    for (let attempt = 0; attempt < 90; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 3000));
      const status = await updateCsaladkonyvDeploymentStatus();
      if (!status || ["completed", "failed"].includes(status.state)) break;
    }
  } catch (error) {
    console.error("Csaladkonyv deployment error:", error);
    if (csaladkonyvDeploymentStatus) {
      csaladkonyvDeploymentStatus.textContent = "Deployment could not be started: " + error.message;
    }
    setCsaladkonyvDeploymentBusy(false);
  } finally {
    await updateCsaladkonyvDeploymentStatus();
  }
}

if (csaladkonyvDeployButton) {
  csaladkonyvDeployButton.addEventListener("click", runCsaladkonyvDeployment);
}
if (csaladkonyvDeploymentRefreshButton) {
  csaladkonyvDeploymentRefreshButton.addEventListener("click", updateCsaladkonyvDeploymentStatus);
}

function setDevelopmentBusy(busy) {
  developmentButtons.forEach((button) => {
    if (button) button.disabled = busy;
  });
}

function renderDevelopmentResult(data) {
  if (!developmentStatus) return;

  const success = data?.success === true;
  developmentStatus.textContent = success
    ? (data.message || "Development action completed.")
    : (data?.error || "Development action failed.");

  if (developmentOutput) {
    developmentOutput.textContent = [
      data?.command ? "COMMAND: " + data.command : "",
      data?.stdout || "",
      data?.stderr || "",
    ].filter(Boolean).join("\n\n");
  }
}

async function runDevelopmentAction(action) {
  if (!auth.currentUser || !tarvisPermissions?.owner) return;

  try {
    setDevelopmentBusy(true);
    if (developmentStatus) {
      developmentStatus.textContent =
        action === "pull" ? "Pulling Tarvis on Shadow..." :
        action === "restart" ? "Restarting Tarvis on Shadow..." :
        "Pulling Tarvis and restarting it on Shadow...";
    }
    if (developmentOutput) developmentOutput.textContent = "";

    const token = await auth.currentUser.getIdToken();
    const response = await fetch(API_BASE_URL + "/admin/development", {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ action })
    });

    const data = await response.json();
    if (!response.ok) {
      const details = [data.error, data.message, data.stderr, data.stdout]
        .filter(Boolean)
        .join("\n");
      throw new Error(details || "Could not run development action.");
    }

    renderDevelopmentResult(data);
  } catch (error) {
    console.error("Development action error:", error);
    if (developmentStatus) {
      developmentStatus.textContent = "Development action failed: " + error.message;
    }
  } finally {
    setDevelopmentBusy(false);
  }
}

if (developmentButtons[0]) {
  developmentButtons[0].addEventListener("click", () => runDevelopmentAction("pull"));
}

if (developmentButtons[1]) {
  developmentButtons[1].addEventListener("click", () => {
    if (window.confirm("Restart the Tarvis development instance on Shadow now?")) {
      runDevelopmentAction("restart");
    }
  });
}

if (developmentButtons[2]) {
  developmentButtons[2].addEventListener("click", () => {
    if (window.confirm("Pull Tarvis on Shadow and restart the development instance now?")) {
      runDevelopmentAction("all");
    }
  });
}

async function getWebBuildVersion() {
  try {
    const response = await fetch("deployment-version.json", {
      cache: "no-store"
    });

    if (!response.ok) {
      return { build: "local", deployedAt: null };
    }

    const data = await response.json();
    return {
      build: data.build || "unknown",
      deployedAt: data.deployedAt || null
    };
  } catch (error) {
    console.warn("Web deployment version lookup failed:", error);
    return { build: "local", deployedAt: null };
  }
}

function formatDeploymentTimestamp(timestamp) {
  if (!timestamp) return null;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString([], {
    dateStyle: "medium",
    timeStyle: "short"
  });
}

function setVersionHover(element, build, deployedAt, committedAt) {
  if (!element) return;

  const deploymentText = formatDeploymentTimestamp(deployedAt);
  const commitText = formatDeploymentTimestamp(committedAt);

  element.title = deploymentText
    ? "Deployed: " + deploymentText
    : commitText
      ? "Deployment time not recorded. Build committed: " + commitText
      : "Deployment time not recorded.";
}

async function loadTarvisVersion() {
  const berryElement = document.getElementById("sidebar-version-berry");
  const webElement = document.getElementById("sidebar-version-web");
  const codyElement = document.getElementById("sidebar-version-cody");
  if (!berryElement || !webElement || !codyElement) return;

  const web = await getWebBuildVersion();
  webElement.textContent = web.build;
  setVersionHover(webElement, web.build, web.deployedAt, null);

  try {
    const token = auth.currentUser ? await auth.currentUser.getIdToken() : null;
    const headers = token ? { "Authorization": "Bearer " + token } : {};
    const response = await fetch(API_BASE_URL + "/version", { headers });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Version lookup failed.");

    berryElement.textContent = data.build || "unknown";
    codyElement.textContent = data.codyBuild || "unknown";

    setVersionHover(
      berryElement,
      data.build,
      data.berryDeployedAt,
      data.buildCommittedAt
    );
    setVersionHover(
      codyElement,
      data.codyBuild,
      data.codyDeployedAt,
      data.codyBuildCommittedAt
    );
  } catch (error) {
    console.warn("Tarvis component version lookup failed:", error);
    berryElement.textContent = "unavailable";
    codyElement.textContent = "unavailable";
    setVersionHover(berryElement, null, null, null);
    setVersionHover(codyElement, null, null, null);
  }
}


/* ===== TARVIS PERMISSION UI ===== */

function applyPermissionsToUI() {

  console.log("APPLYING PERMISSIONS TO UI:", tarvisPermissions);

  const chatNavButton = document.getElementById("chat-nav-button");
  const settingsNavButton = document.getElementById("settings-nav-button");

  const gateOpenButton = document.getElementById("gate-open-button");
  const gateCloseButton = document.getElementById("gate-close-button");
  const partialGateButton = document.getElementById("partial-gate-button");
  const gateStatus = document.getElementById("gate-status");

  const lightButtons = document.querySelectorAll(".light-button");
  const shadowSection = document.getElementById("shadow-section");
  const shadowAwakeButton = document.getElementById("shadow-awake-button");

  /* CHAT */
  if (chatNavButton) {
    chatNavButton.style.display =
      hasPermission("chat") ? "" : "none";
  }

  if (codyLogNavButton) {
    codyLogNavButton.style.display =
      hasPermission("chat") ? "" : "none";
  }

  /* SETTINGS */
  if (settingsNavButton) {
    settingsNavButton.style.display =
      hasPermission("settings") ? "" : "none";
  }

  /* GATE */
  if (gateOpenButton) {
    gateOpenButton.style.display =
      hasPermission("gate") ? "" : "none";
  }

  if (gateCloseButton) {
    gateCloseButton.style.display =
      hasPermission("gate") ? "" : "none";
  }

  if (partialGateButton) {
    partialGateButton.style.display =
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

  /* EVE */
  eveButtons.forEach((button) => {
    button.style.display =
      hasPermission("lights") ? "" : "none";
  });

  /* OWNER DEPLOYMENT CONTROLS */
  if (ownerDeploymentSection) {
    ownerDeploymentSection.style.display =
      tarvisPermissions?.owner === true ? "" : "none";
  }

  if (physiokertDeploymentSection) {
    physiokertDeploymentSection.style.display =
      tarvisPermissions?.owner === true ? "" : "none";
  }

  if (csaladkonyvDeploymentSection) {
    csaladkonyvDeploymentSection.style.display =
      tarvisPermissions?.owner === true ? "" : "none";
  }

  /* OWNER DEVELOPMENT CONTROLS */
  if (ownerDevelopmentSection) {
    ownerDevelopmentSection.style.display =
      tarvisPermissions?.owner === true ? "" : "none";
  }

  /* SHADOW: owner-only */
  if (shadowSection) {
    shadowSection.style.display =
      tarvisPermissions?.owner === true ? "" : "none";
  }

  if (shadowAwakeButton) {
    shadowAwakeButton.style.display =
      tarvisPermissions?.owner === true ? "" : "none";
  }

  console.log("PERMISSION UI APPLIED");
}






auth.onAuthStateChanged(async (user) => {
  if (user) {
    updateDashboardGateStatus();
    updateLightStatus();
    updateEveStatus();
    updateGateSafetyStatus();
    updateShadowAwakeStatus();
    updateTarvisStatus();
    setInterval(updateTarvisStatus, 5000);
    loadTarvisVersion();
    loadChatHistory();

    try {
      const token = await user.getIdToken();
      const response = await fetch(API_BASE_URL + "/agent/tasks", {
        headers: { "Authorization": "Bearer " + token }
      });

      if (!response.ok) {
        throw new Error("Could not load active Tarvis task.");
      }

      const data = await response.json();
      const tasks = Array.isArray(data.tasks) ? data.tasks : [];
      const task = tasks
        .slice()
        .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0] || null;

      if (task && (task.status === "running" || task.status === "stopping")) {
        setCodyStopVisible(true);
        restoreActiveTaskInChat(task);
        renderCodyLiveStatus(task);
        input.disabled = true;
      } else {
        setCodyStopVisible(false);
      }
    } catch (error) {
      console.debug("Could not restore active Tarvis task:", error.message);
    }
  }
});




/* ===== DASHBOARD STATUS POLLING ===== */

async function updateDashboardStatuses() {
  await Promise.allSettled([
    updateDashboardGateStatus(),
    updateLightStatus(),
    updateEveStatus(),
    updateGateSafetyStatus()
  ]);
}

setInterval(updateDashboardStatuses, 5000);
