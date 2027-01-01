// Sightline 共享契约类型（probe / cli / board / mcp 统一使用）

export type ColorScheme = "light" | "dark";

export type FindingRule =
  | "horizontal-overflow"
  | "clipped-or-out-of-bounds"
  | "obscured-or-overlapping"
  | "severe-contrast-break"
  | "broken-image"
  | "failed-request"
  | "runtime-error"
  | "missing-focus-indicator";

export type FindingSeverity = "critical" | "warning";

export type PositionType = "normal" | "fixed" | "sticky";

export interface BoundingBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ViewportPreset {
  id: string;
  label: string;
  width: number;
  height: number;
  scheme: ColorScheme;
  isMobile?: boolean;
  hasTouch?: boolean;
}

export type ActionStep =
  | { action: "click"; selector: string }
  | { action: "fill"; selector: string; value: string }
  | { action: "press"; key: string; selector?: string }
  | { action: "waitFor"; selector?: string; ms?: number };

export interface RawDomFinding {
  rule: FindingRule;
  severity: FindingSeverity;
  selector: string;
  textSnippet: string;
  box: BoundingBox | null;
  positionType: PositionType;
  measured: Record<string, string | number | boolean>;
  summary: string;
  hint: string;
}

export interface Finding extends RawDomFinding {
  id: string;
  viewport: string;
  scheme: ColorScheme;
  /** 本机红框裁剪图绝对路径（供非沙箱环境直读） */
  cropPath?: string;
  /** 画板静态服务相对 URL（如 /runs/<runId>/crops/<id>.png） */
  cropUrl?: string;
}

export type ViewportStatus = "ok" | "single-theme" | "auth-expired" | "error";

export interface ViewportAuditResult {
  id: string;
  label: string;
  width: number;
  height: number;
  scheme: ColorScheme;
  /** 暗黑模式实际激活方式 */
  darkActivation?: "media" | "class-dark" | "data-theme-dark" | "data-color-scheme-dark" | "single-theme";
  status: ViewportStatus;
  errorMessage?: string;
  docWidth: number;
  docHeight: number;
  screenshotFile: string;
  screenshotUrl: string;
  durationMs: number;
  findingCount: number;
  criticalCount: number;
  warningCount: number;
}

export interface AuditRunSummary {
  total: number;
  critical: number;
  warning: number;
  byViewport: Record<string, { total: number; critical: number; warning: number; status: ViewportStatus }>;
}

export interface AuditRun {
  runId: string;
  url: string;
  timestamp: string;
  durationMs: number;
  browserPath: string;
  /** 批量扫描归属批次 ID（单页扫描时为空） */
  batchId?: string;
  /** 批量扫描时的相对路由路径（如 /pricing） */
  routePath?: string;
  /** 批量扫描时的可读路由标签 */
  routeLabel?: string;
  /** 本次加载的本机登录态 profile 名（绝不存任何 Cookie/Token 明文） */
  authProfile?: string;
  /** 加载登录态后若被重定向到登录页则置为 true，跳过缺陷采集且不参与历史对比 */
  authRedirectDetected?: boolean;
  /** 发生登录重定向后的落地 URL */
  finalUrl?: string;
  viewports: ViewportAuditResult[];
  steps: ActionStep[];
  summary: AuditRunSummary;
  /** 与上一次同 URL 扫描的自动对比摘要 */
  comparedToPrevious?: {
    previousRunId: string;
    fixedCount: number;
    remainingCount: number;
    regressionCount: number;
  };
  findings: Finding[];
}

export interface AuthProfileSummary {
  name: string;
  origins: string[];
  cookieCount: number;
  updatedAt: string;
}

export interface BatchRouteEntry {
  path: string;
  label?: string;
  steps?: ActionStep[];
  viewports?: ViewportPreset[];
}

export type BatchRouteInput = string | BatchRouteEntry;

export interface BatchRouteResult {
  index: number;
  url: string;
  routePath: string;
  routeLabel: string;
  runId: string;
  durationMs: number;
  total: number;
  critical: number;
  warning: number;
  authProfile?: string;
  authRedirectDetected?: boolean;
  finalUrl?: string;
  comparedToPrevious?: AuditRun["comparedToPrevious"];
}

export interface BatchRun {
  batchId: string;
  baseUrl: string;
  timestamp: string;
  durationMs: number;
  authProfile?: string;
  routes: BatchRouteResult[];
  summary: {
    totalRoutes: number;
    cleanRoutes: number;
    authExpiredRoutes: number;
    totalFindings: number;
    critical: number;
    warning: number;
    regressions: number;
  };
}

export interface CompareResult {
  beforeRunId: string;
  afterRunId: string;
  url: string;
  fixed: Finding[];
  remaining: Finding[];
  regressions: Finding[];
  summary: {
    beforeTotal: number;
    afterTotal: number;
    fixedCount: number;
    remainingCount: number;
    regressionCount: number;
  };
}

export interface RootVisualSignature {
  bodyBg: string;
  bodyColor: string;
  htmlBg: string;
  htmlColor: string;
  sampleHash: string;
}

export interface DomProbeResult {
  docWidth: number;
  docHeight: number;
  scrollWidth: number;
  innerWidth: number;
  innerHeight: number;
  rootSignature: RootVisualSignature;
  findings: RawDomFinding[];
}

export interface DarkStylesheetHooks {
  hasDarkClass: boolean;
  hasDataThemeDark: boolean;
  hasDataColorSchemeDark: boolean;
}
