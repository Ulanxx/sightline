// 零误报 DOM 视觉硬伤探针（纯浏览器端运行，无 Node/Playwright 依赖）

import { compositeOver, contrastRatio, parseCssColor, toHex, type RgbaColor } from "./color";
import { buildStableSelector } from "./selector";
import type {
  BoundingBox,
  ColorScheme,
  DarkStylesheetHooks,
  DomProbeResult,
  PositionType,
  RawDomFinding,
  RootVisualSignature,
} from "./types";

const INTERACTIVE_SELECTOR =
  'a[href], button, input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [role="tab"]';

const MAX_FINDINGS_PER_RULE = 12;

function roundBox(rect: DOMRect, posType: PositionType): BoundingBox {
  const sx = posType === "fixed" ? 0 : window.scrollX;
  const sy = posType === "fixed" ? 0 : window.scrollY;
  return {
    x: Math.round(rect.left + sx),
    y: Math.round(rect.top + sy),
    w: Math.round(rect.width),
    h: Math.round(rect.height),
  };
}

function getPositionType(el: Element): PositionType {
  let cur: Element | null = el;
  while (cur && cur !== document.documentElement) {
    const pos = getComputedStyle(cur).position;
    if (pos === "fixed") return "fixed";
    if (pos === "sticky") return "sticky";
    cur = cur.parentElement;
  }
  return "normal";
}

