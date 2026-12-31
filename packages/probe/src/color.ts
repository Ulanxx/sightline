// 颜色解析、Alpha 通道向上合成与 WCAG 2.1 对比度计算（纯函数，无 DOM 依赖）

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** 解析浏览器 getComputedStyle 返回的 rgb()/rgba() 颜色字符串 */
export function parseCssColor(input: string | null | undefined): RgbaColor | null {
  if (!input) return null;
  const trimmed = input.trim().toLowerCase();
  if (trimmed === "transparent") return { r: 0, g: 0, b: 0, a: 0 };

  // 兼容传统逗号写法与现代空格 + 斜杠写法：rgb(255, 0, 0) / rgba(255 0 0 / 0.5)
  const match = trimmed.match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/);
  if (!match) return null;

  const r = Math.min(255, Math.max(0, Number(match[1])));
  const g = Math.min(255, Math.max(0, Number(match[2])));
  const b = Math.min(255, Math.max(0, Number(match[3])));
  let a = 1;
  if (match[4] !== undefined) {
    a = match[4].endsWith("%") ? Number(match[4].slice(0, -1)) / 100 : Number(match[4]);
  }
  if ([r, g, b, a].some((n) => Number.isNaN(n))) return null;
  return { r, g, b, a: Math.min(1, Math.max(0, a)) };
}

/** 将前景半透明色 fg 合成到背景色 bg 上（标准 Porter-Duff Source-Over） */
export function compositeOver(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  const outA = fg.a + bg.a * (1 - fg.a);
  if (outA <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / outA,
    g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / outA,
    b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / outA,
    a: outA,
  };
}

/** 计算 WCAG 2.1 相对亮度 */
export function relativeLuminance(color: RgbaColor): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

/** 计算前景与不透明背景的 WCAG 2.1 对比度（1.0 – 21.0） */
export function contrastRatio(fg: RgbaColor, bg: RgbaColor): number {
  const effectiveFg = fg.a < 1 ? compositeOver(fg, bg) : fg;
  const l1 = relativeLuminance(effectiveFg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/** 将颜色格式化为简明十六进制（便于报告与 Codex 定位） */
export function toHex(color: RgbaColor): string {
  const hex = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");
  return `#${hex(color.r)}${hex(color.g)}${hex(color.b)}`;
}
