// Sightline CLI 入口：sightline <url> | batch | auth | mcp | open | compare | doctor
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { ActionStep, AuditRun, BatchRun } from "@sightline/probe";
import { AuthStore, captureAuthProfile, defaultAuthDir } from "./auth";
import { resolveBrowserExecutable } from "./browser";
import { compareRuns } from "./compare";
import { loadBatchConfig } from "./config";
import { buildStandaloneHtmlReport } from "./export-html";
import { runMcpServer } from "./mcp";
import { normalizeTargetUrl, runAudit, runBatchAudit } from "./runner";
import { startBoardServer } from "./server";
import { defaultRunsDir, RunStore } from "./store";

function printHelp(): void {
  console.log(`Sightline v0.2.0 — Multi-viewport visual QA instrument & MCP server

Usage:
  sightline <url> [options]                     Audit a localhost or web URL & open live board
  sightline <baseUrl> --routes /,/a,/b          Batch-audit multiple routes sharing one Chrome process
  sightline batch [--config file.json]          Batch-audit routes defined in sightline.config.json
  sightline auth <url> [--name profile]         Open Chrome to log in once & save local storageState
  sightline auth list                           List saved local auth profiles
  sightline auth clear <profile|--all>          Delete saved local auth profile(s)
  sightline mcp [--out DIR]                     Run stdio MCP server (for Codex / Antigravity / Cursor)
  sightline open [runId] [--out DIR]            Open live board for latest or specific run
  sightline compare <before> <after>            Compare two runs (fixed / remaining / regressions)
  sightline doctor                              Verify local Chrome, cache/auth dirs & print MCP config

Options:
  --routes <r1,r2,...>       Comma-separated route paths or URLs for multi-route batch audit
  --config <file.json>       Path to sightline.config.json (used with 'batch')
  --auth <profile|path>      Use named local auth profile or Playwright storageState JSON file
  --no-auth                  Force anonymous scan (skip auto-matched origin auth profile)
  --header "Key: Value"      Add same-origin request header (repeatable; never sent to 3rd-party origins)
  --ignore-third-party       Ignore third-party failed requests and CORS console errors
  --no-ignore-third-party    Report third-party failed requests even on public sites
  --no-open                  Run audit and exit without launching the local web board
  --json                     Print full structured JSON output to stdout
  --export <file.html>       Save a standalone offline HTML report with embedded screenshots
  --out <dir>                Custom directory for saved runs (default: ~/.cache/sightline/runs)
  --auth-dir <dir>           Custom directory for auth profiles (default: ~/.cache/sightline/auth)
  --port <number>            Port for local board server (default: random free port on 127.0.0.1)
  --steps <json|file>        Optional JSON array (or path to JSON file) of setup steps
  -h, --help                 Show help
`);
}

function openBrowser(url: string): void {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  const child = spawn(cmd, args, { stdio: "ignore", detached: true });
  child.unref();
}

function parseStepsArg(raw: string | undefined): ActionStep[] | undefined {
  if (!raw) return undefined;
  const content = existsSync(raw) ? readFileSync(raw, "utf8") : raw;
  const parsed = JSON.parse(content);
  if (!Array.isArray(parsed)) throw new Error("--steps 必须是 JSON 数组");
  return parsed as ActionStep[];
}

function parseHeaderLine(raw: string): [string, string] {
  const idx = raw.indexOf(":");
  if (idx <= 0) throw new Error(`无效的 --header 格式（应为 "Name: Value"）：${raw}`);
  const key = raw.slice(0, idx).trim();
  const value = raw.slice(idx + 1).trim();
  if (!key) throw new Error(`无效的 --header 名称：${raw}`);
  return [key, value];
}

