const { chromium } = require("playwright");

const BREV_URL = process.env.TARVIS_BREV_URL || "https://brev.ai/";
const PROFILE_DIR =
  process.env.TARVIS_BREV_PROFILE_DIR ||
  require("path").join(process.cwd(), "data", "brev-browser");
const CDP_URL = process.env.TARVIS_BREV_CDP_URL || "";

const MAX_PROMPT_LENGTH = 400;

async function isCdpReady(url) {
  try {
    const response = await fetch(url);
    return response.ok;
  } catch {
    return false;
  }
}

function getEdgePath() {
  const path = require("path");
  const fs = require("fs");

  const candidates = [
    process.env.TARVIS_BREV_EDGE_PATH,
    process.env.ProgramFiles &&
      path.join(
        process.env.ProgramFiles,
        "Microsoft",
        "Edge",
        "Application",
        "msedge.exe"
      ),
    process.env["ProgramFiles(x86)"] &&
      path.join(
        process.env["ProgramFiles(x86)"],
        "Microsoft",
        "Edge",
        "Application",
        "msedge.exe"
      ),
  ].filter(Boolean);

  const edgePath = candidates.find((candidate) => fs.existsSync(candidate));

  if (!edgePath) {
    throw new Error(
      "Microsoft Edge was not found. Set TARVIS_BREV_EDGE_PATH to the msedge.exe path."
    );
  }

  return edgePath;
}

