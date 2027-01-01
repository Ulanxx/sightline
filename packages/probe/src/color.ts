// 颜色解析（支持 rgb/hsl/hex/oklch/oklab/color(srgb|display-p3)）、Alpha 合成与 WCAG 2.1 对比度计算（纯函数，无 DOM 依赖）

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function clamp255(v: number): number {
  return Math.min(255, Math.max(0, v));
}

function parseAlpha(raw: string | undefined): number {
  if (raw === undefined || raw === "" || raw === "none") return 1;
  const n = raw.endsWith("%") ? Number(raw.slice(0, -1)) / 100 : Number(raw);
  return Number.isNaN(n) ? Number.NaN : clamp01(n);
}

function parseChannelNumber(raw: string, percentScale = 1): number {
  if (raw === "none") return 0;
  if (raw.endsWith("%")) return (Number(raw.slice(0, -1)) / 100) * percentScale;
  return Number(raw);
}

function parseAngleDeg(raw: string): number {
  if (raw === "none") return 0;
  if (raw.endsWith("deg")) return Number(raw.slice(0, -3));
  if (raw.endsWith("rad")) return (Number(raw.slice(0, -3)) * 180) / Math.PI;
  if (raw.endsWith("grad")) return Number(raw.slice(0, -4)) * 0.9;
  if (raw.endsWith("turn")) return Number(raw.slice(0, -4)) * 360;
  return Number(raw);
}

/** 线性 sRGB 通道转 sRGB gamma [0, 255] */
function linearToSrgb255(c: number): number {
  const clamped = clamp01(c);
  const encoded = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return clamp255(encoded * 255);
}

/** sRGB gamma [0, 1] 转线性 sRGB */
function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** OKLab -> sRGB (0..255)，采用 Björn Ottosson 标准矩阵 */
function oklabToSrgb(L: number, a: number, b: number, alpha: number): RgbaColor {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const lr = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

  return {
    r: linearToSrgb255(lr),
    g: linearToSrgb255(lg),
    b: linearToSrgb255(lb),
    a: alpha,
  };
}