function printSummary(run: AuditRun, boardUrl?: string): void {
  const reset = "\x1b[0m";
  const red = "\x1b[31m";
  const yellow = "\x1b[33m";
  const green = "\x1b[32m";
  const dim = "\x1b[2m";
  const bold = "\x1b[1m";

  const authTag = run.authProfile ? ` ${dim}[auth:${run.authProfile}]${reset}` : "";
  console.log(`\n${bold}SIGHTLINE${reset}  ${run.url}${authTag}  ${dim}(${run.runId} · ${(run.durationMs / 1000).toFixed(2)}s)${reset}`);

  if (run.authRedirectDetected) {
    console.log(
      `  ${yellow}⚠ Auth session expired — redirected to ${run.finalUrl || "login page"}. Findings skipped.${reset}`,
    );
    console.log(`  ${dim}Re-authenticate with: sightline auth ${run.url}${reset}`);
  }

  for (const vp of run.viewports) {
    const tag =
      vp.status === "auth-expired"
        ? `${yellow}auth-expired (redirected)${reset}`
        : vp.status === "single-theme"
          ? `${dim}single-theme (deduped)${reset}`
          : vp.status === "error"
            ? `${red}error: ${vp.errorMessage}${reset}`
            : vp.findingCount === 0
              ? `${green}0 issues${reset}`
              : `${vp.criticalCount ? red : yellow}${vp.findingCount} issue(s)${reset} ${dim}(${vp.criticalCount} critical, ${vp.warningCount} warning)${reset}`;
    const darkNote = vp.darkActivation && vp.darkActivation !== "media" ? ` ${dim}[${vp.darkActivation}]${reset}` : "";
    console.log(`  • ${vp.id.padEnd(15)} ${String(vp.width).padStart(4)}×${String(vp.height).padEnd(4)}  ${tag}${darkNote}`);
  }

  if (!run.authRedirectDetected) {
    if (run.findings.length > 0) {
      console.log("");
      for (const f of run.findings.slice(0, 12)) {
        const sev = f.severity === "critical" ? `${red}CRIT${reset}` : `${yellow}WARN${reset}`;
        console.log(`  ${sev}  ${dim}[${f.viewport}]${reset} ${f.rule}  ${bold}${f.selector}${reset}`);
        console.log(`        ${f.summary}`);
      }
      if (run.findings.length > 12) {
        console.log(`  ${dim}...and ${run.findings.length - 12} more finding(s)${reset}`);
      }
    } else {
      console.log(`\n  ${green}✓ All viewports clean — 0 visual defects detected.${reset}`);
    }
  }

  if (run.comparedToPrevious) {
    const d = run.comparedToPrevious;
    const regTxt = d.regressionCount ? `${red}${d.regressionCount} regression(s)${reset}` : `${dim}0 regressions${reset}`;
    console.log(
      `\n  ${dim}Δ vs previous (${d.previousRunId}):${reset} ${green}${d.fixedCount} fixed${reset} · ${d.remainingCount} remaining · ${regTxt}`,
    );
  }

  if (boardUrl) {
    console.log(`\n  Board: ${boardUrl}`);
    console.log(`  ${dim}Press Ctrl+C to stop local board server.${reset}\n`);
  }
}