function isSrOnlyStyle(style: CSSStyleDeclaration, rect: DOMRect): boolean {
  if (rect.width <= 1 && rect.height <= 1 && (style.overflow === "hidden" || style.overflow === "clip")) {
    return true;
  }
  if (
    style.clip === "rect(0px, 0px, 0px, 0px)" ||
    style.clip === "rect(1px, 1px, 1px, 1px)" ||
    /^inset\(\s*50%/i.test(style.clipPath || "")
  ) {
    return true;
  }
  return false;
}

/** 判断元素自身或任一祖先是否处于无障碍视觉隐藏（sr-only）或 inert 状态 */
function isHiddenBySrOrInert(el: Element, style: CSSStyleDeclaration, rect: DOMRect): boolean {
  if (isSrOnlyStyle(style, rect)) return true;
  if (el.hasAttribute("inert")) return true;
  let cur = el.parentElement;
  while (cur && cur !== document.documentElement && cur !== document.body) {
    if (cur.hasAttribute("inert")) return true;
    const st = getComputedStyle(cur);
    const cr = cur.getBoundingClientRect();
    if (isSrOnlyStyle(st, cr)) return true;
    cur = cur.parentElement;
  }
  return false;
}

interface RectBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

/** 沿祖先滚动/裁剪容器递归求交，得到元素当前真正露在屏幕上的可见区域（彻底消除内部滚动列表滚出视口后的误报） */
function getAncestorClippedRect(el: Element, rawRect: DOMRect): RectBox {
  let left = rawRect.left;
  let top = rawRect.top;
  let right = rawRect.right;
  let bottom = rawRect.bottom;

  let cur = el.parentElement;
  while (cur && cur !== document.documentElement && cur !== document.body) {
    const st = getComputedStyle(cur);
    const clipX = st.overflowX === "hidden" || st.overflowX === "clip" || st.overflowX === "auto" || st.overflowX === "scroll";
    const clipY = st.overflowY === "hidden" || st.overflowY === "clip" || st.overflowY === "auto" || st.overflowY === "scroll";
    if (clipX || clipY) {
      const cr = cur.getBoundingClientRect();
      if (clipX) {
        left = Math.max(left, cr.left);
        right = Math.min(right, cr.right);
      }
      if (clipY) {
        top = Math.max(top, cr.top);
        bottom = Math.min(bottom, cr.bottom);
      }
      if (right <= left || bottom <= top) {
        return { left, top, right: left, bottom: top, width: 0, height: 0 };
      }
    }
    cur = cur.parentElement;
  }

  return {
    left,
    top,
    right,
    bottom,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

function isVisible(el: Element): { visible: boolean; style: CSSStyleDeclaration; rect: DOMRect; clippedRect: RectBox } {
  const style = getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  const empty: RectBox = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  if (
    style.display === "none" ||
    style.visibility === "hidden" ||
    style.visibility === "collapse" ||
    Number(style.opacity) < 0.05 ||
    rect.width < 1 ||
    rect.height < 1 ||
    rect.bottom + window.scrollY <= 0 ||
    rect.right + window.scrollX <= 0 ||
    isHiddenBySrOrInert(el, style, rect)
  ) {
    return { visible: false, style, rect, clippedRect: empty };
  }
  const clippedRect = getAncestorClippedRect(el, rect);
  if (clippedRect.width < 2 || clippedRect.height < 2) {
    return { visible: false, style, rect, clippedRect };
  }
  return { visible: true, style, rect, clippedRect };
}

function textSnippet(el: Element): string {
  const text = (el.textContent || el.getAttribute("aria-label") || el.getAttribute("alt") || "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

function hasHorizontalScrollAncestor(el: Element, innerWidth: number): boolean {
  let cur = el.parentElement;
  while (cur && cur !== document.documentElement && cur !== document.body) {
    const st = getComputedStyle(cur);
    if (st.overflowX === "auto" || st.overflowX === "scroll") {
      const r = cur.getBoundingClientRect();
      if (r.right <= innerWidth + 1 && r.left >= -1) return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

function hasDirectVisibleText(el: Element): boolean {
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE && (node.textContent || "").trim().length > 0) {
      return true;
    }
  }
  return false;
}

/** 向上合成真实背景色；遇到无法静态判定的背景图/渐变/滤镜/混合模式时返回 null 主动跳过 */
function resolveEffectiveBackground(el: Element, scheme: ColorScheme): RgbaColor | null {
  const layers: RgbaColor[] = [];
  let cur: Element | null = el;
  while (cur) {
    const st = getComputedStyle(cur);
    if (st.mixBlendMode && st.mixBlendMode !== "normal") return null;
    if (st.backgroundImage && st.backgroundImage !== "none") return null;
    if (st.filter && st.filter !== "none") return null;
    const backdrop = st.getPropertyValue("backdrop-filter") || st.getPropertyValue("-webkit-backdrop-filter");
    if (backdrop && backdrop !== "none") return null;

    const rawBg = (st.backgroundColor || "").trim().toLowerCase();
    const bg = parseCssColor(rawBg);
    // 防误报兜底：若遇到未来未知色彩函数（非透明但无法解析），主动跳过而非错当成透明继续向上穿透
    if (!bg && rawBg && rawBg !== "transparent" && rawBg !== "rgba(0, 0, 0, 0)") return null;
    if (bg && bg.a > 0) {
      const opacity = Math.min(1, Math.max(0, Number(st.opacity) || 1));
      layers.push({ ...bg, a: bg.a * opacity });
      if (bg.a * opacity >= 0.999) break;
    }
    cur = cur.parentElement;
  }

  // 最底层画布默认背景（浏览器在 color-scheme 下默认白或深灰）
  const base: RgbaColor =
    scheme === "dark" ? { r: 18, g: 18, b: 18, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };

  let acc = base;
  for (let i = layers.length - 1; i >= 0; i -= 1) {
    acc = compositeOver(layers[i], acc);
  }
  return acc;
}

/** 沿祖先链路累乘有效透明度，防止父容器半透明淡出时误判子文本对比度 */
function resolveEffectiveOpacity(el: Element): number {
  let acc = 1;
  let cur: Element | null = el;
  while (cur && cur !== document.documentElement) {
    const op = Number(getComputedStyle(cur).opacity);
    if (!Number.isNaN(op)) acc *= Math.min(1, Math.max(0, op));
    if (acc < 0.5) return acc;
    cur = cur.parentElement;
  }
  return acc;
}

function sampleRootSignature(): RootVisualSignature {
  const htmlStyle = getComputedStyle(document.documentElement);
  const bodyStyle = document.body ? getComputedStyle(document.body) : htmlStyle;
  // 采样前若干个可见大块的背景色和文字色，用来准确区分亮/暗模式是否真正发生变化
  const samples: string[] = [
    htmlStyle.backgroundColor,
    htmlStyle.color,
    bodyStyle.backgroundColor,
    bodyStyle.color,
  ];
  const candidates = document.querySelectorAll("header, main, nav, section, article, button, h1, p");
  let count = 0;
  for (const el of Array.from(candidates)) {
    if (count >= 10) break;
    const st = getComputedStyle(el);
    samples.push(`${st.backgroundColor}|${st.color}|${st.borderColor}`);
    count += 1;
  }
  return {
    htmlBg: htmlStyle.backgroundColor,
    htmlColor: htmlStyle.color,
    bodyBg: bodyStyle.backgroundColor,
    bodyColor: bodyStyle.color,
    sampleHash: samples.join(";"),
  };
}

/**
 * 严格探测页面是否显式声明了「根节点/全局主题级」暗黑样式：
 * 绝不把按钮组件类（如 `.dark`, `button.dark`, `.banner .dark`）误判为全局暗黑主题。
 */
export function detectDarkStylesheetHooks(): DarkStylesheetHooks {
  let hasDarkClass = false;
  let hasDataThemeDark = false;
  let hasDataColorSchemeDark = false;

  const isRootDarkClassSelector = (sel: string, cssBody: string): boolean => {
    const s = sel.trim();
    // 1. 显式根节点组合：html.dark / :root.dark / body.dark（含后代）
    if (/^(?:html|:root|body)\.dark(?:[\s>+~.:[#]|$)/i.test(s)) return true;
    // 2. Tailwind v4 / 常见框架的 :where(.dark, .dark *) 或 :is(.dark, .dark *)
    if (/:(?:where|is)\([^)]*\.dark\s+\*[^)]*\)/i.test(s)) return true;
    // 3. 以 .dark 作为祖先选择器（如 `.dark .bg-white`, `.dark body`, `.dark h1`），且不能是 `.foo .dark` 叶子按钮
    if (/^\.dark(?:\s+|\s*>\s*)\S/.test(s)) return true;
    // 4. 单独 `.dark` 选择器只有在明确声明 CSS 主题变量（--xxx）时才视为根主题，排除 `.dark,.primary { background: ... }` 按钮类
    if (/^\.dark$/i.test(s) && /--[a-z0-9-]+\s*:/i.test(cssBody)) return true;
    return false;
  };

  const inspectRuleList = (rules: CSSRuleList | undefined) => {
    if (!rules) return;
    for (const rule of Array.from(rules)) {
      if ("selectorText" in rule && typeof (rule as CSSStyleRule).selectorText === "string") {
        const styleRule = rule as CSSStyleRule;
        const bodyText = styleRule.style?.cssText || "";
        const selectors = styleRule.selectorText.split(",");
        for (const rawSel of selectors) {
          const sel = rawSel.trim();
          if (!hasDarkClass && isRootDarkClassSelector(sel, bodyText)) {
            hasDarkClass = true;
          }
          if (!hasDataThemeDark && /\[data-theme\s*=\s*["']?dark["']?\]/i.test(sel)) {
            hasDataThemeDark = true;
          }
          if (!hasDataColorSchemeDark && /\[data-color-scheme\s*=\s*["']?dark["']?\]/i.test(sel)) {
            hasDataColorSchemeDark = true;
          }
        }
      }
      if (hasDarkClass && hasDataThemeDark && hasDataColorSchemeDark) return;
      if ("cssRules" in rule && (rule as CSSGroupingRule).cssRules) {
        inspectRuleList((rule as CSSGroupingRule).cssRules);
      }
    }
  };

  for (const sheet of Array.from(document.styleSheets)) {
    try {
      inspectRuleList(sheet.cssRules);
    } catch {
      // 跨域样式表无法读取 cssRules，按约定静默跳过
    }
    if (hasDarkClass && hasDataThemeDark && hasDataColorSchemeDark) break;
  }

  return { hasDarkClass, hasDataThemeDark, hasDataColorSchemeDark };
}

/** 主 DOM 探针入口（纯确定性检查，返回统一文档坐标系的 RawDomFinding[]） */
export function runDomProbe(options: { scheme: ColorScheme; expectedWidth?: number }): DomProbeResult {
  const { scheme } = options;
  const innerWidth = window.innerWidth;
  // 移动端模拟下超宽元素会把 layout viewport (window.innerWidth) 一并撑大，必须同时对照预设视口宽度
  const targetWidth =
    options.expectedWidth && options.expectedWidth > 0 ? Math.min(innerWidth, options.expectedWidth) : innerWidth;
  const innerHeight = window.innerHeight;
  const htmlOvX = getComputedStyle(document.documentElement).overflowX;
  const bodyOvX = document.body ? getComputedStyle(document.body).overflowX : "visible";
  const rootClipsX = htmlOvX === "hidden" || htmlOvX === "clip";
  const bodyClipsX = bodyOvX === "hidden" || bodyOvX === "clip";
  // 若 html/body 已显式 overflow-x: clip/hidden，页面实际不可横向滚动，绝不把被裁掉的装饰性光晕计入横向溢出
  const scrollWidth = rootClipsX
    ? innerWidth
    : Math.max(
        document.documentElement.scrollWidth,
        !bodyClipsX && document.body ? document.body.scrollWidth : 0,
        innerWidth,
      );
  const docHeight = Math.max(
    document.documentElement.scrollHeight,
    document.body ? document.body.scrollHeight : 0,
    innerHeight,
  );
  const docWidth = Math.max(scrollWidth, targetWidth);

  const findings: RawDomFinding[] = [];
  const overflowEls = new Set<Element>();
  const allElements = Array.from(document.querySelectorAll("body *")).filter(
    (el) => !el.hasAttribute("data-sightline-overlay") && el.tagName !== "SCRIPT" && el.tagName !== "STYLE",
  );

  // -------------------------------------------------------------------------
  // 规则 1：横向溢出（全页，兼容移动端视口自动缩放撑宽）
  // -------------------------------------------------------------------------
  if (scrollWidth > targetWidth + 1) {
    const culprits: Array<{ el: Element; rect: DOMRect; overflowPx: number }> = [];
    for (const el of allElements) {
      const { visible, rect } = isVisible(el);
      if (!visible) continue;
      if (rect.right <= targetWidth + 1) continue;
      if (hasHorizontalScrollAncestor(el, targetWidth)) continue;
      culprits.push({ el, rect, overflowPx: Math.round(rect.right - targetWidth) });
    }
    // 保留最具体（无后代也超宽）的肇事元素，避免父子容器连坐刷屏
    const leafCulprits = culprits.filter(
      (item) => !culprits.some((other) => other.el !== item.el && item.el.contains(other.el)),
    );
    const picked = (leafCulprits.length ? leafCulprits : culprits)
      .sort((a, b) => b.overflowPx - a.overflowPx)
      .slice(0, MAX_FINDINGS_PER_RULE);

    if (picked.length > 0) {
      for (const item of picked) {
        overflowEls.add(item.el);
        const pos = getPositionType(item.el);
        findings.push({
          rule: "horizontal-overflow",
          severity: "critical",
          selector: buildStableSelector(item.el),
          textSnippet: textSnippet(item.el),
          box: roundBox(item.rect, pos),
          positionType: pos,
          measured: { overflowPx: item.overflowPx, viewportWidth: targetWidth, pageScrollWidth: scrollWidth },
          summary: `Element overflows viewport horizontally by +${item.overflowPx}px`,
          hint: "Check fixed widths, nowrap text, or flex/grid min-width: 0 on this element and its parents.",
        });
      }
    } else {
      const pageOverflow = Math.round(scrollWidth - targetWidth);
      findings.push({
        rule: "horizontal-overflow",
        severity: "critical",
        selector: "html",
        textSnippet: document.title || "Document root",
        box: { x: Math.max(0, targetWidth - 40), y: 0, w: 40, h: Math.min(docHeight, innerHeight) },
        positionType: "normal",
        measured: { overflowPx: pageOverflow, viewportWidth: targetWidth, pageScrollWidth: scrollWidth },
        summary: `Page scrolls horizontally by +${pageOverflow}px`,
        hint: "Inspect wide containers or negative margins pushing document scrollWidth beyond viewport.",
      });
    }
  }

  // -------------------------------------------------------------------------
  // 规则 2：文字/控件裁切与交互越界（全页，同父容器批量越界兄弟做去重限流）
  // -------------------------------------------------------------------------
  let clipCount = 0;
  const clippedEls = new Set<Element>();
  const oobParentCounts = new Map<Element, number>();
  for (const el of allElements) {
    if (clipCount >= MAX_FINDINGS_PER_RULE) break;
    const { visible, style, rect } = isVisible(el);
    if (!visible || rect.width < 12 || rect.height < 10) continue;

    // 2B: 可交互元素超出左右视口边界（已被 horizontal-overflow 上报的同元素不再重复）
    if (el.matches(INTERACTIVE_SELECTOR) && !overflowEls.has(el) && !hasHorizontalScrollAncestor(el, targetWidth)) {
      // 完全停靠在视口外侧（如关闭态抽屉 position:fixed; left:-320px）跳过，仅抓部分越界或实际溢出
      const isOffscreenDrawer = (rect.right <= 0 || rect.left >= targetWidth) && getPositionType(el) === "fixed";
      if (!isOffscreenDrawer && (rect.right > targetWidth + 1 || rect.left < -1)) {
        // 同一个溢出的侧栏/列表容器里最多报 2 条代表元素，避免 10 条重复刷屏
        const parent = el.parentElement;
        if (parent) {
          const prevCount = oobParentCounts.get(parent) ?? 0;
          if (prevCount >= 2) continue;
          oobParentCounts.set(parent, prevCount + 1);
        }
        const outPx = Math.round(Math.max(rect.right - targetWidth, -rect.left));
        const pos = getPositionType(el);
        findings.push({
          rule: "clipped-or-out-of-bounds",
          severity: "critical",
          selector: buildStableSelector(el),
          textSnippet: textSnippet(el),
          box: roundBox(rect, pos),
          positionType: pos,
          measured: { outOfBoundsPx: outPx, rectLeft: Math.round(rect.left), rectRight: Math.round(rect.right) },
          summary: `Interactive control extends ${outPx}px outside viewport`,
          hint: "Allow wrapping, responsive sizing, or mobile drawer placement so the control stays inside the viewport.",
        });
        clippedEls.add(el);
        clipCount += 1;
        continue;
      }
    }

    // 2A: 隐藏溢出导致的文字/按钮裁切（排除纯图片/SVG 裁切画框，即不含任何文本的 <a>/<button>）
    const hidesX = style.overflowX === "hidden" || style.overflowX === "clip";
    const hidesY = style.overflowY === "hidden" || style.overflowY === "clip";
    if (!hidesX && !hidesY) continue;
    const hasOwnOrLabelText =
      hasDirectVisibleText(el) || (el.matches("button, a, label") && (el.textContent || "").trim().length > 0);
    if (!hasOwnOrLabelText) continue;
    if (el.getAttribute("aria-hidden") === "true" || el.closest('[aria-hidden="true"]')) continue;
    // 跳过显式 text-indent 负移替换文本（如经典 logo 隐藏字）
    if (parseFloat(style.textIndent) <= -999) continue;

    const clipX = hidesX ? Math.round(el.scrollWidth - el.clientWidth) : 0;
    const clipY = hidesY ? Math.round(el.scrollHeight - el.clientHeight) : 0;
    if (clipX <= 2 && clipY <= 2) continue;

    // 明确排除开发者显式声明的省略/多行摘要截断（Tailwind truncate / -webkit-line-clamp / mask-image 渐隐 / max-height: N*lh 整数行截断）
    const maskImg = style.maskImage || style.getPropertyValue("-webkit-mask-image") || "none";
    const lineClampProp = style.getPropertyValue("line-clamp");
    const lineH = parseFloat(style.lineHeight) || (parseFloat(style.fontSize) || 14) * 1.25;
    const exactLines = lineH > 0 ? el.clientHeight / lineH : 0;
    const isIntentionalMultiLineClamp =
      clipX <= 2 &&
      !el.matches(INTERACTIVE_SELECTOR) &&
      style.maxHeight !== "none" &&
      exactLines >= 1.9 &&
      Math.abs(exactLines - Math.round(exactLines)) < 0.12;
    const isIntentionalEllipsis =
      (style.textOverflow === "ellipsis" && style.whiteSpace === "nowrap" && clipY <= 2) ||
      Boolean(style.webkitLineClamp && style.webkitLineClamp !== "none") ||
      Boolean(lineClampProp && lineClampProp !== "none") ||
      (maskImg !== "none" && clipX <= 2) ||
      isIntentionalMultiLineClamp;
    if (isIntentionalEllipsis) continue;

    // 避免父子重复报错
    if (Array.from(clippedEls).some((seen) => seen.contains(el) || el.contains(seen))) continue;

    const pos = getPositionType(el);
    findings.push({
      rule: "clipped-or-out-of-bounds",
      severity: "critical",
      selector: buildStableSelector(el),
      textSnippet: textSnippet(el),
      box: roundBox(rect, pos),
      positionType: pos,
      measured: { clipX, clipY, clientWidth: el.clientWidth, scrollWidth: el.scrollWidth },
      summary:
        clipX > 2
          ? `Text/control horizontally clipped by ${clipX}px`
          : `Text/control vertically clipped by ${clipY}px`,
      hint: "Remove fixed height/width or overflow: hidden, or allow wrapping/ellipsis with an accessible title.",
    });
    clippedEls.add(el);
    clipCount += 1;
  }

  // -------------------------------------------------------------------------
  // 规则 3：遮挡（仅首屏，基于祖先裁剪后的真实可见区域）与非嵌套控件重叠（全页，多行 inline 链接按行盒判定）
  // -------------------------------------------------------------------------
  const interactives: Array<{
    el: Element;
    rect: DOMRect;
    clipped: RectBox;
    hitBoxes: RectBox[];
    pos: PositionType;
  }> = [];
  for (const el of Array.from(document.querySelectorAll(INTERACTIVE_SELECTOR))) {
    if ((el as HTMLButtonElement).disabled) continue;
    const { visible, style, rect, clippedRect } = isVisible(el);
    if (!visible || style.pointerEvents === "none" || clippedRect.width < 8 || clippedRect.height < 8) continue;
    // 若元素大部分已滚出所属滚动容器（可见面积 < 50%），说明它是待滚列表项而非被遮挡按钮
    const rawArea = rect.width * rect.height;
    const visArea = clippedRect.width * clippedRect.height;
    if (rawArea > 0 && visArea / rawArea < 0.5) continue;

    // 多行换行 inline <a> 的 getBoundingClientRect() 会把整段包围进来导致与紧邻链接 100% 假重叠，必须改用 getClientRects() 行盒
    let hitBoxes: RectBox[] = [clippedRect];
    if (style.display === "inline") {
      const lineBoxes: RectBox[] = [];
      for (const lr of Array.from(el.getClientRects())) {
        if (lr.width < 2 || lr.height < 2) continue;
        const cl = getAncestorClippedRect(el, lr);
        if (cl.width >= 2 && cl.height >= 2) lineBoxes.push(cl);
      }
      if (lineBoxes.length > 0) hitBoxes = lineBoxes;
    }

    interactives.push({ el, rect, clipped: clippedRect, hitBoxes, pos: getPositionType(el) });
  }

  let obsCount = 0;
  // 3A: 首屏 elementFromPoint 遮挡检测（使用裁剪后真实可见中心点）
  for (const item of interactives) {
    if (obsCount >= MAX_FINDINGS_PER_RULE) break;
    const { el, rect, clipped, pos } = item;
    const cx = clipped.left + clipped.width / 2;
    const cy = clipped.top + clipped.height / 2;
    // 严格仅限首屏视口范围内，不滚屏
    if (cx < 1 || cx > innerWidth - 1 || cy < 1 || cy > innerHeight - 1) continue;

    const topHit = document.elementFromPoint(cx, cy);
    if (!topHit) continue;
    if (topHit === el || el.contains(topHit) || topHit.contains(el)) continue;

    // 排除关联 <label for="id">
    const id = el.getAttribute("id");
    if (id && topHit.closest(`label[for="${CSS.escape(id)}"]`)) continue;

    const coverSelector = buildStableSelector(topHit);
    findings.push({
      rule: "obscured-or-overlapping",
      severity: "critical",
      selector: buildStableSelector(el),
      textSnippet: textSnippet(el),
      box: roundBox(rect, pos),
      positionType: pos,
      measured: { coveredBy: coverSelector, hitX: Math.round(cx), hitY: Math.round(cy) },
      summary: `Control center is obscured by ${coverSelector}`,
      hint: "Adjust z-index, sticky header offset, or spacing so this interactive element can be clicked.",
    });
    obsCount += 1;
  }

  // 3B: 同层非父子交互控件真实可见区域（inline 按行盒计算）重叠 > 35%
  const overlappedPairs = new Set<string>();
  for (let i = 0; i < interactives.length && obsCount < MAX_FINDINGS_PER_RULE; i += 1) {
    const a = interactives[i];
    for (let j = i + 1; j < interactives.length && obsCount < MAX_FINDINGS_PER_RULE; j += 1) {
      const b = interactives[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      // 跳过固定浮层与底层正常文档流之间的跨层误判
      if ((a.pos === "normal") !== (b.pos === "normal")) continue;

      let overlapArea = 0;
      for (const ra of a.hitBoxes) {
        for (const rb of b.hitBoxes) {
          const xO = Math.max(0, Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left));
          const yO = Math.max(0, Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top));
          if (xO > 1 && yO > 1) overlapArea += xO * yO;
        }
      }
      if (overlapArea <= 1) continue;

      const areaA = a.hitBoxes.reduce((sum, r) => sum + r.width * r.height, 0);
      const areaB = b.hitBoxes.reduce((sum, r) => sum + r.width * r.height, 0);
      const minArea = Math.min(areaA, areaB);
      const ratio = minArea > 0 ? overlapArea / minArea : 0;
      if (ratio <= 0.35) continue;

      const selA = buildStableSelector(a.el);
      const selB = buildStableSelector(b.el);
      const pairKey = [selA, selB].sort().join("|");
      if (overlappedPairs.has(pairKey)) continue;
      overlappedPairs.add(pairKey);

      findings.push({
        rule: "obscured-or-overlapping",
        severity: "critical",
        selector: selA,
        textSnippet: textSnippet(a.el),
        box: roundBox(a.rect, a.pos),
        positionType: a.pos,
        measured: { overlapsWith: selB, overlapPercent: Math.round(ratio * 100) },
        summary: `Control overlaps ${selB} (${Math.round(ratio * 100)}% area)`,
        hint: "Add gap/margin or fix absolute positioning between sibling controls.",
      });
      obsCount += 1;
    }
  }

  // -------------------------------------------------------------------------
  // 规则 4：亮/暗模式严重对比度崩坏（全页，严格防误报）
  // -------------------------------------------------------------------------
  const contrastCandidates: Array<{
    ratio: number;
    threshold: number;
    el: Element;
    rect: DOMRect;
    fgHex: string;
    bgHex: string;
    fontSize: number;
  }> = [];

  for (const el of allElements) {
    if (!hasDirectVisibleText(el)) continue;
    if (el.getAttribute("aria-hidden") === "true" || el.closest('[aria-hidden="true"]')) continue;
    if ((el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true") continue;

    // 跳过纯装饰性标点/分隔符节点（如 "·"、"|"、"/"、"›"），避免把面包屑分隔点报成严重对比度缺陷
    const directText = Array.from(el.childNodes)
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent || "")
      .join("")
      .trim();
    if (!/[\p{L}\p{N}]/u.test(directText)) continue;

    const { visible, style, rect } = isVisible(el);
    if (!visible) continue;
    if (parseFloat(style.textIndent) <= -999) continue;
    if (resolveEffectiveOpacity(el) < 0.5) continue;

    // 跳过 Tailwind 渐变文字（bg-clip-text text-transparent）避免把透明填充色误报为对比度 1:1
    const bgClip = style.backgroundClip || style.getPropertyValue("-webkit-background-clip");
    const textFill = style.getPropertyValue("-webkit-text-fill-color");
    if (bgClip === "text" || textFill === "transparent" || textFill === "rgba(0, 0, 0, 0)") continue;

    const fontSize = parseFloat(style.fontSize) || 14;
    if (fontSize < 10) continue;

    const fg = parseCssColor(style.color);
    if (!fg || fg.a < 0.5) continue;

    const bg = resolveEffectiveBackground(el, scheme);
    if (!bg) continue; // 遇到渐变/图片底自动跳过，绝不误报

    const weight = parseInt(style.fontWeight, 10) || 400;
    const isLarge = fontSize >= 24 || (fontSize >= 18.66 && weight >= 700);
    const threshold = isLarge ? 2.5 : 3.0;
    const ratio = contrastRatio(fg, bg);
    if (ratio < threshold) {
      contrastCandidates.push({
        ratio,
        threshold,
        el,
        rect,
        fgHex: toHex(fg),
        bgHex: toHex(bg),
        fontSize: Math.round(fontSize),
      });
    }
  }

  // 优先上报对比度最惨烈的严重项
  contrastCandidates.sort((a, b) => a.ratio - b.ratio);
  for (const c of contrastCandidates.slice(0, MAX_FINDINGS_PER_RULE)) {
    const pos = getPositionType(c.el);
    const rounded = Number(c.ratio.toFixed(2));
    findings.push({
      rule: "severe-contrast-break",
      severity: rounded < 2.0 ? "critical" : "warning",
      selector: buildStableSelector(c.el),
      textSnippet: textSnippet(c.el),
      box: roundBox(c.rect, pos),
      positionType: pos,
      measured: {
        contrastRatio: rounded,
        threshold: c.threshold,
        foreground: c.fgHex,
        background: c.bgHex,
        fontSizePx: c.fontSize,
      },
      summary: `Severe low contrast ${rounded}:1 (${c.fgHex} on ${c.bgHex})`,
      hint: `Increase text/background contrast above ${c.threshold}:1 for ${scheme} mode.`,
    });
  }

  // -------------------------------------------------------------------------
  // 规则 5A：可见裂图（排除祖先 display:none / 隐藏弹窗内的占位图，及首屏以下未触发 lazy 图）
  // -------------------------------------------------------------------------
  const isHiddenInAncestors = (node: Element): boolean => {
    let cur: Element | null = node;
    while (cur && cur !== document.documentElement) {
      const st = getComputedStyle(cur);
      if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) < 0.05) return true;
      cur = cur.parentElement;
    }
    return false;
  };
  let brokenImgCount = 0;
  for (const img of Array.from(document.querySelectorAll("img"))) {
    if (brokenImgCount >= MAX_FINDINGS_PER_RULE) break;
    if (isHiddenInAncestors(img)) continue;
    const rect = img.getBoundingClientRect();
    if (img.loading === "lazy" && rect.top > innerHeight) continue;
    if (img.complete && img.naturalWidth === 0) {
      const pos = getPositionType(img);
      const safeRect =
        rect.width >= 4 && rect.height >= 4
          ? roundBox(rect, pos)
          : { x: Math.round(rect.left), y: Math.round(rect.top), w: 48, h: 48 };
      findings.push({
        rule: "broken-image",
        severity: "critical",
        selector: buildStableSelector(img),
        textSnippet: img.getAttribute("alt") || img.getAttribute("src") || "<img>",
        box: safeRect,
        positionType: pos,
        measured: { src: img.getAttribute("src") || "", naturalWidth: img.naturalWidth },
        summary: `Broken image failed to load (${img.getAttribute("src") || "empty src"})`,
        hint: "Verify image path, build asset copy, or fallback placeholder.",
      });
      brokenImgCount += 1;
    }
  }

  return {
    docWidth,
    docHeight,
    scrollWidth,
    innerWidth,
    innerHeight,
    rootSignature: sampleRootSignature(),
    findings,
  };
}