/** CIE Lab (D50) -> sRGB (0..255)，兼容 Chromium 对 Tailwind v4 oklch() 的计算值序列化 */
function labToSrgb(L: number, a: number, b: number, alpha: number): RgbaColor {
  const fy = (L + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;

  const eps = 216 / 24389;
  const kappa = 24389 / 27;
  const xr = fx * fx * fx > eps ? fx * fx * fx : (116 * fx - 16) / kappa;
  const yr = L > kappa * eps ? Math.pow((L + 16) / 116, 3) : L / kappa;
  const zr = fz * fz * fz > eps ? fz * fz * fz : (116 * fz - 16) / kappa;

  // D50 白点
  const x50 = xr * 0.96422;
  const y50 = yr * 1.0;
  const z50 = zr * 0.82521;

  // Bradford D50 -> D65 色度适应
  const x65 = 0.9555766 * x50 - 0.0230393 * y50 + 0.0631636 * z50;
  const y65 = -0.0282895 * x50 + 1.0099416 * y50 + 0.0210077 * z50;
  const z65 = 0.0122982 * x50 - 0.020483 * y50 + 1.3299098 * z50;

  // XYZ D65 -> 线性 sRGB
  const lr = 3.2404542 * x65 - 1.5371385 * y65 - 0.4985314 * z65;
  const lg = -0.969266 * x65 + 1.8760108 * y65 + 0.041556 * z65;
  const lb = 0.0556434 * x65 - 0.2040259 * y65 + 1.0572252 * z65;

  return {
    r: linearToSrgb255(lr),
    g: linearToSrgb255(lg),
    b: linearToSrgb255(lb),
    a: alpha,
  };
}

/** Display-P3 [0..1] -> sRGB (0..255) */
function displayP3ToSrgb(r: number, g: number, b: number, alpha: number): RgbaColor {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const sr = 1.2249401 * lr - 0.2249401 * lg;
  const sg = -0.0420569 * lr + 1.0420569 * lg;
  const sb = -0.0196376 * lr - 0.0786361 * lg + 1.0982737 * lb;
  return {
    r: linearToSrgb255(sr),
    g: linearToSrgb255(sg),
    b: linearToSrgb255(sb),
    a: alpha,
  };
}

/** HSL -> sRGB (0..255) */
function hslToSrgb(hDeg: number, s: number, l: number, alpha: number): RgbaColor {
  const h = ((hDeg % 360) + 360) % 360;
  const sat = clamp01(s);
  const lig = clamp01(l);
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = lig - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (h < 60) [r1, g1, b1] = [c, x, 0];
  else if (h < 120) [r1, g1, b1] = [x, c, 0];
  else if (h < 180) [r1, g1, b1] = [0, c, x];
  else if (h < 240) [r1, g1, b1] = [0, x, c];
  else if (h < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return {
    r: clamp255((r1 + m) * 255),
    g: clamp255((g1 + m) * 255),
    b: clamp255((b1 + m) * 255),
    a: alpha,
  };
}

/** 解析浏览器 getComputedStyle 返回的各类 CSS 颜色字符串（兼容 Tailwind v4 oklch/oklab/color(srgb)） */
export function parseCssColor(input: string | null | undefined): RgbaColor | null {
  if (!input) return null;
  const trimmed = input.trim().toLowerCase();
  if (trimmed === "transparent") return { r: 0, g: 0, b: 0, a: 0 };

  // 1. Hex (#rgb / #rgba / #rrggbb / #rrggbbaa)
  if (trimmed.startsWith("#")) {
    const hex = trimmed.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      if ([r, g, b, a].some((n) => Number.isNaN(n))) return null;
      return { r, g, b, a };
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if ([r, g, b, a].some((n) => Number.isNaN(n))) return null;
      return { r, g, b, a };
    }
    return null;
  }

  // 2. rgb() / rgba()（传统逗号与现代空格 + 斜杠写法，支持百分比与 none）
  const rgbMatch = trimmed.match(
    /^rgba?\(\s*([^\s,/]+)\s*[,\s]\s*([^\s,/]+)\s*[,\s]\s*([^\s,/]+)(?:\s*[,/]\s*([^\s)]+))?\s*\)$/,
  );
  if (rgbMatch) {
    const r = clamp255(parseChannelNumber(rgbMatch[1], 255));
    const g = clamp255(parseChannelNumber(rgbMatch[2], 255));
    const b = clamp255(parseChannelNumber(rgbMatch[3], 255));
    const a = parseAlpha(rgbMatch[4]);
    if ([r, g, b, a].some((n) => Number.isNaN(n))) return null;
    return { r, g, b, a };
  }

  // 3. oklch(L C H [/ alpha]) —— Tailwind v4 / 现代 Chromium 高频输出格式
  const oklchMatch = trimmed.match(
    /^oklch\(\s*([^\s/]+)\s+([^\s/]+)\s+([^\s/]+)(?:\s*\/\s*([^\s)]+))?\s*\)$/,
  );
  if (oklchMatch) {
    const L = parseChannelNumber(oklchMatch[1], 1);
    const C = parseChannelNumber(oklchMatch[2], 0.4);
    const hRad = (parseAngleDeg(oklchMatch[3]) * Math.PI) / 180;
    const alpha = parseAlpha(oklchMatch[4]);
    if ([L, C, hRad, alpha].some((n) => Number.isNaN(n))) return null;
    return oklabToSrgb(L, C * Math.cos(hRad), C * Math.sin(hRad), alpha);
  }

  // 4. oklab(L a b [/ alpha])
  const oklabMatch = trimmed.match(
    /^oklab\(\s*([^\s/]+)\s+([^\s/]+)\s+([^\s/]+)(?:\s*\/\s*([^\s)]+))?\s*\)$/,
  );
  if (oklabMatch) {
    const L = parseChannelNumber(oklabMatch[1], 1);
    const a = parseChannelNumber(oklabMatch[2], 0.4);
    const b = parseChannelNumber(oklabMatch[3], 0.4);
    const alpha = parseAlpha(oklabMatch[4]);
    if ([L, a, b, alpha].some((n) => Number.isNaN(n))) return null;
    return oklabToSrgb(L, a, b, alpha);
  }

  // 4B. CIE lab(L a b [/ alpha]) —— Chromium 对 Tailwind v4 oklch() 的默认 getComputedStyle 输出格式
  const labMatch = trimmed.match(
    /^lab\(\s*([^\s/]+)\s+([^\s/]+)\s+([^\s/]+)(?:\s*\/\s*([^\s)]+))?\s*\)$/,
  );
  if (labMatch) {
    const L = parseChannelNumber(labMatch[1], 100);
    const a = parseChannelNumber(labMatch[2], 125);
    const b = parseChannelNumber(labMatch[3], 125);
    const alpha = parseAlpha(labMatch[4]);
    if ([L, a, b, alpha].some((n) => Number.isNaN(n))) return null;
    return labToSrgb(L, a, b, alpha);
  }

  // 4C. CIE lch(L C H [/ alpha])
  const lchMatch = trimmed.match(
    /^lch\(\s*([^\s/]+)\s+([^\s/]+)\s+([^\s/]+)(?:\s*\/\s*([^\s)]+))?\s*\)$/,
  );
  if (lchMatch) {
    const L = parseChannelNumber(lchMatch[1], 100);
    const C = parseChannelNumber(lchMatch[2], 150);
    const hRad = (parseAngleDeg(lchMatch[3]) * Math.PI) / 180;
    const alpha = parseAlpha(lchMatch[4]);
    if ([L, C, hRad, alpha].some((n) => Number.isNaN(n))) return null;
    return labToSrgb(L, C * Math.cos(hRad), C * Math.sin(hRad), alpha);
  }

  // 5. color(srgb | srgb-linear | display-p3 r g b [/ alpha])
  const colorFnMatch = trimmed.match(
    /^color\(\s*(srgb|srgb-linear|display-p3)\s+([^\s/]+)\s+([^\s/]+)\s+([^\s/]+)(?:\s*\/\s*([^\s)]+))?\s*\)$/,
  );
  if (colorFnMatch) {
    const space = colorFnMatch[1];
    const c1 = parseChannelNumber(colorFnMatch[2], 1);
    const c2 = parseChannelNumber(colorFnMatch[3], 1);
    const c3 = parseChannelNumber(colorFnMatch[4], 1);
    const alpha = parseAlpha(colorFnMatch[5]);
    if ([c1, c2, c3, alpha].some((n) => Number.isNaN(n))) return null;
    if (space === "srgb") {
      return { r: clamp255(c1 * 255), g: clamp255(c2 * 255), b: clamp255(c3 * 255), a: alpha };
    }
    if (space === "srgb-linear") {
      return { r: linearToSrgb255(c1), g: linearToSrgb255(c2), b: linearToSrgb255(c3), a: alpha };
    }
    return displayP3ToSrgb(c1, c2, c3, alpha);
  }

  // 6. hsl() / hsla()
  const hslMatch = trimmed.match(
    /^hsla?\(\s*([^\s,/]+)\s*[,\s]\s*([^\s,/]+)\s*[,\s]\s*([^\s,/]+)(?:\s*[,/]\s*([^\s)]+))?\s*\)$/,
  );
  if (hslMatch) {
    const h = parseAngleDeg(hslMatch[1]);
    const s = parseChannelNumber(hslMatch[2], 1);
    const l = parseChannelNumber(hslMatch[3], 1);
    const alpha = parseAlpha(hslMatch[4]);
    if ([h, s, l, alpha].some((n) => Number.isNaN(n))) return null;
    return hslToSrgb(h, s, l, alpha);
  }

  return null;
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
