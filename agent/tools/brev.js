const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const BREV_URL = process.env.TARVIS_BREV_URL || "https://brev.ai/";
const PROFILE_DIR =
  process.env.TARVIS_BREV_PROFILE_DIR ||
  path.join(process.cwd(), "data", "brev-browser");

async function ensureProfileDir() {
  await fs.promises.mkdir(PROFILE_DIR, { recursive: true });
}

async function openContext() {
  await ensureProfileDir();

  return chromium.launchPersistentContext(PROFILE_DIR, {
    headless: process.env.TARVIS_BREV_HEADLESS === "true",
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: true,
  });
}

async function openBrev() {
  const context = await openContext();
  const pages = context.pages();
  const page = pages[0] || await context.newPage();

  await page.goto(BREV_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(2000);

  return { context, page };
}

async function inspect() {
  const { context, page } = await openBrev();

  const result = await page.evaluate(() => {
    const visible = (el) => {
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return style.visibility !== "hidden" &&
        style.display !== "none" &&
        rect.width > 0 &&
        rect.height > 0;
    };

    const buttons = [...document.querySelectorAll("button")]
      .filter(visible)
      .map((el) => ({
        text: (el.innerText || el.textContent || "").trim().replace(/\s+/g, " "),
        aria: el.getAttribute("aria-label") || "",
        title: el.getAttribute("title") || "",
      }))
      .filter((x) => x.text || x.aria || x.title);

    const inputs = [...document.querySelectorAll("input, textarea, [contenteditable='true']")]
      .filter(visible)
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute("type") || "",
        name: el.getAttribute("name") || "",
        placeholder: el.getAttribute("placeholder") || "",
        aria: el.getAttribute("aria-label") || "",
      }));

    return {
      url: location.href,
      title: document.title,
      bodyText: (document.body.innerText || "").slice(0, 12000),
      buttons,
      inputs,
    };
  });

  await context.close();
  return result;
}

async function prepareSession() {
  const { context, page } = await openBrev();

  return {
    url: page.url(),
    title: await page.title(),
    profileDir: PROFILE_DIR,
    message:
      "Brev.ai browser session opened. Log in manually if required. " +
      "The persistent browser profile will retain the authenticated session. " +
      "Close the browser when finished; Tarvis will reuse this profile.",
    close: async () => context.close(),
  };
}

module.exports = {
  inspect,
  prepareSession,
};
