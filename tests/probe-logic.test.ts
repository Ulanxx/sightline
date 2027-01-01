// 探针与核心纯函数单测：现代 CSS 色空间解析（oklch/oklab/lab/lch/color）、WCAG 对比度、登录跳转判定与 Before/After 对比器
import { describe, expect, it } from "vitest";
import { compositeOver, contrastRatio, parseCssColor, toHex } from "../packages/probe/src/color";
import { isLoginRedirect, isValidProfileName } from "../packages/cli/src/auth";
import { compareRuns } from "../packages/cli/src/compare";
import { isLocalHostUrl } from "../packages/cli/src/runner";
import type { AuditRun, Finding } from "../packages/probe/src/types";

describe("color & WCAG contrast", () => {
  it("parses rgb/rgba/transparent/hex/hsl strings including modern slash syntax", () => {
    expect(parseCssColor("rgb(17, 24, 39)")).toEqual({ r: 17, g: 24, b: 39, a: 1 });
    expect(parseCssColor("rgba(255, 255, 255, 0.5)")).toEqual({ r: 255, g: 255, b: 255, a: 0.5 });
    expect(parseCssColor("rgb(20 30 40 / 50%)")).toEqual({ r: 20, g: 30, b: 40, a: 0.5 });
    expect(parseCssColor("transparent")).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(parseCssColor("#0f172a")).toEqual({ r: 15, g: 23, b: 42, a: 1 });
    expect(toHex(parseCssColor("hsl(0 100% 50%)")!)).toBe("#ff0000");
  });

  it("parses modern CSS Color 4 formats emitted by Tailwind v4 & Chromium (oklch/oklab/lab/lch/color)", () => {
    // Tailwind v4 bg-pink-500 经 Chromium 序列化后的 CIE lab()
    const pink = parseCssColor("lab(56.9303 76.8162 -8.07021)");
    expect(pink).not.toBeNull();
    expect(pink!.r).toBeGreaterThan(220);
    expect(pink!.g).toBeLessThan(80);
    expect(contrastRatio({ r: 255, g: 255, b: 255, a: 1 }, pink!)).toBeGreaterThan(3.5);

    // oklch 暗黑背景与白字（含 none 色相）
    const darkBg = parseCssColor("oklch(0.145 0 none)");
    expect(darkBg).not.toBeNull();
    expect(darkBg!.r).toBeLessThan(20);
    expect(darkBg!.g).toBeLessThan(20);

    const lightFg = parseCssColor("oklab(0.98 0 0 / 90%)");
    expect(lightFg).not.toBeNull();
    expect(lightFg!.a).toBeCloseTo(0.9, 2);
    expect(lightFg!.r).toBeGreaterThan(240);

    const srgb = parseCssColor("color(srgb 0 0.5 1 / 0.5)");
    expect(srgb).not.toBeNull();
    expect(Math.round(srgb!.g)).toBe(128);
    expect(srgb!.a).toBeCloseTo(0.5, 2);

    const p3 = parseCssColor("color(display-p3 1 1 1)");
    expect(p3).not.toBeNull();
    expect(toHex(p3!)).toBe("#ffffff");

    const lch = parseCssColor("lch(50 0 0)");
    expect(lch).not.toBeNull();
    expect(Math.round(lch!.r)).toBeGreaterThan(110);
    expect(Math.round(lch!.r)).toBeLessThan(130);
  });

  it("composites translucent layers accurately over opaque canvas", () => {
    const fg = { r: 0, g: 0, b: 0, a: 0.5 };
    const bg = { r: 255, g: 255, b: 255, a: 1 };
    const blended = compositeOver(fg, bg);
    expect(Math.round(blended.r)).toBe(128);
    expect(toHex(blended)).toBe("#808080");
  });

  it("computes high contrast for black-on-white and severe low contrast for dark-on-dark", () => {
    const black = { r: 0, g: 0, b: 0, a: 1 };
    const white = { r: 255, g: 255, b: 255, a: 1 };
    expect(contrastRatio(black, white)).toBeCloseTo(21, 1);

    const darkText = { r: 32, g: 38, b: 52, a: 1 };
    const darkBg = { r: 22, g: 27, b: 38, a: 1 };
    expect(contrastRatio(darkText, darkBg)).toBeLessThan(1.3);
  });
});

describe("auth redirect & host helpers", () => {
  it("detects login redirects while ignoring intentional /login audits", () => {
    expect(isLoginRedirect("http://localhost:3000/dashboard", "http://localhost:3000/login")).toBe(true);
    expect(isLoginRedirect("http://localhost:3000/settings", "http://localhost:3000/auth/signin?next=%2Fsettings")).toBe(true);
    expect(isLoginRedirect("https://app.example.com/home", "https://accounts.example.com/oauth")).toBe(true);
    expect(isLoginRedirect("http://localhost:3000/login", "http://localhost:3000/login")).toBe(false);
    expect(isLoginRedirect("http://localhost:3000/dashboard", "http://localhost:3000/dashboard?tab=overview")).toBe(false);
  });

  it("validates profile names and distinguishes local vs public hosts", () => {
    expect(isValidProfileName("localhost-3000")).toBe(true);
    expect(isValidProfileName("admin_qa.v1")).toBe(true);
    expect(isValidProfileName("../secret")).toBe(false);
    expect(isValidProfileName("/etc/passwd")).toBe(false);

    expect(isLocalHostUrl("http://localhost:3000/")).toBe(true);
    expect(isLocalHostUrl("http://127.0.0.1:5173/app")).toBe(true);
    expect(isLocalHostUrl("https://tailwindcss.com/")).toBe(false);
  });
});

describe("compareRuns", () => {
  const makeFinding = (id: string, viewport: string, rule: Finding["rule"], selector: string): Finding => ({
    id,
    viewport,
    scheme: viewport.includes("dark") ? "dark" : "light",
    rule,
    severity: "critical",
    selector,
    textSnippet: "sample",
    box: { x: 10, y: 10, w: 100, h: 32 },
    positionType: "normal",
    measured: {},
    summary: "test",
    hint: "fix",
  });

  const makeRun = (runId: string, findings: Finding[]): AuditRun => ({
    runId,
    url: "http://127.0.0.1:3000",
    timestamp: new Date().toISOString(),
    durationMs: 1200,
    browserPath: "/usr/bin/chrome",
    viewports: [],
    steps: [],
    summary: { total: findings.length, critical: findings.length, warning: 0, byViewport: {} },
    findings,
  });

  it("classifies fixed, remaining, and regressions cleanly", () => {
    const before = makeRun("r1", [
      makeFinding("a1", "mobile-light", "horizontal-overflow", "#pricing"),
      makeFinding("a2", "desktop-dark", "severe-contrast-break", "#btn-cta"),
    ]);
    const after = makeRun("r2", [
      makeFinding("b1", "desktop-dark", "severe-contrast-break", "#btn-cta"),
      makeFinding("b2", "narrow-light", "clipped-or-out-of-bounds", "#hero-btn"),
    ]);

    const diff = compareRuns(before, after);
    expect(diff.summary).toEqual({
      beforeTotal: 2,
      afterTotal: 2,
      fixedCount: 1,
      remainingCount: 1,
      regressionCount: 1,
    });
    expect(diff.fixed[0].selector).toBe("#pricing");
    expect(diff.remaining[0].selector).toBe("#btn-cta");
    expect(diff.regressions[0].selector).toBe("#hero-btn");
  });
});
