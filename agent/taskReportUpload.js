const fs = require("fs");
const path = require("path");
const https = require("https");

const DEFAULT_REPOSITORY = "Mrkpar/Tarvis";
const DEFAULT_BRANCH = "main";
const DEFAULT_REPORT_DIR = "data/agent-task-reports";

function githubRequest({ method, urlPath, token, body }) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : JSON.stringify(body);

    const request = https.request(
      {
        hostname: "api.github.com",
        path: urlPath,
        method,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: "Bearer " + token,
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "Tarvis-Agent",
          ...(payload
            ? {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(payload),
              }
            : {}),
        },
        timeout: 10000,
      },
      (response) => {
        let data = "";

        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          data += chunk;
        });
        response.on("end", () => {
          let parsed = null;
          try {
            parsed = data ? JSON.parse(data) : null;
          } catch {
            parsed = null;
          }

          const result = {
            statusCode: response.statusCode || 0,
            data: parsed,
            raw: data,
          };

          if (result.statusCode >= 200 && result.statusCode < 300) {
            resolve(result);
            return;
          }

          const message =
            parsed?.message ||
            data ||
            "GitHub API request failed with HTTP " + result.statusCode;

          const error = new Error(message);
          error.statusCode = result.statusCode;
          error.response = result;
          reject(error);
        });
      }
    );

    request.on("timeout", () => {
      request.destroy(new Error("GitHub task report upload timed out."));
    });

    request.on("error", reject);

    if (payload) request.write(payload);
    request.end();
  });
}

function encodePath(value) {
  return String(value)
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
}

function getGithubToken() {
  return (
    process.env.TARVIS_GITHUB_TOKEN ||
    process.env.GITHUB_TOKEN ||
    process.env.GH_TOKEN ||
    ""
  ).trim();
}

function getRepository() {
  return String(
    process.env.TARVIS_GITHUB_REPOSITORY || DEFAULT_REPOSITORY
  ).trim();
}

function getBranch() {
  return String(
    process.env.TARVIS_GITHUB_TASK_REPORT_BRANCH || DEFAULT_BRANCH
  ).trim();
}

async function uploadTaskReport(taskId, task) {
  const token = getGithubToken();

  if (!token) {
    return {
      uploaded: false,
      skipped: true,
      reason:
        "No GitHub token configured. Set TARVIS_GITHUB_TOKEN (or GITHUB_TOKEN/GH_TOKEN).",
    };
  }

  const repository = getRepository();
  const [owner, repo] = repository.split("/");

  if (!owner || !repo) {
    throw new Error(
      "Invalid TARVIS_GITHUB_REPOSITORY. Expected owner/repository."
    );
  }

  const branch = getBranch();
  const reportDirectory = String(
    process.env.TARVIS_GITHUB_TASK_REPORT_DIR || DEFAULT_REPORT_DIR
  ).replace(/^\/+|\/+$/g, "");

  const reportPath = reportDirectory + "/" + taskId + ".json";
  const content = JSON.stringify(task, null, 2) + "\n";

  const result = await githubRequest({
    method: "PUT",
    urlPath:
      "/repos/" +
      encodeURIComponent(owner) +
      "/" +
      encodeURIComponent(repo) +
      "/contents/" +
      encodePath(reportPath),
    token,
    body: {
      message: "Add stopped Tarvis task report " + taskId,
      content: Buffer.from(content, "utf8").toString("base64"),
      branch,
    },
  });

  return {
    uploaded: true,
    skipped: false,
    repository,
    branch,
    path: reportPath,
    commitSha: result.data?.commit?.sha || null,
    url: result.data?.content?.html_url || null,
  };
}

function writeLocalTaskReport(taskId, task) {
  const root = path.resolve(
    process.env.TARVIS_TASK_REPORT_ROOT ||
      path.join(__dirname, "..", "data", "agent-task-reports")
  );

  fs.mkdirSync(root, { recursive: true });

  const reportPath = path.join(root, taskId + ".json");
  fs.writeFileSync(
    reportPath,
    JSON.stringify(task, null, 2) + "\n",
    "utf8"
  );

  return reportPath;
}

async function persistAndUploadStoppedTask(taskId, task) {
  const reportPath = writeLocalTaskReport(taskId, task);

  try {
    const upload = await uploadTaskReport(taskId, task);
    return {
      ...upload,
      localPath: reportPath,
    };
  } catch (error) {
    return {
      uploaded: false,
      skipped: false,
      localPath: reportPath,
      error: error.message,
      statusCode: error.statusCode || null,
    };
  }
}

module.exports = {
  persistAndUploadStoppedTask,
  uploadTaskReport,
};
