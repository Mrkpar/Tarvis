const http = require("http");

const WORKER_HOST = "100.121.58.107";
const WORKER_PORT = 4000;

function request(endpoint, data) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(data);

    const req = http.request(
      {
        hostname: WORKER_HOST,
        port: WORKER_PORT,
        path: endpoint,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
        },
      },
      (res) => {
        let responseBody = "";

        res.on("data", (chunk) => {
          responseBody += chunk;
        });

        res.on("end", () => {
          try {
            const parsed = JSON.parse(responseBody);

            if (res.statusCode >= 400) {
              reject(
                new Error(
                  parsed.error || "Worker request failed."
                )
              );
              return;
            }

            resolve(parsed);
          } catch {
            resolve(responseBody);
          }
        });
      }
    );

    req.on("error", reject);

    req.write(body);
    req.end();
  });
}

function normalizeLaptopPath(path) {
  if (typeof path !== "string") {
    throw new Error("Laptop path must be a string.");
  }

  let normalized = path.trim();

  // Repair the specific Windows absolute-path corruption produced by the model.
  if (/^C:UsersUser/i.test(normalized)) {
    normalized = normalized.replace(/^C:UsersUser/i, "C:\\Users\\User\\");
  }

  // Reject anything that is not an absolute laptop path.
  if (!/^C:\\Users\\User(?:\\|$)/i.test(normalized)) {
    throw new Error(
      `Invalid laptop path: ${path}. Laptop paths must start with C:\\Users\\User`
    );
  }

  return normalized;
}

async function listDirectory(path) {
  return request("/list-directory", {
    path: normalizeLaptopPath(path),
  });
}

async function readFile(path) {
  return request("/read-file", {
    path: normalizeLaptopPath(path),
  });
}

async function editFile(path, oldText, newText) {
  return request("/edit-file", {
    path: normalizeLaptopPath(path),
    oldText,
    newText,
  });
}

async function searchFiles(path, searchTerm) {
  return request("/search-files", {
    path: normalizeLaptopPath(path),
    searchTerm,
  });
}

module.exports = {
  listDirectory,
  readFile,
  searchFiles,
  editFile,
};


