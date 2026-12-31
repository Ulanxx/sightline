// Before / After 视觉回归对比器（按视口 + 主题 + 规则 + 归一化选择器精确对齐）
import type { AuditRun, CompareResult, Finding } from "@sightline/probe";

function normalizeSelector(selector: string): string {
  return selector.replace(/\s+/g, " ").trim().toLowerCase();
}

function findingKey(f: Finding): string {
  return `${f.viewport}|${f.scheme}|${f.rule}|${normalizeSelector(f.selector)}`;
}

/** 比较两次扫描：计算已修复、仍残留以及新引入的视觉回归 */
export function compareRuns(before: AuditRun, after: AuditRun): CompareResult {
  const beforePool = new Map<string, Finding[]>();
  for (const f of before.findings) {
    const key = findingKey(f);
    const list = beforePool.get(key) ?? [];
    list.push(f);
    beforePool.set(key, list);
  }

  const remaining: Finding[] = [];
  const regressions: Finding[] = [];

  for (const f of after.findings) {
    const key = findingKey(f);
    const bucket = beforePool.get(key);
    if (bucket && bucket.length > 0) {
      bucket.shift();
      remaining.push(f);
    } else {
      regressions.push(f);
    }
  }

  const fixed: Finding[] = [];
  for (const leftover of beforePool.values()) {
    fixed.push(...leftover);
  }

  return {
    beforeRunId: before.runId,
    afterRunId: after.runId,
    url: after.url,
    fixed,
    remaining,
    regressions,
    summary: {
      beforeTotal: before.findings.length,
      afterTotal: after.findings.length,
      fixedCount: fixed.length,
      remainingCount: remaining.length,
      regressionCount: regressions.length,
    },
  };
}
