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
    <div class="message-text">${text}</div>
  `;

  chat.appendChild(message);

  chat.scrollTop = chat.scrollHeight;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();

  const message = input.value.trim();

  if (!message) {
    return;
  }

  addMessage("You", message);

  input.value = "";

  try {
    const response = await fetch("/chat", {
      method: "POST",

      headers: {
        "Content-Type": "application/json",
      },

      body: JSON.stringify({
        message,
      }),
    });

    const data = await response.json();

    if (data.error) {
      addMessage("Tarvis", data.error);
      return;
    }

    addMessage("Tarvis", data.response);

  } catch (error) {
    console.error(error);

    addMessage(
      "Tarvis",
      "I couldn't connect to the Tarvis server."
    );
  }
});