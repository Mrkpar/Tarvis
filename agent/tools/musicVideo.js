const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { createMusicPlan } = require("./musicDirector");
const { generateAndDownload } = require("./brev");
const codingWorker = require("./codingWorker");

const MAX_GENERATIONS_PER_RUN = 20;
const MAX_ARCHIVE_BYTES = 80 * 1024 * 1024;
const SHADOW_ROOT = process.env.TARVIS_MUSIC_VIDEO_ROOT || "C:\\code\\Tarvis\\data\\music-projects";

function slugify(value) {
  return String(value || "moodtide-project")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "moodtide-project";
}

function escapeXml(value) {
  return String(value).replace(/[<>&'"]/g, (char) => ({
    "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;",
  })[char]);
}

function buildMoodSvg({ request, mood }) {
  const text = (String(mood || "") + " " + String(request || "")).toLowerCase();
  const storm = /rain|storm|thunder|lightning|eső|vihar|mennydörgés|blitz|regen|gewitter/.test(text);
  const night = /night|dark|sleep|ambient|space|neon|éj|éjszaka|nacht/.test(text);
  const title = escapeXml(String(mood || request || "Moodtide").slice(0, 90));
  const skyTop = storm ? "#071421" : night ? "#080d27" : "#182b48";
  const skyBottom = storm ? "#1b3c51" : night ? "#24234d" : "#c06b62";
  const clouds = storm
    ? '<g fill="#101f30" opacity=".95"><path d="M0 390 Q90 290 210 345 Q260 250 380 320 Q470 240 580 325 Q700 250 810 330 Q930 225 1050 320 Q1170 260 1300 330 Q1450 250 1580 330 Q1740 270 1920 340 L1920 600 L0 600Z"/><path d="M0 470 Q180 380 330 435 Q500 340 650 430 Q820 350 980 435 Q1160 355 1320 440 Q1510 355 1690 440 Q1810 400 1920 430 L1920 650 L0 650Z" fill="#172b3c"/></g>'
    : '<g fill="#121a35" opacity=".5"><path d="M0 430 Q200 300 390 410 T780 390 T1170 410 T1560 370 T1920 420 L1920 650 L0 650Z"/></g>';
  const rain = storm ? Array.from({ length: 180 }, (_, i) => {
    const x = (i * 137 + 29) % 1980 - 30;
    const y = (i * 83 + 17) % 1050 - 30;
    const len = 18 + (i % 7) * 4;
    return '<path d="M' + x + ' ' + y + ' l-13 ' + len + '" stroke="#c9e7f5" stroke-width="' + (i % 3 === 0 ? 2 : 1) + '" opacity="' + (0.12 + (i % 5) * 0.025) + '"/>';
  }).join("") : "";
  const lightning = storm
    ? '<g fill="#e7f6ff" opacity=".7"><path d="M1370 255 L1325 355 L1360 347 L1328 425 L1402 326 L1368 334Z"/><path d="M1495 310 L1470 365 L1490 360 L1470 410 L1517 351 L1497 355Z" opacity=".35"/></g>'
    : "";
  const horizon = storm
    ? '<path d="M0 675 Q120 650 240 680 T480 675 T720 685 T960 670 T1200 682 T1440 670 T1680 682 T1920 675 L1920 1080 L0 1080Z" fill="#071724"/><path d="M0 760 Q150 725 300 765 T600 755 T900 770 T1200 755 T1500 770 T1800 750 L1920 760" fill="none" stroke="#6ba4b8" stroke-width="4" opacity=".5"/><path d="M0 850 Q180 820 360 855 T720 850 T1080 865 T1440 845 T1800 860 L1920 850" fill="none" stroke="#477c92" stroke-width="3" opacity=".45"/>'
    : '<path d="M0 700 Q200 630 420 700 T850 690 T1280 700 T1660 675 T1920 700 L1920 1080 L0 1080Z" fill="#0a1226"/><circle cx="1450" cy="500" r="130" fill="#ffc6a1" opacity=".14"/><circle cx="1450" cy="500" r="85" fill="#ffd9b8" opacity=".18"/>';
  const stars = storm ? "" : Array.from({ length: 90 }, (_, i) => {
    const x = (i * 197 + 41) % 1920;
    const y = (i * 71 + 23) % 580;
    return '<circle cx="' + x + '" cy="' + y + '" r="' + (i % 5 === 0 ? 2 : 1) + '" fill="#fff2dc" opacity="' + (0.25 + (i % 6) * 0.1) + '"/>';
  }).join("");

  return '<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">' +
    '<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + skyTop + '"/><stop offset="1" stop-color="' + skyBottom + '"/></linearGradient><radialGradient id="glow"><stop offset="0" stop-color="#6ca3b9" stop-opacity=".28"/><stop offset="1" stop-color="#6ca3b9" stop-opacity="0"/></radialGradient></defs>' +
    '<rect width="1920" height="1080" fill="url(#sky)"/><ellipse cx="1000" cy="500" rx="900" ry="500" fill="url(#glow)"/>' +
    stars + clouds + lightning + horizon + '<g>' + rain + '</g><rect width="1920" height="1080" fill="#020611" opacity=".12"/>' +
    '<text x="84" y="1000" font-family="Segoe UI,Arial,sans-serif" font-size="25" letter-spacing="7" fill="#e9f0f7" opacity=".65">MOODTIDE · ' + title + '</text></svg>';
}

