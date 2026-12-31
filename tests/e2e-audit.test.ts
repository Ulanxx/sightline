// 端到端实测：真实本机 Chrome 扫描翻车示例页 vs 修复态 + 活画板安全校验 + MCP stdio 4 工具闭环
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compareRuns, runAudit, RunStore, startBoardServer } from "../packages/cli/src/index";

const fixtureHtml = readFileSync(resolve("fixtures/buggy-landing.html"), "utf8");
const darkButtonFalsePositiveHtml = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0"><style>
  *{box-sizing:border-box}
  body{margin:0;padding:32px;background:#ffffff;color:#111827;font:15px sans-serif}
  /* 局部按钮使用了 .dark 类名，绝不能被误判为根暗黑主题 */
  .dark,.primary{background:#111827;color:#ffffff;padding:10px 16px;border-radius:8px;border:0}
  .dark:focus-visible{outline:2px solid #2563eb}
  .grad-title{font-size:32px;font-weight:800;background:linear-gradient(90deg,#2563eb,#7c3aed);-webkit-background-clip:text;background-clip:text;color:transparent;-webkit-text-fill-color:transparent}
  .faded-card{opacity:0.35;color:#666}
</style></head><body>
  <h1 class="grad-title">Gradient Hero Heading</h1>
  <p class="faded-card">Intentionally muted watermark text</p>
  <button class="dark">Dark Styled Button</button>
  <div hidden><img id="hidden-lightbox-img" alt="Hidden modal preview" /></div>
</body></html>`;
const singleThemeHtml = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body style="background:#fff;color:#111;margin:0;padding:32px;font:16px sans-serif"><h1>Single Theme Page</h1><p>No dark stylesheet defined.</p></body></html>`;
const scrollPaneHtml = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0"><style>
  *{box-sizing:border-box}
  body{margin:0;height:100vh;display:flex;flex-direction:column;background:#111;color:#eee;font:13px sans-serif;overflow:hidden}
  .list{flex:1;overflow-y:auto;padding:8px;width:220px}
  .item{display:block;width:100%;margin-bottom:8px;padding:12px;background:#1f2430;color:#fff;border:0;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .item:focus-visible{outline:2px solid #589dff}
  footer{height:80px;background:#0a0c10;display:flex;align-items:center;padding:0 12px;gap:8px;flex-shrink:0}
  footer button{padding:8px 12px;background:#222;color:#fff;border:1px solid #444}
  footer button:focus-visible{outline:2px solid #589dff}
</style></head><body>
  <div class="list">
    ${Array.from({ length: 18 }, (_, i) => `<button class="item">very-long-workspace-file-path-number-${i + 1}-component.tsx</button>`).join("")}
  </div>
  <footer><button>Prev</button><button>Next</button></footer>
</body></html>`;

describe("Sightline E2E (Real Chrome + Board Security + MCP)", () => {
  let fixtureServer: Server;
  let fixtureBaseUrl = "";
  let tempDir = "";

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "sightline-e2e-"));
    fixtureServer = createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (url.pathname === "/" || url.pathname === "/index.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(fixtureHtml);
        return;
      }
      if (url.pathname === "/single-theme") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(singleThemeHtml);
        return;
      }
      if (url.pathname === "/scroll-pane") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(scrollPaneHtml);
        return;
      }
      if (url.pathname === "/dark-button-edge") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(darkButtonFalsePositiveHtml);
        return;
      }
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Not found");
    });

    await new Promise<void>((ok) => fixtureServer.listen(0, "127.0.0.1", () => ok()));
    const addr = fixtureServer.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    fixtureBaseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await new Promise<void>((ok) => fixtureServer.close(() => ok()));
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  });

  it("catches all 5 real defect classes on buggy page and drops to 0 on ?fixed=1", async () => {
    const store = new RunStore(join(tempDir, "runs-audit"));

    const before = await runAudit({ url: `${fixtureBaseUrl}/`, store });
    expect(before.viewports).toHaveLength(4);

    // 1. 暗黑两段安全探测识别出 [data-theme="dark"] 并抓到严重对比度崩坏
    const darkVp = before.viewports.find((v) => v.id === "desktop-dark");
    expect(darkVp?.darkActivation).toBe("data-theme-dark");
    expect(
      before.findings.some(
        (f) => f.viewport === "desktop-dark" && f.rule === "severe-contrast-break" && f.selector === "#btn-secondary-cta",
      ),
    ).toBe(true);

    // 2. 移动端抓到横向溢出
    expect(
      before.findings.some((f) => f.viewport === "mobile-light" && f.rule === "horizontal-overflow"),
    ).toBe(true);

    // 3. 窄屏抓到按钮裁切
    expect(
      before.findings.some(
        (f) => f.viewport === "narrow-light" && f.rule === "clipped-or-out-of-bounds" && f.selector === "#btn-hero-trial",
      ),
    ).toBe(true);

    // 4. 桌面端抓到遮挡 + 裂图 + 缺失键盘焦点样式
    expect(
      before.findings.some(
        (f) => f.viewport === "desktop-light" && f.rule === "obscured-or-overlapping" && f.selector === "#btn-signin",
      ),
    ).toBe(true);
    expect(
      before.findings.some((f) => f.viewport === "desktop-light" && f.rule === "broken-image"),
    ).toBe(true);
    expect(
      before.findings.some(
        (f) => f.viewport === "desktop-light" && f.rule === "missing-focus-indicator" && f.selector === "#nav-docs",
      ),
    ).toBe(true);

    // 5. 红框裁剪 PNG 真实落盘存在
    const withCrop = before.findings.find((f) => f.cropPath);
    expect(withCrop?.cropPath && existsSync(withCrop.cropPath)).toBe(true);

    // 6. 扫描修复态 ?fixed=1，验证零误报（0 个问题）
    const after = await runAudit({ url: `${fixtureBaseUrl}/?fixed=1`, store });
    expect(after.findings).toHaveLength(0);

    // 7. Before / After 对比确认全部修复且 0 回归
    const diff = compareRuns(before, after);
    expect(diff.summary.fixedCount).toBe(before.findings.length);
    expect(diff.summary.remainingCount).toBe(0);
    expect(diff.summary.regressionCount).toBe(0);
  });

  it("marks light-only sites as single-theme and avoids duplicate findings", async () => {
    const store = new RunStore(join(tempDir, "runs-single"));
    const run = await runAudit({ url: `${fixtureBaseUrl}/single-theme`, store });
    const darkVp = run.viewports.find((v) => v.id === "desktop-dark");
    expect(darkVp?.status).toBe("single-theme");
    expect(darkVp?.darkActivation).toBe("single-theme");
    expect(run.findings).toHaveLength(0);
  });

  it("produces 0 false positives on h-screen scroll panes and intentional text-overflow ellipsis", async () => {
    const store = new RunStore(join(tempDir, "runs-scroll"));
    const run = await runAudit({ url: `${fixtureBaseUrl}/scroll-pane`, store });
    expect(run.findings).toHaveLength(0);
  });

  it("ignores component .dark button classes, gradient bg-clip-text, and inherited low opacity", async () => {
    const store = new RunStore(join(tempDir, "runs-edge"));
    const first = await runAudit({ url: `${fixtureBaseUrl}/dark-button-edge`, store });
    const darkVp = first.viewports.find((v) => v.id === "desktop-dark");
    expect(darkVp?.status).toBe("single-theme");
    expect(first.findings).toHaveLength(0);

    // 同一 URL 二次扫描自动填充 comparedToPrevious
    const second = await runAudit({ url: `${fixtureBaseUrl}/dark-button-edge`, store });
    expect(second.comparedToPrevious?.previousRunId).toBe(first.runId);
    expect(second.comparedToPrevious?.regressionCount).toBe(0);
  });

  it("enforces token and same-origin protection on live board server", async () => {
    const store = new RunStore(join(tempDir, "runs-board"));
    const handle = await startBoardServer({ store });
    try {
      // 无 token 拒绝读 API
      const unauth = await fetch(`${handle.origin}/api/runs`);
      expect(unauth.status).toBe(401);

      // 带正确 token 允许读 /api/runs 与 /api/ports
      const authed = await fetch(`${handle.origin}/api/runs`, {
        headers: { "X-Sightline-Token": handle.token },
      });
      expect(authed.status).toBe(200);
      const portsRes = await fetch(`${handle.origin}/api/ports`, {
        headers: { "X-Sightline-Token": handle.token },
      });
      expect(portsRes.status).toBe(200);

      // 跨站 Origin 写请求必须被 403 拦截
      const csrf = await fetch(`${handle.origin}/api/runs`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-Sightline-Token": handle.token,
          Origin: "https://evil.example",
        },
        body: JSON.stringify({ url: `${fixtureBaseUrl}/?fixed=1` }),
      });
      expect(csrf.status).toBe(403);

      // 同源 + 正确 token 允许触发活画板扫描
      const okPost = await fetch(`${handle.origin}/api/runs`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-Sightline-Token": handle.token,
          Origin: handle.origin,
        },
        body: JSON.stringify({ url: `${fixtureBaseUrl}/?fixed=1` }),
      });
      expect(okPost.status).toBe(200);
      const created = (await okPost.json()) as { runId: string; summary: { total: number } };
      expect(created.runId).toBeTruthy();
      expect(created.summary.total).toBe(0);

      // 校验单文件离线 HTML 报告导出接口
      const exportRes = await fetch(`${handle.origin}/api/runs/${encodeURIComponent(created.runId)}/export`, {
        headers: { "X-Sightline-Token": handle.token },
      });
      expect(exportRes.status).toBe(200);
      const reportHtml = await exportRes.text();
      expect(reportHtml).toContain("SIGHTLINE · Visual QA Report");
      expect(reportHtml).toContain("data:image/png;base64,");
    } finally {
      await handle.close();
    }
  });

  it("serves all 4 MCP stdio tools including native ImageContent crop retrieval", async () => {
    const mcpOutDir = join(tempDir, "runs-mcp");
    const child = spawn("node", [resolve("packages/cli/dist/bin.js"), "mcp", "--out", mcpOutDir], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    const rl = createInterface({ input: child.stdout });
    const pending = new Map<number, (msg: Record<string, unknown>) => void>();
    rl.on("line", (line) => {
      const parsed = JSON.parse(line) as { id?: number };
      if (typeof parsed.id === "number") {
        const resolveFn = pending.get(parsed.id);
        if (resolveFn) {
          pending.delete(parsed.id);
          resolveFn(parsed);
        }
      }
    });

    let nextId = 1;
    const rpc = (method: string, params: Record<string, unknown> = {}) =>
      new Promise<Record<string, unknown>>((resolveRpc) => {
        const id = nextId++;
        pending.set(id, resolveRpc);
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });

    try {
      const init = await rpc("initialize", { protocolVersion: "2025-06-18" });
      expect((init.result as { serverInfo: { name: string } }).serverInfo.name).toBe("sightline");

      const tools = await rpc("tools/list");
      const names = ((tools.result as { tools: Array<{ name: string }> }).tools).map((t) => t.name);
      expect(names).toEqual(["audit_url", "get_finding_image", "compare_audits", "list_runs"]);

      // 调 audit_url 扫翻车页
      const auditRes = await rpc("tools/call", {
        name: "audit_url",
        arguments: { url: `${fixtureBaseUrl}/` },
      });
      const auditText = ((auditRes.result as { content: Array<{ text: string }> }).content)[0].text;
      const auditData = JSON.parse(auditText) as {
        runId: string;
        findings: Array<{ id: string; hasCropImage: boolean }>;
      };
      expect(auditData.findings.length).toBeGreaterThan(0);

      // 按需调 get_finding_image，验证返回原生 PNG ImageContent
      const targetFinding = auditData.findings.find((f) => f.hasCropImage);
      expect(targetFinding).toBeTruthy();
      const imgRes = await rpc("tools/call", {
        name: "get_finding_image",
        arguments: { runId: auditData.runId, findingId: targetFinding!.id },
      });
      const content = (imgRes.result as { content: Array<{ type: string; mimeType?: string; data?: string }> }).content;
      const imgPart = content.find((c) => c.type === "image");
      expect(imgPart?.mimeType).toBe("image/png");
      expect((imgPart?.data?.length ?? 0) > 500).toBe(true);
    } finally {
      child.stdin.end();
      await new Promise<void>((ok) => child.once("close", () => ok()));
    }
  });
});
