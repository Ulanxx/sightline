// 多视口并发视觉验收引擎（playwright-core + 本机 Chrome + 两段安全暗黑探测 + 串行任务队列）
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import {
  parseCssColor,
  PROBE_IIFE_SOURCE,
  relativeLuminance,
  type ActionStep,
  type AuditRun,
  type DarkStylesheetHooks,
  type DomProbeResult,
  type Finding,
  type RawDomFinding,
  type RootVisualSignature,
  type ViewportAuditResult,
  type ViewportPreset,
} from "@sightline/probe";
import { disablePlaywrightFontWait, resolveBrowserExecutable, settleFonts } from "./browser";
import { compareRuns } from "./compare";
import { generateRunId, RunStore } from "./store";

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
  ignoreThirdPartyErrors?: boolean;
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
  await page.addScriptTag({ content: PROBE_IIFE_SOURCE });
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
    await page.evaluate(({ box, posType }) => {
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
    }, { box: finding.box, posType: finding.positionType });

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
    // 1. 先记录首屏内可交互控件未聚焦前的样式基线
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
      const selector = 'a[href], button:not([disabled]), input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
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
        // 仅检查首屏视口内且没有触发大幅滚屏的元素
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
  ignoreThirdPartyErrors?: boolean;
}): Promise<SingleViewportOutcome> {
  const { browser, url, preset, steps, runId, runDir, cropsDir, lightBaseline, ignoreThirdPartyErrors } = params;
  const started = Date.now();
  const targetOrigin = new URL(url).origin;

  const context = await browser.newContext({
    viewport: { width: preset.width, height: preset.height },
    colorScheme: preset.scheme,
    isMobile: preset.isMobile ?? false,
    hasTouch: preset.hasTouch ?? false,
    deviceScaleFactor: 1,
  });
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
    // 避免与 failed-request 重复统计典型的 Failed to load resource 控制台日志
    if (/Failed to load resource: the server responded with a status of \d+/i.test(text)) return;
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

    if (steps.length > 0) {
      await executeSteps(page, steps);
      await page.waitForLoadState("networkidle", { timeout: 2000 }).catch(() => {});
    }
    await page.waitForTimeout(140);

    let probe = await runInjectedProbe(page, preset.scheme, preset.width);
    let darkActivation: ViewportAuditResult["darkActivation"] = preset.scheme === "dark" ? "media" : undefined;
    let status: ViewportAuditResult["status"] = "ok";

    // 暗黑模式两段安全触发（已拍板 3B）：严格匹配根级暗黑选择器 + 二次校验底色确实变暗，否则回滚并标 single-theme 去重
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
          // 回滚误触发的根属性/类（例如只是局部按钮用到了 .dark），恢复干净状态并标为单主题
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

    // 截取整页干净 PNG（早于键盘 Tab 探针，防止焦点框和滚动污染截图）
    await page.screenshot({ path: screenshotPath, fullPage: true, timeout: 15000 });

    const findings: Finding[] = [];
    if (status !== "single-theme") {
      // 若同一张图片的 404 已被 broken-image 精准定位，跳过重复的 failed-request 降噪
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

      // 合并 DOM 探针 + 运行时错误 + 去重后的失败请求
      const combinedRaw: RawDomFinding[] = [
        ...probe.findings,
        ...runtimeErrors.slice(0, 6),
        ...dedupedFailed.slice(0, 8),
      ];

      // 逐条分配稳定 ID 并为带坐标的缺陷截取红框局部图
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

      // 截屏全部完成后再执行首屏键盘 Tab 焦点探针（桌面/窄屏视口）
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

/** 执行一次完整的多视口视觉验收（受全局串行队列保护） */
export async function runAudit(options: RunAuditOptions): Promise<AuditRun> {
  return auditQueue.enqueue(async () => {
    disablePlaywrightFontWait();
    const url = normalizeTargetUrl(options.url);
    const presets = options.viewports?.length ? options.viewports : DEFAULT_VIEWPORTS;
    const steps = options.steps ?? [];
    const browserPath = resolveBrowserExecutable();
    const runId = generateRunId();
    const { dir: runDir, cropsDir } = options.store.prepareRunDir(runId);
    const started = Date.now();

    const browser = await chromium.launch({
      headless: true,
      executablePath: browserPath,
    });

    try {
      // 第一波并发跑所有 light 视口（拿到 desktop-light 视觉签名供 dark 两段安全比对）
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
            ignoreThirdPartyErrors: options.ignoreThirdPartyErrors,
          }),
        ),
      );

      const lightBaseline =
        lightOutcomes.find((o) => o.result.id === "desktop-light")?.rootSignature ??
        lightOutcomes[0]?.rootSignature;

      // 第二波并发跑所有 dark 视口（传入亮色基线以便安全触发与 single-theme 去重）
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
            ignoreThirdPartyErrors: options.ignoreThirdPartyErrors,
          }),
        ),
      );

      const outcomeById = new Map<string, SingleViewportOutcome>();
      for (const o of [...lightOutcomes, ...darkOutcomes]) {
        outcomeById.set(o.result.id, o);
      }

      // 按预设原始顺序组装输出
      const viewports: ViewportAuditResult[] = [];
      const findings: Finding[] = [];
      const byViewport: AuditRun["summary"]["byViewport"] = {};

      for (const preset of presets) {
        const outcome = outcomeById.get(preset.id);
        if (!outcome) continue;
        viewports.push(outcome.result);
        findings.push(...outcome.findings);
        byViewport[preset.id] = {
          total: outcome.result.findingCount,
          critical: outcome.result.criticalCount,
          warning: outcome.result.warningCount,
          status: outcome.result.status,
        };
      }

      const critical = findings.filter((f) => f.severity === "critical").length;
      const warning = findings.filter((f) => f.severity === "warning").length;

      // 自动对比同 URL 的最近一次历史扫描，CLI 与 MCP 直接输出增量变化
      const previousSameUrl = options.store.listRuns({ url, limit: 1 })[0];

      const run: AuditRun = {
        runId,
        url,
        timestamp: new Date().toISOString(),
        durationMs: Date.now() - started,
        browserPath,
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

      options.store.saveManifest(run);
      return run;
    } finally {
      await browser.close().catch(() => {});
    }
  });
}