function buildRainSvg({ request, mood }) {
  const text = (String(mood || "") + " " + String(request || "")).toLowerCase();
  const storm = /rain|storm|thunder|lightning|eső|vihar|mennydörgés|blitz|regen|gewitter/.test(text);
  const drops = storm ? Array.from({ length: 260 }, (_, i) => {
    const x = (i * 137 + 29) % 1980 - 30;
    const y = (i * 83 + 17) % 1110 - 30;
    const len = 20 + (i % 8) * 5;
    return '<path d="M' + x + ' ' + y + ' l-15 ' + len + '" stroke="#d8efff" stroke-width="' + (i % 4 === 0 ? 2 : 1) + '" stroke-linecap="round" opacity="' + (0.18 + (i % 6) * 0.035) + '"/>';
  }).join("") : "";
  return '<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">' + drops + '</svg>';
}

async function uploadBufferToShadow(targetPath, buffer, signal) {
  if (buffer.length > MAX_ARCHIVE_BYTES) {
    throw new Error("Input file exceeds the 80 MiB upload limit: " + targetPath);
  }
  return codingWorker.writeFileBase64(targetPath, buffer.toString("base64"), signal);
}

async function createMusicVideo({
  request,
  mood = "auto",
  durationMinutes = 60,
  testMode = true,
  instrumental = true,
  private: isPrivate = true,
  waitTimeoutMs = 180000,
} = {}, options = {}) {
  if (typeof request !== "string" || !request.trim()) {
    throw new Error("Describe the playlist mood before generating music.");
  }
  if (!codingWorker.enabled()) {
    throw new Error("Music video generation requires the Shadow coding worker, but TARVIS_CODING_WORKER_URL is not configured.");
  }

  const effectiveDuration = testMode ? 12 : Math.max(1, Math.min(240, Number(durationMinutes) || 60));
  const plan = await createMusicPlan({ request: request.trim(), durationMinutes: effectiveDuration, trackMinutes: 3 });
  const prompts = testMode ? plan.prompts.slice(0, 2) : plan.prompts;
  if (prompts.length < 2) throw new Error("A video test needs two distinct Brev prompts.");
  if (prompts.length > MAX_GENERATIONS_PER_RUN) {
    throw new Error("The plan requires " + prompts.length + " generations; the safety limit is " + MAX_GENERATIONS_PER_RUN + " per run.");
  }

  const projectId = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14) + "-" +
    slugify(mood === "auto" ? request : mood) + "-" + crypto.randomBytes(3).toString("hex");
  const localRoot = path.resolve(process.cwd(), "data", "music-projects", projectId);
  await fs.promises.mkdir(path.join(localRoot, "source"), { recursive: true });

  const shadowProject = path.win32.join(SHADOW_ROOT, projectId);
  const shadowSource = path.win32.join(shadowProject, "source");
  const generations = [];
  const uploads = [];

  for (let index = 0; index < prompts.length; index += 1) {
    if (options.signal && options.signal.aborted) throw new Error("Music video generation was cancelled.");
    const generated = await generateAndDownload({
      prompt: prompts[index],
      instrumental,
      private: isPrivate,
      waitTimeoutMs,
    });
    if (!generated.success) {
      throw new Error("Brev generation " + (index + 1) + " failed: " +
        (generated.reason || (generated.download && generated.download.reason) || "unknown error"));
    }

    const zipDownloads = (generated.download && generated.download.downloads || [])
      .filter((item) => /\.zip$/i.test(item.filename || item.path || ""));
    if (!zipDownloads.length) {
      throw new Error("Brev generation " + (index + 1) + " succeeded but did not return a ZIP archive.");
    }

    const sourcePath = path.resolve(zipDownloads[0].path);
    const buffer = await fs.promises.readFile(sourcePath);
    const target = path.win32.join(shadowSource, "generation-" + String(index + 1).padStart(2, "0") + ".zip");
    await uploadBufferToShadow(target, buffer, options.signal);
    uploads.push({ generation: index + 1, bytes: buffer.length, target });
    generations.push({
      generation: index + 1,
      prompt: prompts[index],
      songs: generated.generatedSongs || [],
      archive: target,
    });
  }

  const effectiveMood = mood === "auto" ? request : mood;
  const svg = buildMoodSvg({ request, mood: effectiveMood });
  const rainSvg = buildRainSvg({ request, mood: effectiveMood });
  const localSvg = path.join(localRoot, "background.svg");
  await fs.promises.writeFile(localSvg, svg, "utf8");
  await fs.promises.writeFile(path.join(localRoot, "rain.svg"), rainSvg, "utf8");
  const shadowSvg = path.win32.join(shadowProject, "background.svg");
  const shadowRainSvg = path.win32.join(shadowProject, "rain.svg");
  await uploadBufferToShadow(shadowSvg, Buffer.from(svg, "utf8"), options.signal);
  await uploadBufferToShadow(shadowRainSvg, Buffer.from(rainSvg, "utf8"), options.signal);

  const scriptPath = path.resolve(__dirname, "..", "..", "scripts", "renderMusicVideo.ps1");
  const script = await fs.promises.readFile(scriptPath, "utf8");
  const shadowScript = path.win32.join(SHADOW_ROOT, "_renderMusicVideo.ps1");
  await uploadBufferToShadow(shadowScript, Buffer.from(script, "utf8"), options.signal);

  const command = "$ErrorActionPreference = 'Stop'; $project = '" +
    shadowProject.replace(/'/g, "''") + "'; $script = '" +
    shadowScript.replace(/'/g, "''") + "'; & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -ProjectDir $project; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }";
  const rendered = await codingWorker.runCommandLong(command, SHADOW_ROOT, 900000, options.signal);
  if (rendered.exitCode !== 0) {
    throw new Error("FFmpeg render failed (exit " + rendered.exitCode + "): " +
      String(rendered.stderr || rendered.stdout || "no diagnostic output").slice(-5000));
  }

  return {
    success: true,
    projectId,
    testMode: Boolean(testMode),
    requestedDurationMinutes: effectiveDuration,
    promptCount: prompts.length,
    expectedSongs: prompts.length * 2,
    generations,
    uploads,
    localProjectDirectory: localRoot,
    shadowProjectDirectory: shadowProject,
    outputFile: path.win32.join(shadowProject, "moodtide-video.mp4"),
    audioFile: path.win32.join(shadowProject, "combined-audio.mp3"),
    renderLog: String(rendered.stdout || "").slice(-5000),
    message: "Music was generated, downloaded, transferred to Shadow, concatenated in alternating-pair order, and rendered into an MP4. YouTube upload was not performed.",
  };
}

module.exports = { createMusicVideo, buildMoodSvg, buildRainSvg, slugify };