function printBatchSummary(batch: BatchRun, boardUrl?: string): void {
  const reset = "\x1b[0m";
  const red = "\x1b[31m";
  const yellow = "\x1b[33m";
  const green = "\x1b[32m";
  const dim = "\x1b[2m";
  const bold = "\x1b[1m";

  console.log(
    `\n${bold}SIGHTLINE BATCH${reset}  ${batch.baseUrl}  ${dim}(${batch.batchId} · ${batch.summary.totalRoutes} routes · ${(batch.durationMs / 1000).toFixed(2)}s)${reset}`,
  );
  for (const r of batch.routes) {
    const badge = r.authRedirectDetected
      ? `${yellow}auth-expired${reset}`
      : r.total === 0
        ? `${green}0 issues${reset}`
        : `${r.critical ? red : yellow}${r.total} issue(s)${reset} ${dim}(${r.critical} crit, ${r.warning} warn)${reset}`;
    const delta = r.comparedToPrevious
      ? ` ${dim}Δ ${r.comparedToPrevious.fixedCount} fixed / ${r.comparedToPrevious.regressionCount} reg${reset}`
      : "";
    console.log(`  • ${r.routeLabel.padEnd(24)} ${badge} ${dim}[${(r.durationMs / 1000).toFixed(1)}s]${reset}${delta}`);
  }
  console.log(
    `\n  Summary: ${green}${batch.summary.cleanRoutes}/${batch.summary.totalRoutes} clean${reset} · ${batch.summary.critical ? red : dim}${batch.summary.critical} critical${reset} · ${batch.summary.warning ? yellow : dim}${batch.summary.warning} warning${reset}${batch.summary.authExpiredRoutes ? ` · ${yellow}${batch.summary.authExpiredRoutes} auth-expired${reset}` : ""}`,
  );
  if (boardUrl) {
    console.log(`\n  Board: ${boardUrl}`);
    console.log(`  ${dim}Press Ctrl+C to stop local board server.${reset}\n`);
  }
}

