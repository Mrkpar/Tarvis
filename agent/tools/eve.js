const crypto = require("crypto");

const EVE_IP = process.env.EVE_IP || "192.168.100.77";
const EVE_PORT = Number(process.env.EVE_PORT || 8081);
const EVE_DEVICE_ID = process.env.EVE_DEVICE_ID || "1001fcca1f";
const EVE_DEVICE_KEY = process.env.EVE_DEVICE_KEY || "";

function requireDeviceKey() {
  if (!EVE_DEVICE_KEY) {
    throw new Error(
      "Eve is discovered on the LAN, but EVE_DEVICE_KEY is not configured yet."
    );
  }
}

function encryptData(data) {
  requireDeviceKey();

  const plaintext = Buffer.from(JSON.stringify(data));
  const key = crypto
    .createHash("md5")
    .update(EVE_DEVICE_KEY, "utf8")
    .digest();
  const iv = crypto.randomBytes(16);

  const cipher = crypto.createCipheriv("aes-128-cbc", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext),
    cipher.final(),
  ]);

  return {
    encrypt: true,
    data: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
  };
}

function decryptData(payload) {
  if (!payload || !payload.data) {
    return {};
  }

  if (payload.encrypt !== true) {
    if (typeof payload.data === "object") {
      return payload.data;
    }

    try {
      return JSON.parse(String(payload.data));
    } catch {
      return {};
    }
  }

  requireDeviceKey();

  const key = crypto
    .createHash("md5")
    .update(EVE_DEVICE_KEY, "utf8")
    .digest();
  const iv = Buffer.from(payload.iv, "base64");
  const ciphertext = Buffer.from(payload.data, "base64");

  const decipher = crypto.createDecipheriv("aes-128-cbc", key, iv);
  const plaintext = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);

  return JSON.parse(plaintext.toString("utf8").replace(/\x02+$/g, ""));
}

async function sendLocalCommand(command, data = {}) {
  const encrypted = encryptData(data);

  const payload = {
    sequence: String(Date.now()),
    deviceid: EVE_DEVICE_ID,
    selfApikey: "123",
    data: encrypted.data,
    encrypt: true,
    iv: encrypted.iv,
  };

  const response = await fetch(
    `http://${EVE_IP}:${EVE_PORT}/zeroconf/${command}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Connection: "close",
      },
      body: JSON.stringify(payload),
    }
  );

  const text = await response.text();

  if (!response.ok) {
    throw new Error(
      `Eve LAN command failed: HTTP ${response.status} ${response.statusText}`
    );
  }

  if (!text) {
    return {};
  }

  let result;
  try {
    result = JSON.parse(text);
  } catch {
    throw new Error("Eve returned invalid JSON.");
  }

  if (result.error !== undefined && Number(result.error) !== 0) {
    throw new Error(
      `Eve returned error ${result.error}: ${result.msg || "unknown error"}`
    );
  }

  return result;
}

async function getEveStatus() {
  if (!EVE_DEVICE_KEY) {
    return {
      success: false,
      configured: false,
      device: "Eve",
      ip: EVE_IP,
      deviceId: EVE_DEVICE_ID,
      isOn: null,
      message: "Eve is discovered on the LAN, but its device key is not configured yet.",
    };
  }

  try {
    const result = await sendLocalCommand("getState", {});
    const data = decryptData(result);
    const state =
      data.switch === "on" ||
      data.switch === true ||
      data.power === "on" ||
      data.power === true;

    return {
      success: true,
      configured: true,
      device: "Eve",
      ip: EVE_IP,
      deviceId: EVE_DEVICE_ID,
      isOn: state,
      raw: data,
    };
  } catch (error) {
    return {
      success: false,
      configured: true,
      device: "Eve",
      ip: EVE_IP,
      deviceId: EVE_DEVICE_ID,
      isOn: null,
      error: error.message,
    };
  }
}

async function controlEveLights(action) {
  if (!["on", "off"].includes(action)) {
    throw new Error('Invalid Eve action. Use "on" or "off".');
  }

  const result = await sendLocalCommand("switch", {
    switch: action,
  });

  return {
    success: true,
    configured: true,
    device: "Eve",
    ip: EVE_IP,
    deviceId: EVE_DEVICE_ID,
    action,
    requestedState: action === "on",
    commandResult: result,
  };
}

module.exports = {
  getEveStatus,
  controlEveLights,
};
