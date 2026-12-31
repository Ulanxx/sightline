// 探针纯函数单测：RGBA 解析、Alpha 向上合成、WCAG 2.1 对比度与 Before/After 对比器
import { describe, expect, it } from "vitest";
import { compositeOver, contrastRatio, parseCssColor, toHex } from "../packages/probe/src/color";
import { compareRuns } from "../packages/cli/src/compare";
import type { AuditRun, Finding } from "../packages/probe/src/types";

describe("color & WCAG contrast", () => {
  it("parses rgb/rgba/transparent strings including modern slash syntax", () => {
    expect(parseCssColor("rgb(17, 24, 39)")).toEqual({ r: 17, g: 24, b: 39, a: 1 });
    expect(parseCssColor("rgba(255, 255, 255, 0.5)")).toEqual({ r: 255, g: 255, b: 255, a: 0.5 });
    expect(parseCssColor("rgb(20 30 40 / 50%)")).toEqual({ r: 20, g: 30, b: 40, a: 0.5 });
    expect(parseCssColor("transparent")).toEqual({ r: 0, g: 0, b: 0, a: 0 });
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
