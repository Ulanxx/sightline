// 项目级批量配置加载器（sightline.config.json，严格校验安全边界，拒绝任意本地凭证路径）
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { BatchRouteInput, ViewportPreset } from "@sightline/probe";
import { isValidProfileName } from "./auth";

export interface SightlineBatchConfig {
  baseUrl: string;
  routes: BatchRouteInput[];
  auth?: string;
  viewports?: ViewportPreset[];
  ignoreThirdPartyErrors?: boolean;
}

export function loadBatchConfig(configPath?: string): { config: SightlineBatchConfig; resolvedPath: string } {
  const resolvedPath = resolve(configPath || "sightline.config.json");
  if (!existsSync(resolvedPath)) {
    throw new Error(`找不到配置文件：${resolvedPath}`);
  }
  const raw = JSON.parse(readFileSync(resolvedPath, "utf8")) as Record<string, unknown>;
  if (!raw || typeof raw !== "object") {
    throw new Error(`配置文件内容必须是 JSON 对象：${resolvedPath}`);
  }
  if (typeof raw.baseUrl !== "string" || !raw.baseUrl.trim()) {
    throw new Error(`配置文件缺少有效的 baseUrl：${resolvedPath}`);
  }
  if (!Array.isArray(raw.routes) || raw.routes.length === 0) {
    throw new Error(`配置文件 routes 必须是非空数组：${resolvedPath}`);
  }
  if (raw.routes.length > 20) {
    throw new Error(`配置文件 routes 最多支持 20 条，当前为 ${raw.routes.length} 条`);
  }

  let auth: string | undefined;
  if (raw.auth !== undefined) {
    if (typeof raw.auth !== "string") throw new Error("配置文件 auth 字段必须是字符串");
    const trimmed = raw.auth.trim();
    if (trimmed !== "auto" && trimmed !== "none" && !isValidProfileName(trimmed)) {
      throw new Error(
        `安全限制：配置文件 auth 仅支持 "auto"、"none" 或本机命名 profile（禁止写入本地文件路径）：${trimmed}`,
      );
    }
    auth = trimmed;
  }

  const routes: BatchRouteInput[] = raw.routes.map((item, idx) => {
    if (typeof item === "string") {
      if (!item.trim()) throw new Error(`routes[${idx}] 不能为空字符串`);
      return item.trim();
    }
    if (item && typeof item === "object" && typeof (item as { path?: unknown }).path === "string") {
      const obj = item as { path: string; label?: string; steps?: unknown[]; viewports?: ViewportPreset[] };
      if (!obj.path.trim()) throw new Error(`routes[${idx}].path 不能为空`);
      return {
        path: obj.path.trim(),
        ...(typeof obj.label === "string" && obj.label.trim() ? { label: obj.label.trim() } : {}),
        ...(Array.isArray(obj.steps) ? { steps: obj.steps as never } : {}),
        ...(Array.isArray(obj.viewports) ? { viewports: obj.viewports } : {}),
      };
    }
    throw new Error(`routes[${idx}] 必须是路径字符串或包含 path 字段的对象`);
  });

  return {
    resolvedPath,
    config: {
      baseUrl: raw.baseUrl.trim(),
      routes,
      auth,
      viewports: Array.isArray(raw.viewports) ? (raw.viewports as ViewportPreset[]) : undefined,
      ignoreThirdPartyErrors:
        typeof raw.ignoreThirdPartyErrors === "boolean" ? raw.ignoreThirdPartyErrors : undefined,
    },
  };
}
