function bullet(value) {
  return String(value || "").replace(/\r?\n/g, " ").trim();
}

function list(values, fallback = "None") {
  const items = Array.isArray(values) ? values.map(bullet).filter(Boolean) : [];
  return items.length ? items.map(item => "- " + item).join("\n") : "- " + fallback;
}

function buildTaskReport(state = {}) {
  const passed = Array.isArray(state.tests) ? state.tests.filter(test => test.passed).length : 0;
  const failed = Array.isArray(state.tests) ? state.tests.filter(test => test.passed === false).length : 0;
  const helpCount = Number(state.controllerState?.architectEscalations || 0);

  const report = {
    task: state.task || "",
    status: state.status || "unknown",
    phase: state.phase || null,
    iterations: Number(state.totalSteps || 0),
    changedFiles: Array.isArray(state.changedFiles) ? state.changedFiles : [],
    tests: {
      total: Array.isArray(state.tests) ? state.tests.length : 0,
      passed,
      failed
    },
    architectEscalations: helpCount,
    difficulties: [
      ...(state.lastError ? [state.lastError] : []),
      ...(state.review?.issues || [])
    ].filter(Boolean).slice(-10),
    improvementCandidates: Array.isArray(state.improvementCandidates)
      ? state.improvementCandidates.slice(-10)
      : [],
    deploymentVerification: state.deploymentVerification || null
  };

  report.markdown = [
    "### Tarvis Task Report",
    "",
    "- **Task:** " + bullet(report.task),
    "- **Status:** " + (report.status === "completed" ? "✅ Completed" : "⚠️ " + report.status),
    "- **Iterations:** " + report.iterations,
    "- **Files changed:** " + (report.changedFiles.length ? report.changedFiles.join(", ") : "None"),
    "- **Tests:** " + report.tests.passed + " passed, " + report.tests.failed + " failed (" + report.tests.total + " run)",
    "- **Architect escalations:** " + report.architectEscalations,
    "",
    "**What happened**",
    list(state.findings?.slice?.(-8), "No additional findings recorded."),
    "",
    "**Difficulties**",
    list(report.difficulties, "No blocking difficulties recorded."),
    "",
    "**Tarvis improvements / candidates**",
    list(report.improvementCandidates, "No Tarvis improvement candidate was identified."),
    "",
    "**Deployability verification**",
    report.deploymentVerification
      ? "- **Saved changes verified:** " + (report.deploymentVerification.deployable ? "Yes" : "No") + "\n- **Deployment performed:** No"
      : "- Not run.",
    "",
    "**Result**",
    report.status === "completed"
      ? "- The task passed Tarvis's verification, independent review, and final saved-file verification."
      : "- The task was not declared complete; the persistent task state contains the evidence needed to continue."
  ].join("\n");

  return report;
}

module.exports = { buildTaskReport };