async function ensureCdpBrowser() {
  const cdpUrl = CDP_URL || "http://127.0.0.1:9222";

  if (await isCdpReady(cdpUrl)) {
    return cdpUrl;
  }

  if (CDP_URL) {
    throw new Error(
      `Brev CDP is configured at ${CDP_URL}, but no browser is listening there.`
    );
  }

  const path = require("path");
  const { spawn } = require("child_process");
  const edgePath = getEdgePath();
  const edgeProfile =
    process.env.TARVIS_BREV_EDGE_USER_DATA_DIR ||
    path.join(
      process.env.LOCALAPPDATA || require("os").homedir(),
      "Tarvis",
      "BrevEdge"
    );

  spawn(
    edgePath,
    [
      "--remote-debugging-port=9222",
      `--user-data-dir=${edgeProfile}`,
      "--no-first-run",
      "--no-default-browser-check",
      BREV_URL,
    ],
    {
      detached: true,
      stdio: "ignore",
    }
  ).unref();

  const deadline = Date.now() + 15000;

  while (Date.now() < deadline) {
    if (await isCdpReady(cdpUrl)) {
      return cdpUrl;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(
    "Tarvis started Edge, but CDP did not become available at http://127.0.0.1:9222."
  );
}

async function openContext() {
  const fs = require("fs");

  if (CDP_URL || process.env.TARVIS_BREV_AUTO_START !== "false") {
    const cdpUrl = await ensureCdpBrowser();
    const browser = await chromium.connectOverCDP(cdpUrl);
    const context = browser.contexts()[0];

    if (!context) {
      await browser.close();
      throw new Error(
        "Connected to Edge, but no browser context is available. Keep the Tarvis Brev Edge window open."
      );
    }

    return { context, browser, remote: true };
  }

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
      `Brev prompt is ${normalized.length} characters. Maximum allowed is ${MAX_PROMPT_LENGTH} characters.`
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

async function getLibrarySongs(page) {
  return page.evaluate(() => {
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

    const compactText = (el) =>
      (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ");

    return [...document.querySelectorAll("div.relative.w-full.p-2.rounded-lg.group")]
      .filter(visible)
      .map((card, index) => {
        const titleElement = card.querySelector("div[title]");
        return {
          index,
          title: titleElement?.getAttribute("title") || "",
          text: compactText(card).slice(0, 900),
        };
      })
      .filter((song) => song.title);
  });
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

async function generateAndDownload({
  prompt,
  instrumental = true,
  private: isPrivate = true,
  waitTimeoutMs = 180000,
} = {}) {
  const normalizedPrompt = validatePrompt(prompt);
  const timeout = Math.max(30000, Math.min(600000, Number(waitTimeoutMs) || 180000));

  const beforeSession = await openBrev();
  let beforeSongs;
  try {
    beforeSongs = await getLibrarySongs(beforeSession.page);
  } finally {
    await closeSession(beforeSession);
  }

  const generation = await generateMusic({
    prompt: normalizedPrompt,
    instrumental,
    private: isPrivate,
  });

  const deadline = Date.now() + timeout;
  let afterSongs = [];
  let newSongs = [];

  while (Date.now() < deadline) {
    const session = await openBrev();
    try {
      afterSongs = await getLibrarySongs(session.page);
    } finally {
      await closeSession(session);
    }

    const beforeCounts = new Map();
    for (const song of beforeSongs) {
      const key = song.title + "\n" + song.text;
      beforeCounts.set(key, (beforeCounts.get(key) || 0) + 1);
    }

    const remaining = new Map(beforeCounts);
    newSongs = [];
    for (const song of afterSongs) {
      const key = song.title + "\n" + song.text;
      const count = remaining.get(key) || 0;
      if (count > 0) {
        remaining.set(key, count - 1);
      } else {
        newSongs.push(song);
      }
    }

    if (newSongs.length >= 2) break;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }

  if (newSongs.length < 2) {
    return {
      success: false,
      generated: generation,
      reason: "Brev generation was submitted, but two new library songs did not appear before the timeout.",
      beforeSongs,
      latestSongs: afterSongs,
      newSongs,
      waitTimeoutMs: timeout,
    };
  }

  const download = await downloadSongs({ songTitles: newSongs.slice(0, 2).map((song) => song.title) });
  return {
    success: Boolean(download.success),
    generation,
    generatedSongs: newSongs.slice(0, 2),
    download,
  };
}

async function downloadSongs({ songTitles } = {}) {
  const session = await openBrev();
  const { page } = session;

  try {
    await page.goto("https://brev.ai/app", {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    });
    await page.waitForTimeout(2500);

    const downloadButton = page.getByRole("button", { name: "Download Songs" });

    if (!(await downloadButton.count())) {
      throw new Error("Brev Download Songs button was not found.");
    }

    const downloadDir = require("path").join(process.cwd(), "data", "brev-downloads");
    await require("fs").promises.mkdir(downloadDir, { recursive: true });

    const downloads = [];
    const downloadErrors = [];
    const pendingDownloads = [];

    const captureDownload = async (download) => {
      try {
        const filename = download.suggestedFilename();
        const uniqueFilename = Date.now() + "-" + filename;
        const targetPath = require("path").join(downloadDir, uniqueFilename);
        await download.saveAs(targetPath);
        downloads.push({ filename: uniqueFilename, originalFilename: filename, path: targetPath, url: download.url() });
      } catch (error) {
        downloadErrors.push(error.message);
      }
    };

    const downloadHandler = (download) => {
      pendingDownloads.push(captureDownload(download));
    };

    // Brev may initiate the file download from a popup instead of the library page.
    page.on("download", downloadHandler);
    page.on("popup", (popup) => {
      popup.on("download", downloadHandler);
    });

    const popupPromise = page.waitForEvent("popup", { timeout: 5000 }).catch(() => null);

    await downloadButton.first().click();
    await page.waitForTimeout(1000);

    const selectorState = await page.evaluate(() => {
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

      const compactText = (el) =>
        (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ");

      const describe = (el) => ({
        tag: el.tagName.toLowerCase(),
        text: compactText(el).slice(0, 500),
        role: el.getAttribute("role") || "",
        ariaLabel: el.getAttribute("aria-label") || "",
        ariaSelected: el.getAttribute("aria-selected") || "",
        ariaChecked: el.getAttribute("aria-checked") || "",
        dataState: el.getAttribute("data-state") || "",
        dataSelected: el.getAttribute("data-selected") || "",
        tabIndex: el.getAttribute("tabindex") || "",
        className: typeof el.className === "string" ? el.className : "",
        id: el.id || "",
        title: el.getAttribute("title") || "",
        onclick: el.getAttribute("onclick") || "",
        outerHTML: el.outerHTML.slice(0, 2200),
      });

      const checkboxes = [...document.querySelectorAll('input[type="checkbox"]')]
        .filter(visible)
        .map((el) => {
          let parent = el.parentElement;
          for (let i = 0; i < 4 && parent; i += 1) {
            const text = compactText(parent);
            if (text.length > 10) {
              return {
                checked: el.checked,
                text: text.slice(0, 500),
                name: el.getAttribute("name") || "",
                aria: el.getAttribute("aria-label") || "",
              };
            }
            parent = parent.parentElement;
          }
          return {
            checked: el.checked,
            text: "",
            name: el.getAttribute("name") || "",
            aria: el.getAttribute("aria-label") || "",
          };
        });

      const roleCheckboxes = [...document.querySelectorAll('[role="checkbox"]')]
        .filter(visible)
        .map(describe);

      const selectedElements = [...document.querySelectorAll('[aria-selected], [data-state], [data-selected]')]
        .filter(visible)
        .map(describe)
        .filter((x) => x.text || x.ariaSelected || x.dataState || x.dataSelected);

      const songTextNodes = [...document.querySelectorAll("*")]
        .filter((el) => visible(el) && compactText(el) === "Signal Over Europa")
        .slice(0, 8)
        .map((el) => {
          const ancestors = [];
          let current = el;
          for (let i = 0; i < 6 && current; i += 1) {
            ancestors.push(describe(current));
            current = current.parentElement;
          }
          return {
            element: describe(el),
            ancestors,
          };
        });

      const candidateCards = [...document.querySelectorAll("div, li, article, button, a")]
        .filter(visible)
        .filter((el) => compactText(el).includes("Signal Over Europa"))
        .filter((el) => compactText(el).length < 900)
        .slice(0, 20)
        .map(describe);

      return {
        checkboxes,
        roleCheckboxes,
        selectedElements: selectedElements.slice(0, 50),
        songTextNodes,
        candidateCards,
        bodyText: (document.body.innerText || "").slice(0, 20000),
      };
    });

    const songs = page.locator(
      'div.relative.w-full.p-2.rounded-lg.group:has(div[title])'
    );
    const songCount = await songs.count();

    if (songCount === 0) {
      return {
        success: false,
        clicked: true,
        downloads,
        downloadErrors,
        popupOpened: false,
        popupUrl: null,
        reason: "Download selector opened, but no selectable song cards were found.",
        selectorState,
      };
    }

    const allTitles = await songs.locator("div[title]").evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("title") || "")
    );
    let selectedIndexes;
    if (Array.isArray(songTitles) && songTitles.length) {
      selectedIndexes = songTitles.map((title) => allTitles.findIndex((item) => item === title));
      if (selectedIndexes.some((index) => index < 0) || new Set(selectedIndexes).size !== selectedIndexes.length) {
        throw new Error("One or more newly generated Brev songs could not be found in the download selector.");
      }
    } else {
      selectedIndexes = Array.from({ length: Math.min(2, songCount) }, (_, index) => index);
    }
    const songsToSelect = selectedIndexes.length;
    const selectedSongs = [];

    for (const songIndex of selectedIndexes) {
      const song = songs.nth(songIndex);
      const titleElement = song.locator("div[title]").first();
      const title = await titleElement.getAttribute("title");

      const selectionControl = song.locator(
        "div.w-5.h-5.rounded-full.border"
      ).first();

      if (await selectionControl.count()) {
        await selectionControl.click();
      } else {
        throw new Error("Brev song selection control was not found.");
      }

      selectedSongs.push(title || "Untitled song");
      await page.waitForTimeout(250);
    }

    const selectedText = await page.evaluate(() =>
      (document.body.innerText || "").match(/\d+ songs selected/)?.[0] || ""
    );

    const selectorDownload = page.getByRole("button", { name: "Download", exact: true });
    if (!(await selectorDownload.count())) {
      return {
        success: false,
        clicked: true,
        selected: selectedSongs,
        selectedText,
        downloads,
        downloadErrors,
        popupOpened: false,
        popupUrl: null,
        reason: "Songs were selected, but the selector Download button was not found.",
        selectorState,
      };
    }

    const selectorPopupPromise = page.waitForEvent("popup", { timeout: 5000 }).catch(() => null);
    await selectorDownload.first().click();
    const popup = await selectorPopupPromise;
    // Brev can package multiple selected songs into one ZIP download.
    // Wait for either one ZIP, one download per selected song, or a download error.
    const downloadDeadline = Date.now() + 30000;
    const hasZipDownload = () => downloads.some(({ filename }) => /\.zip$/i.test(filename));
    while (
      downloads.length + downloadErrors.length < selectedSongs.length &&
      !hasZipDownload() &&
      Date.now() < downloadDeadline
    ) {
      await page.waitForTimeout(250);
    }
    await Promise.all(pendingDownloads);

    const result = await page.evaluate(() => ({
      url: location.href,
      title: document.title,
      bodyText: (document.body.innerText || "").slice(0, 20000),
      visibleButtons: [...document.querySelectorAll("button")]
        .filter((el) => {
          const style = window.getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          return style.visibility !== "hidden" &&
            style.display !== "none" &&
            rect.width > 0 &&
            rect.height > 0;
        })
        .map((el) => ({
          text: (el.innerText || el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 300),
          aria: el.getAttribute("aria-label") || "",
          title: el.getAttribute("title") || "",
        }))
        .filter((x) => x.text || x.aria || x.title),
    }));

    return {
      // A single ZIP can contain all selected songs, so download count need not
      // equal song count. Report success when at least one download was saved
      // and none of the captured downloads failed to save.
      success: downloads.length > 0 && downloadErrors.length === 0,
      clicked: true,
      selected: selectedSongs,
      selectedCount: songsToSelect,
      selectedText,
      downloads,
      downloadErrors,
      popupOpened: Boolean(popup),
      popupUrl: popup ? popup.url() : null,
      page: result,
    };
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
  downloadSongs,
  generateAndDownload,
  MAX_PROMPT_LENGTH,
};
