const fs = require("fs");
const path = require("path");

const DEFAULT_WORKSPACE_ROOTS = [
  "C:\\code",
];

function getWorkspaceRoots() {
  const configured = process.env.TARVIS_WORKSPACE_ROOTS;

  const roots = configured
    ? configured.split(";").map(value => value.trim()).filter(Boolean)
    : DEFAULT_WORKSPACE_ROOTS;

  return roots.map(root => path.resolve(root));
}

function resolveWorkspacePath(targetPath) {
  if (typeof targetPath !== "string" || !targetPath.trim()) {
    throw new Error("Workspace path must be a non-empty string.");
  }

  const resolved = path.resolve(targetPath);
  const roots = getWorkspaceRoots();

  const allowed = roots.some(
    root => resolved === root || resolved.startsWith(root + path.sep)
  );

  if (!allowed) {
    throw new Error(
      `Access denied. Tarvis can only access approved workspaces: ${roots.join(", ")}`
    );
  }

  return resolved;
}

function listWorkspaces() {
  return getWorkspaceRoots().map(root => ({
    path: root,
    exists: fs.existsSync(root),
  }));
}

function isInsideWorkspace(targetPath) {
  try {
    resolveWorkspacePath(targetPath);
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  getWorkspaceRoots,
  resolveWorkspacePath,
  listWorkspaces,
  isInsideWorkspace,
};
