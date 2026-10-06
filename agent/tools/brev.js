const { chromium } = require("playwright");

const BREV_URL = process.env.TARVIS_BREV_URL || "https://brev.ai/";
const PROFILE_DIR =
  process.env.TARVIS_BREV_PROFILE_DIR ||
  require("path").join(process.cwd(), "data", "brev-browser");
const CDP_URL = process.env.TARVIS_BREV_CDP_URL || "";

async function openContext() {
  if (CDP_URL) {
    const browser = await chromium.connectOverCDP(CDP_URL);
    const context = browser.contexts()[0];
    if (!context) {
      await browser.close();
      throw new Error(
        "Connected to Edge, but no browser context is available. Keep the Tarvis Brev Edge window open."
      );
    }
    return { context, browser, remote: true };
  }

  const fs = require("fs");
  await fs.promises.mkdir(PROFILE_DIR, { recursive: true });

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: process.env.TARVIS_BREV_HEADLESS === "true",
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: true,
  });

  return { context, browser: null, remote: false };
}

async function openBrev() {
  const { context, browser, remote } = await openContext();
  const pages = context.pages();
  const page = pages[0] || await context.newPage();

  await page.goto(BREV_URL, {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  await page.waitForTimeout(2000);

  return { context, browser, remote, page };
}

async function closeSession(session) {
  if (session.remote && session.browser) {
    await session.browser.close();
  } else {
    await session.context.close();
  }
}

async function inspect() {
  const session = await openBrev();
  const { page } = session;

  const result = await page.evaluate(() => {
    const visible = (el) => {
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return (
        style.visibility !== "hidden" &&
        style.display !== "none" &&
        rect.width > 0 &&
        rect.height > 0
      );
    };

    const buttons = [...document.querySelectorAll("button")]
      .filter(visible)
      .map((el) => ({
        text: (el.innerText || el.textContent || "")
          .trim()
          .replace(/\s+/g, " "),
        aria: el.getAttribute("aria-label") || "",
        title: el.getAttribute("title") || "",
      }))
      .filter((x) => x.text || x.aria || x.title);

    const inputs = [
      ...document.querySelectorAll(
        "input, textarea, [contenteditable='true']"
      ),
    ]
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

  await closeSession(session);
  return result;
}

async function prepareSession() {
  const session = await openBrev();
  const { page } = session;

  return {
    url: page.url(),
    title: await page.title(),
    cdpUrl: CDP_URL || null,
    profileDir: CDP_URL ? null : PROFILE_DIR,
    message: CDP_URL
      ? "Connected to the normal Edge Brev session. Log in manually in that Edge window if required. Tarvis will reuse the already-authenticated session while Edge remains running."
      : "Brev.ai browser session opened. For Google login, use a normal Edge/Chrome session instead of this automated Chromium session.",
    close: async () => closeSession(session),
  };
}

module.exports = {
  inspect,
  prepareSession,
};
