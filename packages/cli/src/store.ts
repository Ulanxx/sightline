// 本地 Run / Batch 产物存储与自动滚动清理（默认 ~/.cache/sightline/runs，保留最近 60 次）
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AuditRun, BatchRun } from "@sightline/probe";

const MAX_RETAINED_RUNS = 60;
const MAX_RETAINED_BATCHES = 20;
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,79}$/;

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

export function generateBatchId(): string {
  return `batch-${generateRunId()}`;
}

export class RunStore {
  readonly rootDir: string;
  readonly batchesDir: string;

  constructor(rootDir = defaultRunsDir()) {
    this.rootDir = rootDir;
    this.batchesDir = join(this.rootDir, "_batches");
    mkdirSync(this.rootDir, { recursive: true });
    mkdirSync(this.batchesDir, { recursive: true });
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

  saveManifest(run: AuditRun, options?: { skipPrune?: boolean }): void {
    const dir = this.runDir(run.runId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(run, null, 2), "utf8");
    if (!options?.skipPrune) this.pruneOldRuns();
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

  listRuns(filter?: { url?: string; limit?: number; excludeAuthExpired?: boolean }): AuditRun[] {
    if (!existsSync(this.rootDir)) return [];
    const entries = readdirSync(this.rootDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("_") && isValidId(d.name))
      .map((d) => d.name)
      .sort()
      .reverse();

    const runs: AuditRun[] = [];
    const limit = Math.max(1, Math.min(100, filter?.limit ?? 20));
    for (const id of entries) {
      const run = this.loadRun(id);
      if (!run) continue;
      if (filter?.url && run.url !== filter.url) continue;
      if (filter?.excludeAuthExpired && run.authRedirectDetected) continue;
      runs.push(run);
      if (runs.length >= limit) break;
    }
    return runs;
  }

  /** 保存不可变批次快照索引（供活画板 Batch Route Strip 与 MCP 引用） */
  saveBatch(batch: BatchRun): void {
    if (!isValidId(batch.batchId)) throw new Error(`无效的 batchId：${batch.batchId}`);
    mkdirSync(this.batchesDir, { recursive: true });
    writeFileSync(join(this.batchesDir, `${batch.batchId}.json`), JSON.stringify(batch, null, 2), "utf8");
    this.pruneOldRuns();
  }

  loadBatch(batchId: string): BatchRun | null {
    if (!isValidId(batchId)) return null;
    const file = join(this.batchesDir, `${batchId}.json`);
    if (!existsSync(file)) return null;
    try {
      return JSON.parse(readFileSync(file, "utf8")) as BatchRun;
    } catch {
      return null;
    }
  }

  listBatches(limit = 15): BatchRun[] {
    if (!existsSync(this.batchesDir)) return [];
    const files = readdirSync(this.batchesDir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith(".json"))
      .map((d) => d.name.slice(0, -".json".length))
      .filter((id) => isValidId(id))
      .sort()
      .reverse();

    const out: BatchRun[] = [];
    for (const id of files.slice(0, Math.max(1, Math.min(50, limit)))) {
      const b = this.loadBatch(id);
      if (b) out.push(b);
    }
    return out;
  }

  /** 读取单张红框裁剪 PNG 的 Buffer（供 MCP get_finding_image 按需返回） */
  readCropBuffer(runId: string, findingId: string): Buffer | null {
    if (!isValidId(runId) || !isValidId(findingId)) return null;
    const file = join(this.rootDir, runId, "crops", `${findingId}.png`);
    if (!existsSync(file)) return null;
    return readFileSync(file);
  }

  /** 仅保留最近 MAX_RETAINED_RUNS 次记录，同时清理过期孤儿批次索引 */
  pruneOldRuns(): void {
    if (!existsSync(this.rootDir)) return;
    const dirs = readdirSync(this.rootDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("_") && isValidId(d.name))
      .map((d) => d.name)
      .sort()
      .reverse();

    const keptSet = new Set(dirs.slice(0, MAX_RETAINED_RUNS));
    for (const oldId of dirs.slice(MAX_RETAINED_RUNS)) {
      rmSync(join(this.rootDir, oldId), { recursive: true, force: true });
    }

    if (existsSync(this.batchesDir)) {
      const batchFiles = readdirSync(this.batchesDir, { withFileTypes: true })
        .filter((d) => d.isFile() && d.name.endsWith(".json"))
        .map((d) => d.name)
        .sort()
        .reverse();

      batchFiles.forEach((fname, idx) => {
        const full = join(this.batchesDir, fname);
        if (idx >= MAX_RETAINED_BATCHES) {
          rmSync(full, { force: true });
          return;
        }
        try {
          const parsed = JSON.parse(readFileSync(full, "utf8")) as BatchRun;
          const anyAlive = (parsed.routes ?? []).some((r) => keptSet.has(r.runId));
          if (!anyAlive) rmSync(full, { force: true });
        } catch {
          rmSync(full, { force: true });
        }
      });
    }
  }
}
