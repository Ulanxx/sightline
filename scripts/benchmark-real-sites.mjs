#!/usr/bin/env node
// 外部 10+ 现代主流框架真实站点压测基准脚本（独立运行，不进默认 CI，用于持续压低误报率）
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAudit, RunStore } from "../packages/cli/dist/index.js";

const PRIMARY_SITES = [
  { name: "shadcn-ui", url: "https://ui.shadcn.com/" },
  { name: "tailwindcss", url: "https://tailwindcss.com/" },
  { name: "vite", url: "https://vite.dev/" },
  { name: "playwright", url: "https://playwright.dev/" },
  { name: "astro", url: "https://astro.build/" },
  { name: "nextjs", url: "https://nextjs.org/" },
  { name: "react-dev", url: "https://react.dev/" },
  { name: "github-docs", url: "https://docs.github.com/en" },
  { name: "mdn", url: "https://developer.mozilla.org/en-US/" },
  { name: "hacker-news", url: "https://news.ycombinator.com/" },
];

const FALLBACK_SITES = [
  { name: "vitest", url: "https://vitest.dev/" },
  { name: "esbuild", url: "https://esbuild.github.io/" },
  { name: "svelte", url: "https://svelte.dev/" },
  { name: "vuejs", url: "https://vuejs.org/" },
  { name: "biome", url: "https://biomejs.dev/" },
];

const args = process.argv.slice(2);
const filterIdx = args.indexOf("--only");
const onlyFilter = filterIdx >= 0 ? (args[filterIdx + 1] || "").split(",").filter(Boolean) : null;
const jsonOutIdx = args.indexOf("--json-out");
const jsonOutPath = jsonOutIdx >= 0 ? args[jsonOutIdx + 1] : null;
const keepDir = args.includes("--keep");

const workDir = mkdtempSync(join(tmpdir(), "sightline-bench-"));
const store = new RunStore(join(workDir, "runs"));

const queue = onlyFilter
  ? [...PRIMARY_SITES, ...FALLBACK_SITES].filter((s) => onlyFilter.includes(s.name))
  : PRIMARY_SITES;
const targetCount = onlyFilter ? queue.length : 10;
const results = [];

async function auditSite(site) {
  const run = await runAudit({
    url: site.url,
    store,
    auth: "none",
    ignoreThirdPartyErrors: true,
  });
  const okVps = run.viewports.filter((v) => v.status === "ok" || v.status === "single-theme").length;
  return { site, run, okVps };
}

try {
  const candidates = onlyFilter ? queue : [...PRIMARY_SITES, ...FALLBACK_SITES];
  for (const site of candidates) {
    if (results.length >= targetCount) break;
    process.stdout.write(`Auditing ${site.name.padEnd(14)} ${site.url} ... `);
    try {
      const { run, okVps } = await auditSite(site);
      if (okVps < 3) {
        console.log(`SKIP (only ${okVps}/4 viewports loaded: ${run.viewports.map((v) => v.errorMessage || v.status).join("; ")})`);
        continue;
      }
      const darkVp = run.viewports.find((v) => v.id === "desktop-dark");
      const byRule = {};
      for (const f of run.findings) byRule[f.rule] = (byRule[f.rule] || 0) + 1;
      console.log(
        `${(run.durationMs / 1000).toFixed(1)}s | dark=${darkVp?.darkActivation || darkVp?.status} | total=${run.summary.total} (crit=${run.summary.critical}, warn=${run.summary.warning}) ${JSON.stringify(byRule)}`,
      );
      results.push({
        name: site.name,
        url: site.url,
        runId: run.runId,
        durationMs: run.durationMs,
        darkMode: darkVp?.darkActivation || darkVp?.status,
        summary: run.summary,
        byRule,
        findings: run.findings.map((f) => ({
          id: f.id,
          viewport: f.viewport,
          rule: f.rule,
          severity: f.severity,
          selector: f.selector,
          textSnippet: f.textSnippet,
          summary: f.summary,
          measured: f.measured,
        })),
      });
    } catch (err) {
      console.log(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  console.log(`\n=== BENCHMARK SUMMARY (${results.length} sites) ===`);
  let totalFindings = 0;
  const globalByRule = {};
  for (const r of results) {
    totalFindings += r.summary.total;
    for (const [k, v] of Object.entries(r.byRule)) globalByRule[k] = (globalByRule[k] || 0) + v;
    if (r.findings.length > 0) {
      console.log(`\n[${r.name}] ${r.url} (${r.findings.length} finding(s), dark=${r.darkMode})`);
      for (const f of r.findings) {
        console.log(`  - [${f.severity}][${f.viewport}] ${f.rule} | ${f.selector} | ${f.summary} | ${JSON.stringify(f.measured)}`);
      }
    }
  }
  console.log(`\nTOTAL FINDINGS ACROSS ${results.length} REAL SITES: ${totalFindings}`);
  console.log(`BY RULE: ${JSON.stringify(globalByRule, null, 2)}`);

  if (jsonOutPath) {
    writeFileSync(jsonOutPath, JSON.stringify({ workDir, results, totalFindings, globalByRule }, null, 2), "utf8");
    console.log(`Saved benchmark JSON -> ${jsonOutPath}`);
  }
  if (keepDir) {
    console.log(`Artifacts kept in: ${workDir}`);
  }
} finally {
  if (!keepDir) rmSync(workDir, { recursive: true, force: true });
}
