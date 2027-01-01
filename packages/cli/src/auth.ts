// 本地登录态管理（~/.cache/sightline/auth，0700/0600 严格权限与路径隔离）
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium } from "playwright-core";
import type { AuthProfileSummary } from "@sightline/probe";
import { resolveBrowserExecutable } from "./browser";

const PROFILE_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;

export function defaultAuthDir(): string {
  if (process.env.SIGHTLINE_AUTH_DIR) return process.env.SIGHTLINE_AUTH_DIR;
  return join(homedir(), ".cache", "sightline", "auth");
}

export function isValidProfileName(name: string): boolean {
  return PROFILE_NAME_RE.test(name) && !name.includes("..");
}

export function sanitizeProfileName(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[^a-z0-9]+|[-_.]+$/g, "")
    .slice(0, 80);
  return cleaned || "default";
}

/** 按目标 URL 的 Origin 生成稳定的默认 profile 名（如 localhost-3000 / app.example.com） */
export function defaultProfileNameForUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  const hostPort = parsed.port ? `${parsed.hostname}-${parsed.port}` : parsed.hostname;
  return sanitizeProfileName(hostPort);
}

/** 判断加载登录态后是否被重定向到登录页（源 URL 本身就是登录页时不触发） */
export function isLoginRedirect(initialUrl: string, finalUrl: string): boolean {
  try {
    const init = new URL(initialUrl);
    const fin = new URL(finalUrl);
    const loginPathRe = /\/(login|signin|sign-in|log-in|auth\/login|auth\/signin|sso|oauth\/authorize|session\/new)(\/|$)/i;
    if (loginPathRe.test(init.pathname)) return false;

    if (loginPathRe.test(fin.pathname)) return true;

    // 跳转到独立 SSO / 认证子域（如 accounts.xxx / id.xxx / auth.xxx）
    if (fin.origin !== init.origin && /^(accounts|auth|id|login|sso)\./i.test(fin.hostname)) {
      return true;
    }

    // 路径变化且带有典型登录后回跳参数（redirect / callbackUrl / returnTo / next）
    if (fin.pathname !== init.pathname) {
      const hasBounceParam = ["redirect", "redirect_to", "redirect_uri", "callbackUrl", "returnTo", "return_to", "next"].some(
        (k) => fin.searchParams.has(k),
      );
      if (hasBounceParam && /auth|login|sign|account|session|sso/i.test(`${fin.hostname}${fin.pathname}`)) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

interface PlaywrightStorageState {
  cookies?: Array<{ domain?: string }>;
  origins?: Array<{ origin?: string }>;
}

function summarizeStorageState(name: string, filePath: string, parsed: PlaywrightStorageState): AuthProfileSummary {
  const originSet = new Set<string>();
  for (const o of parsed.origins ?? []) {
    if (typeof o?.origin === "string" && o.origin) originSet.add(o.origin);
  }
  for (const c of parsed.cookies ?? []) {
    if (typeof c?.domain === "string" && c.domain) {
      originSet.add(c.domain.replace(/^\./, ""));
    }
  }
  const st = statSync(filePath);
  return {
    name,
    origins: Array.from(originSet).slice(0, 12),
    cookieCount: Array.isArray(parsed.cookies) ? parsed.cookies.length : 0,
    updatedAt: st.mtime.toISOString(),
  };
}

export interface ResolvedAuth {
  profileName: string;
  storageStatePath: string;
}

export class AuthStore {
  readonly rootDir: string;

  constructor(rootDir = defaultAuthDir()) {
    this.rootDir = rootDir;
    mkdirSync(this.rootDir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(this.rootDir, 0o700);
    } catch {
      // 忽略非 POSIX 文件系统权限调整失败
    }
  }

  profilePath(name: string): string {
    if (!isValidProfileName(name)) {
      throw new Error(`非法的登录态名称：${name}（仅允许字母、数字、点、短横线与下划线）`);
    }
    return join(this.rootDir, `${name}.json`);
  }

  saveStorageState(name: string, state: unknown): AuthProfileSummary {
    const safeName = sanitizeProfileName(name);
    const file = this.profilePath(safeName);
    writeFileSync(file, JSON.stringify(state, null, 2), { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(file, 0o600);
    } catch {
      // 忽略非 POSIX 权限设置失败
    }
    return summarizeStorageState(safeName, file, (state ?? {}) as PlaywrightStorageState);
  }

  listProfiles(): AuthProfileSummary[] {
    if (!existsSync(this.rootDir)) return [];
    const out: AuthProfileSummary[] = [];
    for (const entry of readdirSync(this.rootDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const name = entry.name.slice(0, -".json".length);
      if (!isValidProfileName(name)) continue;
      const file = join(this.rootDir, entry.name);
      try {
        const parsed = JSON.parse(readFileSync(file, "utf8")) as PlaywrightStorageState;
        out.push(summarizeStorageState(name, file, parsed));
      } catch {
        // 跳过损坏文件
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  clearProfile(name: string): boolean {
    const file = this.profilePath(name);
    if (!existsSync(file)) return false;
    rmSync(file, { force: true });
    return true;
  }

  clearAll(): number {
    if (!existsSync(this.rootDir)) return 0;
    let count = 0;
    for (const p of this.listProfiles()) {
      if (this.clearProfile(p.name)) count += 1;
    }
    return count;
  }

  /**
   * 按严格路径边界解析登录态：
   * - "none" -> 匿名扫描
   * - undefined / "auto" -> 按目标 URL 的 Origin 自动查找本机 profile，无则静默匿名
   * - 任意文件路径 -> 仅在 allowArbitraryPath === true（仅 CLI --auth）时允许，且只返回脱敏后的 basename
   * - 命名 profile -> 仅在 AuthStore 目录内查找，显式指定但不存在时直接报错提醒
   */
  resolveAuth(options: { url: string; auth?: string; allowArbitraryPath?: boolean }): ResolvedAuth | null {
    const raw = (options.auth ?? "auto").trim();
    if (!raw || raw === "auto") {
      const autoName = defaultProfileNameForUrl(options.url);
      const file = join(this.rootDir, `${autoName}.json`);
      if (!existsSync(file)) return null;
      return { profileName: autoName, storageStatePath: file };
    }
    if (raw === "none") return null;

    const looksLikePath =
      raw.includes("/") || raw.includes("\\") || raw.endsWith(".json") || raw.startsWith(".");
    if (looksLikePath) {
      if (!options.allowArbitraryPath) {
        throw new Error(
          `安全限制：仅本机 CLI --auth 支持加载外部文件路径；API / MCP / 配置文件请使用 "auto"、"none" 或命名 profile。`,
        );
      }
      const absPath = resolve(raw);
      if (!existsSync(absPath)) {
        throw new Error(`找不到登录态文件：${absPath}`);
      }
      try {
        const parsed = JSON.parse(readFileSync(absPath, "utf8")) as PlaywrightStorageState;
        if (!parsed || typeof parsed !== "object" || (!Array.isArray(parsed.cookies) && !Array.isArray(parsed.origins))) {
          throw new Error("格式不是有效的 Playwright storageState JSON");
        }
      } catch (err) {
        throw new Error(`登录态文件解析失败（${absPath}）：${err instanceof Error ? err.message : String(err)}`);
      }
      const base = basename(absPath, ".json");
      return { profileName: sanitizeProfileName(base), storageStatePath: absPath };
    }

    const file = this.profilePath(raw);
    if (!existsSync(file)) {
      throw new Error(`未找到名为 "${raw}" 的本机登录态，请先运行：sightline auth <url> --name ${raw}`);
    }
    return { profileName: raw, storageStatePath: file };
  }
}

/** 启动可见 Chrome 让用户手动登录一次，并保存 Playwright storageState 到本机私有缓存 */
export async function captureAuthProfile(options: {
  url: string;
  name?: string;
  authStore?: AuthStore;
  timeoutSec?: number;
}): Promise<AuthProfileSummary> {
  const store = options.authStore ?? new AuthStore();
  const profileName = options.name ? sanitizeProfileName(options.name) : defaultProfileNameForUrl(options.url);
  const browserPath = resolveBrowserExecutable();

  const browser = await chromium.launch({
    headless: false,
    executablePath: browserPath,
  });

  const context = await browser.newContext({ viewport: { width: 1280, height: 840 } });
  const page = await context.newPage();

  try {
    await page.goto(options.url, { waitUntil: "domcontentloaded", timeout: 20000 });
    console.log(`\nSightline Auth · 已打开浏览器：${options.url}`);
    console.log(`请在浏览器窗口中完成登录，然后回到终端按 Enter 保存登录态（profile: ${profileName}）。`);
    console.log(`按 Ctrl+C 或直接关闭浏览器窗口可取消。\n`);

    const timeoutMs = Math.max(10, options.timeoutSec ?? 300) * 1000;
    let savedByEnter = false;

    await new Promise<void>((resolveWait, rejectWait) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const timer = setTimeout(() => {
        cleanup();
        rejectWait(new Error(`等待登录超时（${Math.round(timeoutMs / 1000)}s）`));
      }, timeoutMs);

      const onClose = () => {
        cleanup();
        resolveWait();
      };

      const cleanup = () => {
        clearTimeout(timer);
        rl.close();
        browser.off("disconnected", onClose);
      };

      browser.once("disconnected", onClose);
      rl.once("line", () => {
        savedByEnter = true;
        cleanup();
        resolveWait();
      });
    });

    if (!savedByEnter && !browser.isConnected()) {
      throw new Error("浏览器窗口已关闭，已取消保存登录态。");
    }

    const state = await context.storageState();
    return store.saveStorageState(profileName, state);
  } finally {
    await browser.close().catch(() => {});
  }
}
