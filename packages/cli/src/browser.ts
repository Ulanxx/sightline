// 自动探测本机已安装的 Chrome / Edge / Arc / Playwright 缓存浏览器（零 200MB 下载负担）
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright-core";

/** 在调用 Playwright 前调用，避免截屏无限等待远程字体 */
export function disablePlaywrightFontWait(): void {
  process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY ??= "1";
}

function macSystemBrowsers(): string[] {
  return [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Arc.app/Contents/MacOS/Arc",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  ];
}

function linuxSystemBrowsers(): string[] {
  return [
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/microsoft-edge",
  ];
}

function winSystemBrowsers(): string[] {
  const local = process.env.LOCALAPPDATA || "";
  const pf = process.env.PROGRAMFILES || "C:\\Program Files";
  const pf86 = process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)";
  return [
    join(pf, "Google", "Chrome", "Application", "chrome.exe"),
    join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
    join(local, "Google", "Chrome", "Application", "chrome.exe"),
    join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
    join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
  ];
}

function playwrightCachedBrowsers(): string[] {
  const cache =
    process.env.PLAYWRIGHT_BROWSERS_PATH ||
    (process.platform === "darwin"
      ? join(homedir(), "Library", "Caches", "ms-playwright")
      : process.platform === "win32"
        ? join(process.env.LOCALAPPDATA || homedir(), "ms-playwright")
        : join(homedir(), ".cache", "ms-playwright"));

  if (!existsSync(cache)) return [];
  const entries = readdirSync(cache);
  const found: string[] = [];

  // 优先找 chromium_headless_shell（启动最快），再找完整 chromium
  const shells = entries
    .filter((name) => /^chromium_headless_shell-\d+$/.test(name))
    .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  for (const dir of shells) {
    for (const parts of [
      ["chrome-headless-shell-mac-arm64", "chrome-headless-shell"],
      ["chrome-headless-shell-mac-x64", "chrome-headless-shell"],
      ["chrome-headless-shell-linux64", "chrome-headless-shell"],
      ["chrome-headless-shell-win64", "chrome-headless-shell.exe"],
    ]) {
      const candidate = join(cache, dir, ...parts);
      if (existsSync(candidate)) found.push(candidate);
    }
  }

  const fullDirs = entries
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  for (const dir of fullDirs) {
    for (const parts of [
      ["chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"],
      ["chrome-mac-x64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"],
      ["chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"],
      ["chrome-linux64", "chrome"],
      ["chrome-linux", "chrome"],
      ["chrome-win64", "chrome.exe"],
      ["chrome-win", "chrome.exe"],
    ]) {
      const candidate = join(cache, dir, ...parts);
      if (existsSync(candidate)) found.push(candidate);
    }
  }

  return found;
}

/** 按优先级返回可用 Chromium/Chrome 可执行路径；找不到则给出明确指引 */
export function resolveBrowserExecutable(): string {
  const override = process.env.SIGHTLINE_CHROME || process.env.CHROME_PATH;
  if (override) {
    if (existsSync(override)) return override;
    throw new Error(`指定的浏览器路径不存在：${override}`);
  }

  const systemCandidates =
    process.platform === "darwin"
      ? macSystemBrowsers()
      : process.platform === "win32"
        ? winSystemBrowsers()
        : linuxSystemBrowsers();

  for (const candidate of [...systemCandidates, ...playwrightCachedBrowsers()]) {
    if (existsSync(candidate)) return candidate;
  }

  throw new Error(
    "未在本机找到 Chrome / Edge / Chromium。请安装 Google Chrome，或通过环境变量 CHROME_PATH 指定浏览器可执行文件，或运行 npx playwright install chromium。",
  );
}

/** 等待 Web 字体就绪（带超时兜底，防止慢速字体卡死整页截屏） */
export async function settleFonts(page: Page, timeoutMs = 1500): Promise<void> {
  await page
    .evaluate(async (limit) => {
      if (!document.fonts?.ready) return;
      await Promise.race([
        document.fonts.ready,
        new Promise((resolve) => setTimeout(resolve, limit)),
      ]);
    }, timeoutMs)
    .catch(() => {});
}
