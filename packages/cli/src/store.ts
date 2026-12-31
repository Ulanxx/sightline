// 本地 Run 产物存储与自动滚动清理（默认 ~/.cache/sightline/runs，保留最近 20 次）
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AuditRun } from "@sightline/probe";

const MAX_RETAINED_RUNS = 20;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{3,80}$/;

export function defaultRunsDir(): string {
  if (process.env.SIGHTLINE_OUT_DIR) return process.env.SIGHTLINE_OUT_DIR;
  return join(homedir(), ".cache", "sightline", "runs");
}

export function isValidId(id: string): boolean {
  return SAFE_ID_RE.test(id);
}

export function generateRunId(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${stamp}-${randomBytes(2).toString("hex")}`;
}

export class RunStore {
  readonly rootDir: string;

  constructor(rootDir = defaultRunsDir()) {
    this.rootDir = rootDir;
    mkdirSync(this.rootDir, { recursive: true });
  }

  runDir(runId: string): string {
    if (!isValidId(runId)) throw new Error(`无效的 runId：${runId}`);
    return join(this.rootDir, runId);
  }

  cropsDir(runId: string): string {
    return join(this.runDir(runId), "crops");
  }

  prepareRunDir(runId: string): { dir: string; cropsDir: string } {
    const dir = this.runDir(runId);
    const cropsDir = this.cropsDir(runId);
    mkdirSync(cropsDir, { recursive: true });
    return { dir, cropsDir };
  }

  saveManifest(run: AuditRun): void {
    const dir = this.runDir(run.runId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(run, null, 2), "utf8");
    this.pruneOldRuns();
  }

  loadRun(runId: string): AuditRun | null {
    if (!isValidId(runId)) return null;
    const manifestPath = join(this.rootDir, runId, "manifest.json");
    if (!existsSync(manifestPath)) return null;
    try {
      return JSON.parse(readFileSync(manifestPath, "utf8")) as AuditRun;
    } catch {
      return null;
    }
  }

  listRuns(filter?: { url?: string; limit?: number }): AuditRun[] {
    if (!existsSync(this.rootDir)) return [];
    const entries = readdirSync(this.rootDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && isValidId(d.name))
      .map((d) => d.name)
      .sort()
      .reverse();

    const runs: AuditRun[] = [];
    const limit = Math.max(1, Math.min(100, filter?.limit ?? 20));
    for (const id of entries) {
      const run = this.loadRun(id);
      if (!run) continue;
      if (filter?.url && run.url !== filter.url) continue;
      runs.push(run);
      if (runs.length >= limit) break;
    }
    return runs;
  }

  /** 读取单张红框裁剪 PNG 的 Buffer（供 MCP get_finding_image 按需返回） */
  readCropBuffer(runId: string, findingId: string): Buffer | null {
    if (!isValidId(runId) || !isValidId(findingId)) return null;
    const file = join(this.rootDir, runId, "crops", `${findingId}.png`);
    if (!existsSync(file)) return null;
    return readFileSync(file);
  }

  /** 仅保留最近 MAX_RETAINED_RUNS 次记录，避免磁盘堆积 */
  pruneOldRuns(): void {
    if (!existsSync(this.rootDir)) return;
    const dirs = readdirSync(this.rootDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && isValidId(d.name))
      .map((d) => d.name)
      .sort()
      .reverse();

    for (const oldId of dirs.slice(MAX_RETAINED_RUNS)) {
      rmSync(join(this.rootDir, oldId), { recursive: true, force: true });
    }
  }
}
