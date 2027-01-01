// 多视口并发视觉验收引擎（playwright-core + 本机 Chrome + 登录态安全注入 + 多路由共享浏览器批量验收）
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import {
  parseCssColor,
  PROBE_IIFE_SOURCE,
  relativeLuminance,
  type ActionStep,
  type AuditRun,
  type BatchRouteEntry,
  type BatchRouteInput,
  type BatchRouteResult,
  type BatchRun,
  type DarkStylesheetHooks,
  type DomProbeResult,
  type Finding,
  type RawDomFinding,
  type RootVisualSignature,
  type ViewportAuditResult,
  type ViewportPreset,
} from "@sightline/probe";
import { AuthStore, isLoginRedirect, type ResolvedAuth } from "./auth";
import { disablePlaywrightFontWait, resolveBrowserExecutable, settleFonts } from "./browser";
import { compareRuns } from "./compare";
import { generateBatchId, generateRunId, RunStore } from "./store";

export const DEFAULT_VIEWPORTS: ViewportPreset[] = [
  { id: "desktop-light", label: "Desktop · Light", width: 1440, height: 900, scheme: "light" },
  { id: "desktop-dark", label: "Desktop · Dark", width: 1440, height: 900, scheme: "dark" },
  { id: "narrow-light", label: "Narrow · Light", width: 900, height: 600, scheme: "light" },
  {
    id: "mobile-light",
    label: "Mobile · Light",
    width: 390,
    height: 844,
    scheme: "light",
    isMobile: true,
    hasTouch: true,
  },
];

export interface RunAuditOptions {
  url: string;
  viewports?: ViewportPreset[];
  steps?: ActionStep[];
  store: RunStore;
  /** undefined 时自动按主机判断：本地回环默认 false，外部公网默认 true */
  ignoreThirdPartyErrors?: boolean;
  /** 登录态配置："auto"（默认按 Origin 匹配）、"none"、命名 profile，或仅限 CLI 的 .json 文件路径 */
  auth?: string;
  authStore?: AuthStore;
  /** 严格安全边界：仅 CLI --auth 允许 true；HTTP API / MCP / 配置文件保持 false */
  allowArbitraryAuthPath?: boolean;
  /** 仅向同源请求注入的额外 HTTP 请求头（绝不透传给第三方域名） */
  headers?: Record<string, string>;
  /** 内部批量扫描专用：指定自定义 Header 允许生效的唯一 Origin（默认为目标 URL 自身 Origin） */
  headerScopeOrigin?: string;
  /** 内部批量扫描元数据 */
  batchMeta?: {
    batchId: string;
    routePath: string;
    routeLabel: string;
  };
}

export interface RunBatchAuditOptions {
  baseUrl: string;
  routes: BatchRouteInput[];
  viewports?: ViewportPreset[];
  store: RunStore;
  ignoreThirdPartyErrors?: boolean;
  auth?: string;
  authStore?: AuthStore;
  allowArbitraryAuthPath?: boolean;
  headers?: Record<string, string>;
  onRouteDone?: (route: BatchRouteResult, index: number, total: number) => void;
}