function runDoctor(outDir: string, authDir: string): void {
  const store = new RunStore(outDir);
  const authStore = new AuthStore(authDir);
  const runs = store.listRuns({ limit: 50 });
  const profiles = authStore.listProfiles();
  const binPath = fileURLToPath(import.meta.url);
  const nodePath = process.execPath;
  let browserStatus = "";
  try {
    browserStatus = `✓ ${resolveBrowserExecutable()}`;
  } catch (err) {
    browserStatus = `✗ ${err instanceof Error ? err.message : String(err)}`;
  }

  console.log(`Sightline Doctor\n`);
  console.log(`  Node:       ${process.version} (${nodePath})`);
  console.log(`  Browser:    ${browserStatus}`);
  console.log(`  Runs dir:   ${store.rootDir} (${runs.length} saved run(s))`);
  console.log(`  Auth dir:   ${authStore.rootDir} (${profiles.length} saved profile(s))`);
  console.log(`\nCodex (~/.codex/config.toml):\n`);
  console.log(`[mcp_servers.sightline]`);
  console.log(`command = ${JSON.stringify(nodePath)}`);
  console.log(`args = [${JSON.stringify(binPath)}, "mcp"]`);
  console.log(`\n  # or run: codex mcp add sightline -- ${nodePath} ${binPath} mcp`);
  console.log(`\nAntigravity / Claude Code / Cursor (mcp_config.json):\n`);
  console.log(
    JSON.stringify(
      {
        mcpServers: {
          sightline: {
            command: nodePath,
            args: [binPath, "mcp"],
          },
        },
      },
      null,
      2,
    ),
  );
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv.includes("-h") || argv.includes("--help")) {
    printHelp();
    return;
  }

  let noOpen = false;
  let asJson = false;
  let exportPath: string | undefined;
  let outDir = defaultRunsDir();
  let authDir = defaultAuthDir();
  let port = 0;
  let stepsRaw: string | undefined;
  let routesRaw: string | undefined;
  let configPath: string | undefined;
  let authArg: string | undefined;
  let authName: string | undefined;
  let authTimeout: number | undefined;
  let clearAllFlag = false;
  let ignoreThirdParty: boolean | undefined;
  const headers: Record<string, string> = {};
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--no-open") noOpen = true;
    else if (arg === "--json") asJson = true;
    else if (arg === "--export") exportPath = argv[++i];
    else if (arg === "--out") outDir = argv[++i] || outDir;
    else if (arg === "--auth-dir") authDir = argv[++i] || authDir;
    else if (arg === "--port") port = Number(argv[++i] || "0");
    else if (arg === "--steps") stepsRaw = argv[++i];
    else if (arg === "--routes") routesRaw = argv[++i];
    else if (arg === "--config") configPath = argv[++i];
    else if (arg === "--auth") authArg = argv[++i];
    else if (arg === "--no-auth") authArg = "none";
    else if (arg === "--name") authName = argv[++i];
    else if (arg === "--timeout") authTimeout = Number(argv[++i] || "300");
    else if (arg === "--all") clearAllFlag = true;
    else if (arg === "--ignore-third-party") ignoreThirdParty = true;
    else if (arg === "--no-ignore-third-party") ignoreThirdParty = false;
    else if (arg === "--header") {
      const raw = argv[++i];
      if (!raw) throw new Error("--header 缺少值");
      const [k, v] = parseHeaderLine(raw);
      headers[k] = v;
    } else if (!arg.startsWith("-")) positional.push(arg);
    else throw new Error(`未知选项：${arg}`);
  }

  const cmd = positional[0];
  const authStore = new AuthStore(authDir);

  if (cmd === "doctor") {
    runDoctor(outDir, authDir);
    return;
  }

  if (cmd === "auth") {
    const sub = positional[1];
    if (!sub || sub === "list") {
      const list = authStore.listProfiles();
      if (asJson) {
        console.log(JSON.stringify(list, null, 2));
      } else if (list.length === 0) {
        console.log(`No saved auth profiles in ${authStore.rootDir}. Run: sightline auth <url>`);
      } else {
        console.log(`Saved auth profiles (${authStore.rootDir}):\n`);
        for (const p of list) {
          console.log(`  • ${p.name.padEnd(22)} ${p.cookieCount} cookie(s) · ${p.origins.join(", ") || "-"} (${p.updatedAt})`);
        }
      }
      return;
    }
    if (sub === "clear") {
      if (clearAllFlag) {
        const count = authStore.clearAll();
        console.log(`Cleared ${count} auth profile(s).`);
        return;
      }
      const target = positional[2];
      if (!target) throw new Error("请指定要清除的 profile 名称，或使用 --all");
      const removed = authStore.clearProfile(target);
      console.log(removed ? `Cleared auth profile '${target}'.` : `Auth profile '${target}' not found.`);
      return;
    }
    const targetUrl = normalizeTargetUrl(sub);
    const saved = await captureAuthProfile({
      url: targetUrl,
      name: authName,
      authStore,
      timeoutSec: authTimeout,
    });
    console.log(
      `✓ Saved auth profile '${saved.name}' (${saved.cookieCount} cookie(s), origins: ${saved.origins.join(", ") || "-"})`,
    );
    return;
  }

  const store = new RunStore(outDir);

  if (cmd === "mcp") {
    await runMcpServer(store, authStore);
    return;
  }

  if (cmd === "compare") {
    const before = store.loadRun(positional[1] || "");
    const after = store.loadRun(positional[2] || "");
    if (!before || !after) throw new Error("请提供有效的 beforeRunId 与 afterRunId");
    const diff = compareRuns(before, after);
    if (asJson) {
      console.log(JSON.stringify(diff, null, 2));
    } else {
      console.log(
        `Compare ${diff.beforeRunId} -> ${diff.afterRunId}: fixed=${diff.summary.fixedCount}, remaining=${diff.summary.remainingCount}, regressions=${diff.summary.regressionCount}`,
      );
    }
    return;
  }

  if (cmd === "open") {
    const targetId = positional[1] || store.listRuns({ limit: 1 })[0]?.runId;
    const handle = await startBoardServer({ store, authStore, port });
    const url = handle.boardUrl(targetId ? { runId: targetId } : undefined);
    console.log(`Sightline Board: ${url}`);
    if (!noOpen) openBrowser(url);
    await new Promise(() => {});
    return;
  }

  // 批量模式：sightline batch [--config ...] 或 sightline <baseUrl> --routes /,/a,/b
  if (cmd === "batch" || routesRaw) {
    let baseUrl = "";
    let routes: import("@sightline/probe").BatchRouteInput[] = [];
    let effectiveAuth = authArg;
    let effectiveViewports: import("@sightline/probe").ViewportPreset[] | undefined;
    let effectiveIgnore3p = ignoreThirdParty;
    let allowArbitraryAuthPath = Boolean(authArg);

    if (cmd === "batch" && !routesRaw) {
      const { config } = loadBatchConfig(configPath);
      baseUrl = config.baseUrl;
      routes = config.routes;
      if (!effectiveAuth) {
        effectiveAuth = config.auth;
        allowArbitraryAuthPath = false;
      }
      effectiveViewports = config.viewports;
      if (effectiveIgnore3p === undefined) effectiveIgnore3p = config.ignoreThirdPartyErrors;
    } else {
      const urlCandidate = cmd === "batch" || cmd === "audit" ? positional[1] : cmd;
      if (!urlCandidate) throw new Error("请提供 baseUrl，例如 sightline http://localhost:3000 --routes /,/pricing");
      baseUrl = urlCandidate;
      routes = (routesRaw || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }

    const { batch } = await runBatchAudit({
      baseUrl,
      routes,
      viewports: effectiveViewports,
      store,
      auth: effectiveAuth,
      authStore,
      allowArbitraryAuthPath,
      headers: Object.keys(headers).length ? headers : undefined,
      ignoreThirdPartyErrors: effectiveIgnore3p,
    });

    if (asJson && noOpen) {
      console.log(JSON.stringify(batch, null, 2));
      return;
    }

    if (noOpen) {
      printBatchSummary(batch);
      if (batch.summary.critical > 0) process.exitCode = 1;
      return;
    }

    const handle = await startBoardServer({ store, authStore, port });
    const boardUrl = handle.boardUrl({ batchId: batch.batchId, runId: batch.routes[0]?.runId });
    if (asJson) {
      console.log(JSON.stringify({ ...batch, boardUrl }, null, 2));
    } else {
      printBatchSummary(batch, boardUrl);
    }
    openBrowser(boardUrl);

    process.on("SIGINT", async () => {
      await handle.close();
      process.exit(0);
    });
    await new Promise(() => {});
    return;
  }

  // 默认命令：sightline <url>（同时兼容 sightline audit <url>）
  const targetUrl = cmd === "audit" ? positional[1] : cmd;
  if (!targetUrl) throw new Error("请提供要扫描的目标 URL，例如 sightline http://localhost:3000");
  const steps = parseStepsArg(stepsRaw);
  const run = await runAudit({
    url: targetUrl,
    steps,
    store,
    auth: authArg,
    authStore,
    allowArbitraryAuthPath: Boolean(authArg),
    headers: Object.keys(headers).length ? headers : undefined,
    ignoreThirdPartyErrors: ignoreThirdParty,
  });

  if (exportPath) {
    mkdirSync(dirname(exportPath), { recursive: true });
    const html = buildStandaloneHtmlReport(run, store);
    writeFileSync(exportPath, html, "utf8");
    if (!asJson) console.log(`Exported offline HTML report -> ${exportPath}`);
  }

  if (asJson && noOpen) {
    console.log(JSON.stringify(run, null, 2));
    return;
  }

  if (noOpen) {
    printSummary(run);
    if (run.summary.critical > 0) process.exitCode = 1;
    return;
  }

  const handle = await startBoardServer({ store, authStore, port });
  const boardUrl = handle.boardUrl({ runId: run.runId });
  if (asJson) {
    console.log(JSON.stringify({ ...run, boardUrl }, null, 2));
  } else {
    printSummary(run, boardUrl);
  }
  openBrowser(boardUrl);

  process.on("SIGINT", async () => {
    await handle.close();
    process.exit(0);
  });
  await new Promise(() => {});
}

main().catch((err) => {
  console.error(`Sightline error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
