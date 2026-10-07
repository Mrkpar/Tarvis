const { chromium } = require("playwright");

const BREV_URL = process.env.TARVIS_BREV_URL || "https://brev.ai/";
const PROFILE_DIR =
  process.env.TARVIS_BREV_PROFILE_DIR ||
  require("path").join(process.cwd(), "data", "brev-browser");
const CDP_URL = process.env.TARVIS_BREV_CDP_URL || "";

const MAX_PROMPT_LENGTH = 400;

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

function validatePrompt(prompt) {
  if (typeof prompt !== "string" || !prompt.trim()) {
    throw new Error("Brev prompt must be a non-empty string.");
  }

  const normalized = prompt.trim();

  if (normalized.length > MAX_PROMPT_LENGTH) {
    throw new Error(
      `Brev prompt is ${normalized.length} characters. Maximum allowed is ${MAX_PROMPT_LENGTH}.`
    );
  }

  return normalized;
}

async function ensureGeneratorPage(page) {
  if (!page.url().startsWith("https://brev.ai/app")) {
    const createButton = page.getByRole("button", {
      name: "Create Your Music Now",
    });

    if (await createButton.count()) {
      await createButton.first().click();
      await page.waitForTimeout(2500);
    } else {
      await page.goto("https://brev.ai/app", {
        waitUntil: "domcontentloaded",
        timeout: 60000,
      });
      await page.waitForTimeout(2500);
    }
  }

  await page.locator("textarea").first().waitFor({ state: "visible", timeout: 30000 });
}

async function setSwitch(page, id, desired) {
  const control = page.locator(`#${id}`);

  if (!(await control.count())) {
    throw new Error(`Brev control #${id} was not found.`);
  }

  const current = (await control.getAttribute("aria-checked")) === "true";

  if (current !== desired) {
    await control.click();
    await page.waitForTimeout(250);
  }

  const after = (await control.getAttribute("aria-checked")) === "true";

  if (after !== desired) {
    throw new Error(`Could not set Brev control #${id} to ${desired}.`);
  }
}

async function generateMusic({ prompt, instrumental = true, private: isPrivate = true } = {}) {
  const normalizedPrompt = validatePrompt(prompt);
  const session = await openBrev();

  try {
    const { page } = session;

    await ensureGeneratorPage(page);

    const textarea = page.locator("textarea").first();
    await textarea.fill(normalizedPrompt);

    await setSwitch(page, "instrumental", Boolean(instrumental));
    await setSwitch(page, "private", Boolean(isPrivate));

    const generateButton = page.getByRole("button", { name: "Generate Music" });

    if (!(await generateButton.count())) {
      throw new Error("Brev Generate Music button was not found.");
    }

    await generateButton.first().click();

    return {
      success: true,
      submitted: true,
      prompt: normalizedPrompt,
      promptLength: normalizedPrompt.length,
      instrumental: Boolean(instrumental),
      private: Boolean(isPrivate),
      message:
        "Prompt submitted to Brev.ai. Brev normally creates two songs from one generation. The session remains open until the generation request has been submitted.",
      url: page.url(),
    };
  } finally {
    await closeSession(session);
  }
}

async function inspectLibrary() {
  const session = await openBrev();
  const { page } = session;

  try {
    await page.goto("https://brev.ai/app", {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    });
    await page.waitForTimeout(2500);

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

      const elements = [...document.querySelectorAll("button, a, [role='button']")]
        .filter(visible)
        .map((el) => ({
          tag: el.tagName.toLowerCase(),
          text: (el.innerText || el.textContent || "")
            .trim()
            .replace(/\s+/g, " ")
            .slice(0, 300),
          aria: el.getAttribute("aria-label") || "",
          title: el.getAttribute("title") || "",
          href: el.getAttribute("href") || "",
          download: el.getAttribute("download") || "",
        }))
        .filter((x) => x.text || x.aria || x.title || x.href || x.download);

      const downloadCandidates = elements.filter((x) =>
        /download|save/i.test([x.text, x.aria, x.title, x.href, x.download].join(" "))
      );

      return {
        url: location.href,
        title: document.title,
        bodyText: (document.body.innerText || "").slice(0, 20000),
        elements,
        downloadCandidates,
      };
    });

    return result;
  } finally {
    await closeSession(session);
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
  inspectLibrary,
  prepareSession,
  generateMusic,
  MAX_PROMPT_LENGTH,
};
