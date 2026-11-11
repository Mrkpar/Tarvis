const fs = require("fs");
const path = require("path");

const EVE_DEVICE_ID = process.env.EVE_DEVICE_ID || "1001fcca1f";
const EWE_LINK_REGION = process.env.EWELINK_REGION || "eu";
const EWE_LINK_TOKEN_FILE =
  process.env.EWELINK_TOKEN_FILE ||
  path.resolve(__dirname, "../../data/ewelink-token.json");

function getBaseUrl() {
  const region = String(EWE_LINK_REGION).trim().toLowerCase();

  if (region === "eu") return "https://eu-apia.coolkit.cc";
  if (region === "us") return "https://us-apia.coolkit.cc";
  if (region === "as") return "https://as-apia.coolkit.cc";
  if (region === "cn") return "https://cn-apia.coolkit.cn";

  throw new Error(`Unsupported eWeLink region: ${region}`);
}

function loadTokenFile() {
  if (!fs.existsSync(EWE_LINK_TOKEN_FILE)) {
    return null;
  }

  try {
    return JSON.parse(fs.readFileSync(EWE_LINK_TOKEN_FILE, "utf8"));
  } catch (error) {
    throw new Error(`Could not read eWeLink token file: ${error.message}`);
  }
}

function extractToken(token, names) {
  for (const name of names) {
    if (token?.[name]) return token[name];
    if (token?.data?.[name]) return token.data[name];
  }

  return null;
}

function saveTokenFile(current, accessToken, refreshToken, region) {
  const next = {
    ...(current || {}),
    accessToken,
    refreshToken,
    data: {
      ...(current?.data || {}),
      accessToken,
      refreshToken,
    },
    region: region || current?.region || EWE_LINK_REGION,
  };

  fs.mkdirSync(path.dirname(EWE_LINK_TOKEN_FILE), { recursive: true });
  fs.writeFileSync(
    EWE_LINK_TOKEN_FILE,
    JSON.stringify(next, null, 2) + "\n",
    "utf8"
  );

  return next;
}

function getAuthState() {
  const token = loadTokenFile();

  if (!token) {
    return {
      token: null,
      accessToken: null,
      refreshToken: null,
      region: EWE_LINK_REGION,
    };
  }

  return {
    token,
    accessToken: extractToken(token, ["accessToken", "at"]),
    refreshToken: extractToken(token, ["refreshToken", "rt"]),
    region: token.region || EWE_LINK_REGION,
  };
}

function makeNonce() {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let result = "";

  for (let i = 0; i < 8; i += 1) {
    result += chars[Math.floor(Math.random() * chars.length)];
  }

  return result;
}

