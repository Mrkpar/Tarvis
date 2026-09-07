
const chat = document.getElementById("chat");
const form = document.getElementById("chat-form");
const input = document.getElementById("message-input");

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
    const response = await fetch("/chat/stream", {
      method: "POST",

      headers: {
        "Content-Type": "application/json",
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
            console.error("Tarvis stream error after partial response:", data.error);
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
