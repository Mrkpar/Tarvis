const SHELLY_IP = process.env.SHELLY_GARDEN_IP;

function requireIp() {
  if (!SHELLY_IP) {
    throw new Error(
      "SHELLY_GARDEN_IP is not configured. Set the environment variable before using the Shelly tools."
    );
  }

  return SHELLY_IP;
}

async function getGardenStatus() {
  const ip = requireIp();

  const response = await fetch(
    `http://${ip}/relay/0`
  );

  if (!response.ok) {
    throw new Error(
      `Shelly status request failed: HTTP ${response.status} ${response.statusText}`
    );
  }

  const data = await response.json();

  return {
    success: true,
    device: "garden_lights",
    ip,
    isOn: data.ison === true,
    raw: data,
  };
}

async function controlGardenLights(action) {
  const ip = requireIp();

  if (!["on", "off", "toggle"].includes(action)) {
    throw new Error(
      `Invalid Shelly action "${action}". Use "on", "off", or "toggle".`
    );
  }

  let desiredState;

  if (action === "toggle") {
    const current = await getGardenStatus();
    desiredState = !current.isOn;
  } else {
    desiredState = action === "on";
  }

  const response = await fetch(
    `http://${ip}/relay/0?turn=${desiredState ? "on" : "off"}`
  );

  if (!response.ok) {
    throw new Error(
      `Shelly control request failed: HTTP ${response.status} ${response.statusText}`
    );
  }

  const commandResult = await response.json();

  const verified = await getGardenStatus();

  if (verified.isOn !== desiredState) {
    throw new Error(
      `Shelly command completed, but verification failed. Expected isOn=${desiredState}, got isOn=${verified.isOn}.`
    );
  }

  return {
    success: true,
    device: "garden_lights",
    action,
    requestedState: desiredState,
    verifiedState: verified.isOn,
    commandResult,
  };
}

module.exports = {
  getGardenStatus,
  controlGardenLights,
};