/** 规范化并校验待测 URL（仅允许 http / https，支持 localhost:3000 简写） */
export function normalizeTargetUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("URL 不能为空");
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error(`无效的 URL：${raw}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`仅支持 http/https 协议，当前为：${parsed.protocol}`);
  }
  return parsed.toString();
}

/** 判断 URL 是否属于本机开发回环地址（用于决定 ignoreThirdPartyErrors 的三端统一默认值） */
export function isLocalHostUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "[::1]" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local")
    );
  } catch {
    return false;
  }
}

/** 判断一条 console.error 是否明确由第三方域名（CORS / 网络拦截）引发 */
function isThirdPartyConsoleNoise(text: string, locationUrl: string | undefined, targetOrigin: string): boolean {
  // 1. 报错源码位置明确指向非同源脚本，且为 CORS / 网络层报错
  const isNetworkOrCorsMsg =
    /blocked by cors policy|net::err_|failed to fetch|load resource|cross-origin|access-control-allow-origin/i.test(text);
  if (locationUrl) {
    try {
      const locOrigin = new URL(locationUrl).origin;
      if (locOrigin !== targetOrigin && isNetworkOrCorsMsg) return true;
    } catch {
      // 忽略非标准 URL
    }
  }
  // 2. Chromium 标准 CORS 报错文案："Access to ... at 'https://third-party.example/...' from origin '...' has been blocked by CORS policy"
  const corsTargetMatch = text.match(/at\s+['"](https?:\/\/[^'"]+)['"][^]*?blocked by cors policy/i);
  if (corsTargetMatch) {
    try {
      if (new URL(corsTargetMatch[1]).origin !== targetOrigin) return true;
    } catch {
      // 忽略
    }
  }
  return false;
}

/** 单机并发任务队列：协调画板重扫与 MCP 调用，避免同时拉起过多浏览器实例 */
class SerialAuditQueue {
  private tail: Promise<unknown> = Promise.resolve();

  enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task, task);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

export const auditQueue = new SerialAuditQueue();

async function executeSteps(page: Page, steps: ActionStep[]): Promise<void> {
  for (const step of steps) {
    if (step.action === "click") {
      await page.locator(step.selector).first().click({ timeout: 6000 });
    } else if (step.action === "fill") {
      await page.locator(step.selector).first().fill(step.value, { timeout: 6000 });
    } else if (step.action === "press") {
      if (step.selector) {
        await page.locator(step.selector).first().press(step.key, { timeout: 6000 });
      } else {
        await page.keyboard.press(step.key);
      }
    } else if (step.action === "waitFor") {
      if (step.selector) {
        await page.locator(step.selector).first().waitFor({ timeout: 6000 });
      } else {
        await page.waitForTimeout(Math.min(5000, Math.max(50, step.ms ?? 300)));
      }
    }
    await page.waitForTimeout(120);
  }
}

interface ProbeGlobal {
  runDomProbe(opts: { scheme: "light" | "dark"; expectedWidth?: number }): DomProbeResult;
  detectDarkStylesheetHooks(): DarkStylesheetHooks;
  buildStableSelector(el: Element): string;
}

async function runInjectedProbe(
  page: Page,
  scheme: "light" | "dark",
  expectedWidth: number,
): Promise<DomProbeResult> {
  // 优先复用 context.addInitScript 预注入的探针（天然绕过严格 CSP）；仅在缺失时兜底 addScriptTag
  const hasProbe = await page.evaluate(() => Boolean((window as unknown as { __SIGHTLINE_PROBE__?: unknown }).__SIGHTLINE_PROBE__));
  if (!hasProbe) {
    await page.addScriptTag({ content: PROBE_IIFE_SOURCE });
  }
  return page.evaluate(
    ({ mode, width }) => {
      const api = (window as unknown as { __SIGHTLINE_PROBE__: ProbeGlobal }).__SIGHTLINE_PROBE__;
      return api.runDomProbe({ scheme: mode, expectedWidth: width });
    },
    { mode: scheme, width: expectedWidth },
  );
}

/** 截取单条缺陷的红框局部裁剪图（利用当前打开的页面，零原生图像库依赖） */
async function captureCroppedRedBox(
  page: Page,
  finding: Finding,
  docWidth: number,
  docHeight: number,
  outFile: string,
): Promise<boolean> {
  if (!finding.box || finding.box.w <= 0 || finding.box.h <= 0) return false;
  const pad = 42;
  const x = Math.max(0, Math.min(Math.max(0, docWidth - 40), finding.box.x - pad));
  const y = Math.max(0, Math.min(Math.max(0, docHeight - 40), finding.box.y - pad));
  const width = Math.max(40, Math.min(docWidth - x, finding.box.w + pad * 2, 720));
  const height = Math.max(40, Math.min(docHeight - y, finding.box.h + pad * 2, 460));

  try {
    await page.evaluate(
      ({ box, posType }) => {
        const overlay = document.createElement("div");
        overlay.setAttribute("data-sightline-overlay", "1");
        overlay.style.position = posType === "fixed" ? "fixed" : "absolute";
        overlay.style.left = `${box.x}px`;
        overlay.style.top = `${box.y}px`;
        overlay.style.width = `${box.w}px`;
        overlay.style.height = `${box.h}px`;
        overlay.style.border = "2.5px solid #ef4444";
        overlay.style.background = "rgba(239, 68, 68, 0.10)";
        overlay.style.boxShadow = "0 0 0 2px rgba(255,255,255,0.85)";
        overlay.style.borderRadius = "3px";
        overlay.style.pointerEvents = "none";
        overlay.style.boxSizing = "border-box";
        overlay.style.zIndex = "2147483647";
        document.body.appendChild(overlay);
      },
      { box: finding.box, posType: finding.positionType },
    );

    await page.screenshot({ path: outFile, clip: { x, y, width, height }, timeout: 8000 });
    return true;
  } catch {
    return false;
  } finally {
    await page
      .evaluate(() => {
        document.querySelectorAll("[data-sightline-overlay]").forEach((n) => n.remove());
      })
      .catch(() => {});
  }
}

/** 首屏键盘 Tab 焦点可见性探针（在截屏完成后执行，不污染页面截图） */
async function runFirstScreenFocusProbe(page: Page): Promise<RawDomFinding[]> {
  try {
    await page.evaluate(() => {
      const w = window as unknown as {
        __SL_FOCUS_BASE__?: Map<Element, string>;
        __SL_FOCUS_SIG__?: (el: Element) => string;
      };
      w.__SL_FOCUS_SIG__ = (el: Element) => {
        const s = getComputedStyle(el);
        return [
          s.outlineStyle,
          s.outlineWidth,
          s.outlineColor,
          s.boxShadow,
          s.borderColor,
          s.backgroundColor,
          s.textDecorationLine,
        ].join("|");
      };
      const map = new Map<Element, string>();
      const selector =
        'a[href], button:not([disabled]), input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
      for (const el of Array.from(document.querySelectorAll(selector))) {
        const r = el.getBoundingClientRect();
        if (r.width >= 8 && r.height >= 8 && r.top >= 0 && r.bottom <= window.innerHeight) {
          map.set(el, w.__SL_FOCUS_SIG__(el));
        }
      }
      w.__SL_FOCUS_BASE__ = map;
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    });

    const missing: RawDomFinding[] = [];
    const seen = new Set<string>();
    const maxTabs = 12;

    for (let i = 0; i < maxTabs; i += 1) {
      await page.keyboard.press("Tab");
      const hit = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body || el === document.documentElement) return null;
        const r = el.getBoundingClientRect();
        if (window.scrollY > 4 || r.top < 0 || r.bottom > window.innerHeight || r.width < 8 || r.height < 8) {
          return null;
        }
        const w = window as unknown as {
          __SL_FOCUS_BASE__?: Map<Element, string>;
          __SL_FOCUS_SIG__?: (el: Element) => string;
          __SIGHTLINE_PROBE__?: ProbeGlobal;
        };
        const before = w.__SL_FOCUS_BASE__?.get(el);
        if (!before || !w.__SL_FOCUS_SIG__) return null;
        const after = w.__SL_FOCUS_SIG__(el);
        const sel = w.__SIGHTLINE_PROBE__ ? w.__SIGHTLINE_PROBE__.buildStableSelector(el) : el.tagName.toLowerCase();
        const text = (el.textContent || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 60);
        return {
          unchanged: before === after,
          selector: sel,
          text,
          box: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
          outlineStyle: getComputedStyle(el).outlineStyle,
        };
      });

      if (!hit) continue;
      if (seen.has(hit.selector)) break;
      seen.add(hit.selector);
      if (hit.unchanged && missing.length < 4) {
        missing.push({
          rule: "missing-focus-indicator",
          severity: "warning",
          selector: hit.selector,
          textSnippet: hit.text || hit.selector,
          box: hit.box,
          positionType: "normal",
          measured: { outlineStyle: hit.outlineStyle, keyboardFocusable: true },
          summary: "No visible focus style change when tabbed via keyboard",
          hint: "Add a clear :focus-visible outline or ring so keyboard users can see focus.",
        });
      }
    }
    return missing;
  } catch {
    return [];
  }
}

/** 计算根签名中有效画布背景亮度，用来二次校验 class/attribute 暗黑切换是否真的把底色变暗 */
function effectiveBgLuminance(sig: RootVisualSignature): number {
  const body = parseCssColor(sig.bodyBg);
  const html = parseCssColor(sig.htmlBg);
  const chosen = body && body.a > 0.5 ? body : html && html.a > 0.5 ? html : { r: 255, g: 255, b: 255, a: 1 };
  return relativeLuminance(chosen);
}

interface SingleViewportOutcome {
  result: ViewportAuditResult;
  findings: Finding[];
  rootSignature?: RootVisualSignature;
  authRedirectDetected?: boolean;
  finalUrl?: string;
}

async function auditSingleViewport(params: {
  browser: Browser;
  url: string;
  preset: ViewportPreset;
  steps: ActionStep[];
  runId: string;
  runDir: string;
  cropsDir: string;
  lightBaseline?: RootVisualSignature;
  ignoreThirdPartyErrors: boolean;
  resolvedAuth: ResolvedAuth | null;
  headers?: Record<string, string>;
  headerScopeOrigin: string;
}): Promise<SingleViewportOutcome> {
  const {
    browser,
    url,
    preset,
    steps,
    runId,
    runDir,
    cropsDir,
    lightBaseline,
    ignoreThirdPartyErrors,
    resolvedAuth,
    headers,
    headerScopeOrigin,
  } = params;
  const started = Date.now();
  const targetOrigin = new URL(url).origin;

  const context = await browser.newContext({
    viewport: { width: preset.width, height: preset.height },
    colorScheme: preset.scheme,
    isMobile: preset.isMobile ?? false,
    hasTouch: preset.hasTouch ?? false,
    deviceScaleFactor: 1,
    ...(resolvedAuth ? { storageState: resolvedAuth.storageStatePath } : {}),
  });

  // 通过 CDP addInitScript 预注入纯 JS 探针：既不关闭页面自身 CSP，又能稳定运行在 GitHub/MDN 等严格 CSP 站点
  await context.addInitScript({ content: PROBE_IIFE_SOURCE });

  // 同源安全 Header 注入：仅对严格匹配 headerScopeOrigin 的请求附加自定义头，绝不向第三方域名泄露凭证
  if (headers && Object.keys(headers).length > 0) {
    await context.route("**/*", async (route) => {
      const req = route.request();
      let sameOrigin = false;
      try {
        sameOrigin = new URL(req.url()).origin === headerScopeOrigin;
      } catch {
        sameOrigin = false;
      }
      if (sameOrigin) {
        await route.continue({ headers: { ...req.headers(), ...headers } });
      } else {
        await route.continue();
      }
    });
  }

  const page = await context.newPage();
  page.setDefaultTimeout(10000);

  const runtimeErrors: RawDomFinding[] = [];
  const failedRequests: RawDomFinding[] = [];
  const seenErr = new Set<string>();

  page.on("pageerror", (err) => {
    const msg = err.message.slice(0, 180);
    if (seenErr.has(`page:${msg}`)) return;
    seenErr.add(`page:${msg}`);
    runtimeErrors.push({
      rule: "runtime-error",
      severity: "critical",
      selector: "window",
      textSnippet: msg,
      box: null,
      positionType: "normal",
      measured: { source: "pageerror" },
      summary: `Uncaught page error: ${msg}`,
      hint: "Inspect browser console stack trace and fix the runtime exception.",
    });
  });

  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text().slice(0, 180);
    if (/Failed to load resource: the server responded with a status of \d+/i.test(text)) return;
    if (ignoreThirdPartyErrors && isThirdPartyConsoleNoise(text, msg.location()?.url, targetOrigin)) return;
    if (seenErr.has(`console:${text}`)) return;
    seenErr.add(`console:${text}`);
    runtimeErrors.push({
      rule: "runtime-error",
      severity: "critical",
      selector: "console",
      textSnippet: text,
      box: null,
      positionType: "normal",
      measured: { source: "console.error" },
      summary: `Console error: ${text}`,
      hint: "Check application error logs and fix the client-side error.",
    });
  });

  page.on("response", (res) => {
    const status = res.status();
    if (status < 400) return;
    const reqUrl = res.url();
    if (ignoreThirdPartyErrors) {
      try {
        if (new URL(reqUrl).origin !== targetOrigin) return;
      } catch {
        return;
      }
    }
    const key = `http:${status}:${reqUrl}`;
    if (seenErr.has(key)) return;
    seenErr.add(key);
    failedRequests.push({
      rule: "failed-request",
      severity: status >= 500 ? "critical" : "warning",
      selector: reqUrl,
      textSnippet: `${status} ${reqUrl.slice(0, 90)}`,
      box: null,
      positionType: "normal",
      measured: { status, resourceType: res.request().resourceType() },
      summary: `HTTP ${status} loading ${res.request().resourceType()} (${reqUrl.slice(0, 72)})`,
      hint: "Verify missing asset path or failing backend endpoint.",
    });
  });

  const screenshotFile = `${preset.id}.png`;
  const screenshotPath = join(runDir, screenshotFile);
  const screenshotUrl = `/runs/${encodeURIComponent(runId)}/${encodeURIComponent(screenshotFile)}`;

  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
    await settleFonts(page, 1500);

    // 若加载了登录态（或认证头）但最终跳回了登录页：保留截屏供确认，跳过缺陷采集避免错怪业务路由
    const finalUrl = page.url();
    const hasAuthContext = Boolean(resolvedAuth) || Boolean(headers && Object.keys(headers).length > 0);
    if (hasAuthContext && isLoginRedirect(url, finalUrl)) {
      await page.screenshot({ path: screenshotPath, fullPage: true, timeout: 15000 });
      const dims = await page.evaluate(() => ({
        w: Math.max(document.documentElement.scrollWidth, window.innerWidth),
        h: Math.max(document.documentElement.scrollHeight, window.innerHeight),
      }));
      return {
        result: {
          id: preset.id,
          label: preset.label,
          width: preset.width,
          height: preset.height,
          scheme: preset.scheme,
          status: "auth-expired",
          docWidth: dims.w,
          docHeight: dims.h,
          screenshotFile,
          screenshotUrl,
          durationMs: Date.now() - started,
          findingCount: 0,
          criticalCount: 0,
          warningCount: 0,
        },
        findings: [],
        authRedirectDetected: true,
        finalUrl,
      };
    }

    if (steps.length > 0) {
      await executeSteps(page, steps);
      await page.waitForLoadState("networkidle", { timeout: 2000 }).catch(() => {});
    }
    await page.waitForTimeout(140);

    let probe = await runInjectedProbe(page, preset.scheme, preset.width);
    let darkActivation: ViewportAuditResult["darkActivation"] = preset.scheme === "dark" ? "media" : undefined;
    let status: ViewportAuditResult["status"] = "ok";

    // 暗黑模式两段安全触发（3B）：严格匹配根级暗黑选择器 + 二次校验底色确实变暗，否则回滚并标 single-theme 去重
    if (preset.scheme === "dark" && lightBaseline && probe.rootSignature.sampleHash === lightBaseline.sampleHash) {
      const hooks = await page.evaluate(() => {
        const api = (window as unknown as { __SIGHTLINE_PROBE__: ProbeGlobal }).__SIGHTLINE_PROBE__;
        return api.detectDarkStylesheetHooks();
      });

      const lightLum = effectiveBgLuminance(lightBaseline);
      let appliedMode: "data-theme-dark" | "data-color-scheme-dark" | "class-dark" | null = null;

      if (hooks.hasDataThemeDark) {
        await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
        appliedMode = "data-theme-dark";
      } else if (hooks.hasDataColorSchemeDark) {
        await page.evaluate(() => document.documentElement.setAttribute("data-color-scheme", "dark"));
        appliedMode = "data-color-scheme-dark";
      } else if (hooks.hasDarkClass) {
        await page.evaluate(() => document.documentElement.classList.add("dark"));
        appliedMode = "class-dark";
      }

      if (appliedMode) {
        await page.waitForTimeout(160);
        const candidateProbe = await runInjectedProbe(page, "dark", preset.width);
        const darkLum = effectiveBgLuminance(candidateProbe.rootSignature);
        const actuallyDarkened = darkLum < 0.35 && darkLum < lightLum - 0.08;

        if (candidateProbe.rootSignature.sampleHash !== lightBaseline.sampleHash && actuallyDarkened) {
          probe = candidateProbe;
          darkActivation = appliedMode;
        } else {
          await page.evaluate((mode) => {
            if (mode === "data-theme-dark") document.documentElement.removeAttribute("data-theme");
            else if (mode === "data-color-scheme-dark") document.documentElement.removeAttribute("data-color-scheme");
            else if (mode === "class-dark") document.documentElement.classList.remove("dark");
          }, appliedMode);
          await page.waitForTimeout(80);
          status = "single-theme";
          darkActivation = "single-theme";
        }
      } else {
        status = "single-theme";
        darkActivation = "single-theme";
      }
    }

    await page.screenshot({ path: screenshotPath, fullPage: true, timeout: 15000 });

    const findings: Finding[] = [];
    if (status !== "single-theme") {
      const brokenImgUrls = new Set(
        probe.findings
          .filter((f) => f.rule === "broken-image" && typeof f.measured.src === "string")
          .map((f) => {
            try {
              return new URL(String(f.measured.src), url).toString();
            } catch {
              return String(f.measured.src);
            }
          }),
      );
      const dedupedFailed = failedRequests.filter((f) => !brokenImgUrls.has(f.selector));

      const combinedRaw: RawDomFinding[] = [
        ...probe.findings,
        ...runtimeErrors.slice(0, 6),
        ...dedupedFailed.slice(0, 8),
      ];

      let seq = 1;
      for (const raw of combinedRaw) {
        const id = `${preset.id}-${String(seq).padStart(2, "0")}`;
        seq += 1;
        const finding: Finding = {
          ...raw,
          id,
          viewport: preset.id,
          scheme: preset.scheme,
        };
        if (finding.box) {
          const cropFile = join(cropsDir, `${id}.png`);
          const ok = await captureCroppedRedBox(page, finding, probe.docWidth, probe.docHeight, cropFile);
          if (ok) {
            finding.cropPath = cropFile;
            finding.cropUrl = `/runs/${encodeURIComponent(runId)}/crops/${encodeURIComponent(id)}.png`;
          }
        }
        findings.push(finding);
      }

      if (!preset.isMobile) {
        const focusFindings = await runFirstScreenFocusProbe(page);
        for (const raw of focusFindings) {
          const id = `${preset.id}-${String(seq).padStart(2, "0")}`;
          seq += 1;
          findings.push({
            ...raw,
            id,
            viewport: preset.id,
            scheme: preset.scheme,
          });
        }
      }
    }

    const criticalCount = findings.filter((f) => f.severity === "critical").length;
    const warningCount = findings.filter((f) => f.severity === "warning").length;

    return {
      result: {
        id: preset.id,
        label: preset.label,
        width: preset.width,
        height: preset.height,
        scheme: preset.scheme,
        darkActivation,
        status,
        docWidth: probe.docWidth,
        docHeight: probe.docHeight,
        screenshotFile,
        screenshotUrl,
        durationMs: Date.now() - started,
        findingCount: findings.length,
        criticalCount,
        warningCount,
      },
      findings,
      rootSignature: probe.rootSignature,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      result: {
        id: preset.id,
        label: preset.label,
        width: preset.width,
        height: preset.height,
        scheme: preset.scheme,
        status: "error",
        errorMessage: message,
        docWidth: preset.width,
        docHeight: preset.height,
        screenshotFile,
        screenshotUrl,
        durationMs: Date.now() - started,
        findingCount: 0,
        criticalCount: 0,
        warningCount: 0,
      },
      findings: [],
    };
  } finally {
    await context.close().catch(() => {});
  }
}

async function runAuditWithBrowser(
  options: RunAuditOptions,
  browser: Browser,
  browserPath: string,
  skipPrune = false,
): Promise<AuditRun> {
  const url = normalizeTargetUrl(options.url);
  const presets = options.viewports?.length ? options.viewports : DEFAULT_VIEWPORTS;
  const steps = options.steps ?? [];
  const authStore = options.authStore ?? new AuthStore();
  const resolvedAuth = authStore.resolveAuth({
    url,
    auth: options.auth,
    allowArbitraryPath: options.allowArbitraryAuthPath === true,
  });
  const ignoreThirdPartyErrors = options.ignoreThirdPartyErrors ?? !isLocalHostUrl(url);
  const headerScopeOrigin = options.headerScopeOrigin ?? new URL(url).origin;

  const runId = generateRunId();
  const { dir: runDir, cropsDir } = options.store.prepareRunDir(runId);
  const started = Date.now();

  const lightPresets = presets.filter((p) => p.scheme === "light");
  const darkPresets = presets.filter((p) => p.scheme === "dark");

  const lightOutcomes = await Promise.all(
    lightPresets.map((preset) =>
      auditSingleViewport({
        browser,
        url,
        preset,
        steps,
        runId,
        runDir,
        cropsDir,
        ignoreThirdPartyErrors,
        resolvedAuth,
        headers: options.headers,
        headerScopeOrigin,
      }),
    ),
  );

  const lightBaseline =
    lightOutcomes.find((o) => o.result.id === "desktop-light")?.rootSignature ?? lightOutcomes[0]?.rootSignature;

  const darkOutcomes = await Promise.all(
    darkPresets.map((preset) =>
      auditSingleViewport({
        browser,
        url,
        preset,
        steps,
        runId,
        runDir,
        cropsDir,
        lightBaseline,
        ignoreThirdPartyErrors,
        resolvedAuth,
        headers: options.headers,
        headerScopeOrigin,
      }),
    ),
  );

  const allOutcomes = [...lightOutcomes, ...darkOutcomes];
  const outcomeById = new Map<string, SingleViewportOutcome>();
  for (const o of allOutcomes) outcomeById.set(o.result.id, o);

  const redirectHit = allOutcomes.find((o) => o.authRedirectDetected);
  const authRedirectDetected = Boolean(redirectHit);

  const viewports: ViewportAuditResult[] = [];
  const findings: Finding[] = [];
  const byViewport: AuditRun["summary"]["byViewport"] = {};

  for (const preset of presets) {
    const outcome = outcomeById.get(preset.id);
    if (!outcome) continue;
    viewports.push(outcome.result);
    if (!authRedirectDetected) findings.push(...outcome.findings);
    byViewport[preset.id] = {
      total: authRedirectDetected ? 0 : outcome.result.findingCount,
      critical: authRedirectDetected ? 0 : outcome.result.criticalCount,
      warning: authRedirectDetected ? 0 : outcome.result.warningCount,
      status: outcome.result.status,
    };
  }

  const critical = findings.filter((f) => f.severity === "critical").length;
  const warning = findings.filter((f) => f.severity === "warning").length;

  // 会话过期重定向的扫描不参与历史对比，也不污染下一次有效扫描的基线
  const previousSameUrl = authRedirectDetected
    ? undefined
    : options.store.listRuns({ url, limit: 1, excludeAuthExpired: true })[0];

  const run: AuditRun = {
    runId,
    url,
    timestamp: new Date().toISOString(),
    durationMs: Date.now() - started,
    browserPath,
    ...(options.batchMeta
      ? {
          batchId: options.batchMeta.batchId,
          routePath: options.batchMeta.routePath,
          routeLabel: options.batchMeta.routeLabel,
        }
      : {}),
    ...(resolvedAuth ? { authProfile: resolvedAuth.profileName } : {}),
    ...(authRedirectDetected ? { authRedirectDetected: true, finalUrl: redirectHit?.finalUrl } : {}),
    viewports,
    steps,
    summary: {
      total: findings.length,
      critical,
      warning,
      byViewport,
    },
    findings,
  };

  if (previousSameUrl && previousSameUrl.runId !== runId) {
    const diff = compareRuns(previousSameUrl, run);
    run.comparedToPrevious = {
      previousRunId: previousSameUrl.runId,
      fixedCount: diff.summary.fixedCount,
      remainingCount: diff.summary.remainingCount,
      regressionCount: diff.summary.regressionCount,
    };
  }

  options.store.saveManifest(run, { skipPrune });
  return run;
}

/** 执行一次完整的多视口视觉验收（受全局串行队列保护） */
export async function runAudit(options: RunAuditOptions): Promise<AuditRun> {
  return auditQueue.enqueue(async () => {
    disablePlaywrightFontWait();
    const browserPath = resolveBrowserExecutable();
    const browser = await chromium.launch({
      headless: true,
      executablePath: browserPath,
    });
    try {
      return await runAuditWithBrowser(options, browser, browserPath);
    } finally {
      await browser.close().catch(() => {});
    }
  });
}

function normalizeBatchRoute(baseUrl: string, item: BatchRouteInput): {
  url: string;
  routePath: string;
  routeLabel: string;
  entry: BatchRouteEntry;
} {
  const entry: BatchRouteEntry = typeof item === "string" ? { path: item } : item;
  const rawPath = entry.path.trim();
  if (!rawPath) throw new Error("批量路由 path 不能为空");
  const isFullUrl = /^https?:\/\//i.test(rawPath);
  const fullUrl = isFullUrl ? normalizeTargetUrl(rawPath) : new URL(rawPath, baseUrl).toString();
  const parsed = new URL(fullUrl);
  const baseParsed = new URL(baseUrl);
  const routePath =
    parsed.origin === baseParsed.origin
      ? `${parsed.pathname}${parsed.search}${parsed.hash}` || "/"
      : `${parsed.host}${parsed.pathname}${parsed.search}`;
  const routeLabel = entry.label?.trim() || routePath;
  return { url: fullUrl, routePath, routeLabel, entry };
}

/** 执行多路由批量视觉验收：共享单个 Chrome 进程，按路由保存标准 AuditRun 并写出不可变 BatchRun 索引 */
export async function runBatchAudit(options: RunBatchAuditOptions): Promise<{ batch: BatchRun; runs: AuditRun[] }> {
  return auditQueue.enqueue(async () => {
    disablePlaywrightFontWait();
    const baseUrl = normalizeTargetUrl(options.baseUrl);
    if (!options.routes.length) throw new Error("批量扫描至少需要 1 条路由");
    if (options.routes.length > 20) throw new Error("单次批量扫描最多支持 20 条路由，避免上下文与磁盘过载");

    const baseOrigin = new URL(baseUrl).origin;
    const normalized = options.routes.map((r) => normalizeBatchRoute(baseUrl, r));
    const browserPath = resolveBrowserExecutable();
    const batchId = generateBatchId();
    const started = Date.now();
    const authStore = options.authStore ?? new AuthStore();

    const browser = await chromium.launch({
      headless: true,
      executablePath: browserPath,
    });

    const runs: AuditRun[] = [];
    const routeResults: BatchRouteResult[] = [];
    try {
      for (let i = 0; i < normalized.length; i += 1) {
        const item = normalized[i];
        const run = await runAuditWithBrowser(
          {
            url: item.url,
            viewports: item.entry.viewports ?? options.viewports,
            steps: item.entry.steps,
            store: options.store,
            ignoreThirdPartyErrors: options.ignoreThirdPartyErrors,
            auth: options.auth,
            authStore,
            allowArbitraryAuthPath: options.allowArbitraryAuthPath,
            // 安全隔离：自定义 Header 严格只对 baseUrl 的 Origin 生效，绝不跨源透传给异域完整 URL
            headers: options.headers,
            headerScopeOrigin: baseOrigin,
            batchMeta: {
              batchId,
              routePath: item.routePath,
              routeLabel: item.routeLabel,
            },
          },
          browser,
          browserPath,
          true,
        );
        runs.push(run);
        const routeSummary: BatchRouteResult = {
          index: i,
          url: run.url,
          routePath: item.routePath,
          routeLabel: item.routeLabel,
          runId: run.runId,
          durationMs: run.durationMs,
          total: run.summary.total,
          critical: run.summary.critical,
          warning: run.summary.warning,
          ...(run.authProfile ? { authProfile: run.authProfile } : {}),
          ...(run.authRedirectDetected ? { authRedirectDetected: true, finalUrl: run.finalUrl } : {}),
          ...(run.comparedToPrevious ? { comparedToPrevious: run.comparedToPrevious } : {}),
        };
        routeResults.push(routeSummary);
        options.onRouteDone?.(routeSummary, i, normalized.length);
      }

      const authProfiles = Array.from(new Set(routeResults.map((r) => r.authProfile).filter(Boolean)));
      const batch: BatchRun = {
        batchId,
        baseUrl,
        timestamp: new Date().toISOString(),
        durationMs: Date.now() - started,
        ...(authProfiles.length === 1 ? { authProfile: authProfiles[0] } : {}),
        routes: routeResults,
        summary: {
          totalRoutes: routeResults.length,
          cleanRoutes: routeResults.filter((r) => !r.authRedirectDetected && r.total === 0).length,
          authExpiredRoutes: routeResults.filter((r) => r.authRedirectDetected).length,
          totalFindings: routeResults.reduce((acc, r) => acc + r.total, 0),
          critical: routeResults.reduce((acc, r) => acc + r.critical, 0),
          warning: routeResults.reduce((acc, r) => acc + r.warning, 0),
          regressions: routeResults.reduce((acc, r) => acc + (r.comparedToPrevious?.regressionCount ?? 0), 0),
        },
      };

      options.store.saveBatch(batch);
      return { batch, runs };
    } finally {
      await browser.close().catch(() => {});
    }
  });
}
