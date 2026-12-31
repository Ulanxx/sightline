// 一键启动本地体验环境：托管内置翻车/修复示例页，预跑 Before/After 两次扫描并打开 Sightline 活画板
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { defaultRunsDir, runAudit, RunStore, startBoardServer } from "../packages/cli/dist/index.js";

const fixtureHtml = readFileSync(resolve("fixtures/buggy-landing.html"), "utf8");
const fixtureServer = createServer((req, res) => {
  const u = new URL(req.url || "/", "http://127.0.0.1");
  if (u.pathname === "/" || u.pathname === "/index.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(fixtureHtml);
    return;
  }
  res.writeHead(404);
  res.end("Not found");
});

await new Promise((ok) => fixtureServer.listen(0, "127.0.0.1", ok));
const fPort = fixtureServer.address().port;
const buggyUrl = `http://127.0.0.1:${fPort}/`;
const fixedUrl = `http://127.0.0.1:${fPort}/?fixed=1`;

const store = new RunStore(defaultRunsDir());
console.log("1/2 正在扫描翻车页（Before）...");
const before = await runAudit({ url: buggyUrl, store });
console.log(`    ✓ ${before.runId} · ${before.summary.total} 个缺陷（${(before.durationMs / 1000).toFixed(2)}s）`);

console.log("2/2 正在扫描修复页（After）...");
const after = await runAudit({ url: fixedUrl, store });
console.log(`    ✓ ${after.runId} · ${after.summary.total} 个缺陷（${(after.durationMs / 1000).toFixed(2)}s）`);

const board = await startBoardServer({ store });
const gridUrl = board.boardUrl({ runId: before.runId });
const compareUrl = board.boardUrl({ runId: after.runId, compareBefore: before.runId, compareAfter: after.runId });

console.log(`\nSightline 活画板已就绪：`);
console.log(`  • 四视口红框视图：${gridUrl}`);
console.log(`  • 修前/修后滑块对比：${compareUrl}`);
console.log(`  • 示例页（可在顶栏反复重扫）：${buggyUrl}  或  ${fixedUrl}`);
console.log(`\n按 Ctrl+C 停止本地服务。`);

if (!process.argv.includes("--no-open")) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", gridUrl] : [gridUrl];
  const child = spawn(cmd, args, { stdio: "ignore", detached: true });
  child.unref();
}

process.on("SIGINT", async () => {
  await board.close();
  fixtureServer.close();
  process.exit(0);
});