async function requestEweLink(
  method,
  endpoint,
  body,
  accessToken,
  region,
  authType = "Bearer"
) {
  const response = await fetch(`${getBaseUrlForRegion(region)}${endpoint}`, {
    method,
    headers: {
      Authorization: `${authType} ${accessToken}`,
      "X-CK-Nonce": makeNonce(),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  const text = await response.text();
  let result = {};

  try {
    result = text ? JSON.parse(text) : {};
  } catch {
    throw new Error("eWeLink returned invalid JSON.");
  }

  return {
    httpStatus: response.status,
    result,
  };
}

function getBaseUrlForRegion(region) {
  const normalized = String(region || EWE_LINK_REGION).trim().toLowerCase();

  if (normalized === "eu") return "https://eu-apia.coolkit.cc";
  if (normalized === "us") return "https://us-apia.coolkit.cc";
  if (normalized === "as") return "https://as-apia.coolkit.cc";
  if (normalized === "cn") return "https://cn-apia.coolkit.cn";

  throw new Error(`Unsupported eWeLink region: ${normalized}`);
}

async function refreshAccessToken(auth) {
  if (!auth.refreshToken) {
    throw new Error(
      "eWeLink access token is missing/expired and no refresh token is available."
    );
  }

  const { httpStatus, result } = await requestEweLink(
    "POST",
    "/v2/user/refresh",
    { rt: auth.refreshToken },
    auth.accessToken,
    auth.region,
    "Token"
  );

  const data = result?.data || {};
  const accessToken = data.at || data.accessToken;
  const refreshToken = data.rt || data.refreshToken || auth.refreshToken;

  if (httpStatus < 200 || httpStatus >= 300 || result?.error !== 0 || !accessToken) {
    throw new Error(
      `eWeLink token refresh failed: ${result?.error ?? httpStatus} ${result?.msg || ""}`.trim()
    );
  }

  const token = saveTokenFile(
    auth.token,
    accessToken,
    refreshToken,
    auth.region
  );

  return {
    token,
    accessToken,
    refreshToken,
    region: auth.region,
  };
}

async function eWeLinkRequest(method, endpoint, body = null) {
  let auth = getAuthState();

  if (!auth.accessToken) {
    throw new Error(
      `eWeLink is not configured. Put the OAuth token from the eWeLink login demo at ${EWE_LINK_TOKEN_FILE}.`
    );
  }

  let response = await requestEweLink(
    method,
    endpoint,
    body,
    auth.accessToken,
    auth.region
  );

  if (
    response.result?.error === 401 ||
    response.result?.error === 402 ||
    response.httpStatus === 401 ||
    response.httpStatus === 402
  ) {
    auth = await refreshAccessToken(auth);

    response = await requestEweLink(
      method,
      endpoint,
      body,
      auth.accessToken,
      auth.region
    );
  }

  if (
    response.httpStatus < 200 ||
    response.httpStatus >= 300 ||
    response.result?.error !== 0
  ) {
    const code = response.result?.error ?? response.httpStatus;
    const message = response.result?.msg || "eWeLink API request failed.";

    throw new Error(`eWeLink API error ${code}: ${message}`);
  }

  return response.result;
}

function getSwitchState(params) {
  if (params?.switch === "on" || params?.switch === true) {
    return true;
  }

  if (params?.switch === "off" || params?.switch === false) {
    return false;
  }

  const switches = Array.isArray(params?.switches) ? params.switches : [];
  const outletZero = switches.find((item) => Number(item?.outlet) === 0);

  if (outletZero?.switch === "on" || outletZero?.switch === true) {
    return true;
  }

  if (outletZero?.switch === "off" || outletZero?.switch === false) {
    return false;
  }

  return null;
}

async function getEveStatus() {
  try {
    const result = await eWeLinkRequest(
      "GET",
      `/v2/device/thing/status?type=1&id=${encodeURIComponent(EVE_DEVICE_ID)}`
    );

    const params = result?.data?.params || result?.params || {};

    return {
      success: true,
      configured: true,
      device: "Eve",
      deviceId: EVE_DEVICE_ID,
      region: EWE_LINK_REGION,
      isOn: getSwitchState(params),
      raw: params,
    };
  } catch (error) {
    return {
      success: false,
      configured: fs.existsSync(EWE_LINK_TOKEN_FILE),
      device: "Eve",
      deviceId: EVE_DEVICE_ID,
      region: EWE_LINK_REGION,
      isOn: null,
      error: error.message,
    };
  }
}

async function controlEveLights(action) {
  if (!["on", "off"].includes(action)) {
    throw new Error('Invalid Eve action. Use "on" or "off".');
  }

  const switches = [0, 1, 2, 3].map((outlet) => ({
    outlet,
    switch: action,
  }));

  const result = await eWeLinkRequest(
    "POST",
    "/v2/device/thing/status",
    {
      type: 1,
      id: EVE_DEVICE_ID,
      params: {
        switches,
      },
    }
  );

  return {
    success: true,
    configured: true,
    device: "Eve",
    deviceId: EVE_DEVICE_ID,
    region: EWE_LINK_REGION,
    action,
    requestedState: action === "on",
    commandResult: result,
  };
}

module.exports = {
  getEveStatus,
  controlEveLights,
};
