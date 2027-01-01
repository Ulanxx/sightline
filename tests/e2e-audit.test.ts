// 端到端实测：真实本机 Chrome 扫描 + 严格 CSP/现代框架抗误报 + 本地登录态/同源 Header 隔离 + 多路由批量 + 活画板安全 + MCP 5 工具
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AuthStore,
  compareRuns,
  defaultProfileNameForUrl,
  loadBatchConfig,
  runAudit,
  runBatchAudit,
  RunStore,
  startBoardServer,
} from "../packages/cli/src/index";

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

// 模拟外部 10 站压测暴露出的全部真实框架边界：严格 CSP、Tailwind v4 oklch/lab、overflow-x:clip 装饰光晕、多行 inline 链接、纯图画框、离屏 skip link、sr-only、3lh 摘要截断、装饰分隔符
const tinySvgImg =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='240'%3E%3Crect width='400' height='240' fill='%231e293b'/%3E%3C/svg%3E";
const modernRealWorldEdgeHtml = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0"><style>
  *{box-sizing:border-box}
  html,body{margin:0;padding:0;overflow-x:clip;position:relative;background:#ffffff;color:#111827;font:14px/20px sans-serif}
  .skip-links{position:absolute;top:-320px;left:0}
  .skip-links a{position:absolute;top:0;left:0;width:300px;height:40px}
  .sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
  .glow{position:absolute;right:-400px;top:40px;width:900px;height:200px;background:rgba(99,102,241,0.2);pointer-events:none;z-index:-1}
  main{max-width:340px;margin:24px auto;padding:0 12px}
  .oklch-btn{background:oklch(0.656 0.241 354.308);color:#fff;padding:10px 16px;border:0;border-radius:8px}
  .oklch-btn:focus-visible,a:focus-visible{outline:2px solid #2563eb}
  .img-card{display:block;width:240px;height:120px;overflow:hidden;border-radius:8px;margin:12px 0}
  .img-card img{display:block;width:100%;height:200px}
  .summary{max-height:60px;line-height:20px;overflow:hidden}
  .sep{color:#fda5d5}
  .inline-wrap{width:240px;line-height:22px}
  .inline-wrap a{display:inline;color:#1d4ed8}
</style></head><body>
  <div class="skip-links"><a href="#main">Skip to content</a><a href="#search">Skip to search</a></div>
  <div class="glow" aria-hidden="true"></div>
  <main id="main">
    <span class="sr-only"><span>Screen reader label</span></span>
    <button class="oklch-btn">Check availability</button>
    <p>Docs <span class="sep">·</span> Guide</p>
    <a class="img-card" href="#story" aria-label="Read customer story"><img src="${tinySvgImg}" alt="" /></a>
    <p class="summary">Line one of an intentional three line clamped summary paragraph that continues across multiple lines cleanly without breaking layout at all in modern documentation sites.</p>
    <p class="inline-wrap">
      <a href="#1">A very long wrapped inline title link spanning two lines on narrow mobile screens</a>
      <a href="#2">(example.com)</a>
    </p>
  </main>
</body></html>`;

describe("Sightline E2E (Real Chrome + Auth + Batch + CSP + Board Security + MCP)", () => {
  let fixtureServer: Server;
  let thirdPartyServer: Server;
  let fixtureBaseUrl = "";
  let thirdPartyBaseUrl = "";
  let tempDir = "";
  let sameOriginAuthHeaderSeen: string | undefined;
  let thirdPartyAuthHeaderSeen: string | undefined;

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "sightline-e2e-"));

    thirdPartyServer = createServer((req, res) => {
      thirdPartyAuthHeaderSeen = req.headers.authorization;
      if (req.url === "/pixel.json") {
        res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      // 无 CORS 头 + 404，用于测试第三方报错降噪
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("missing third party");
    });
    await new Promise<void>((ok) => thirdPartyServer.listen(0, "127.0.0.1", () => ok()));
    const tpAddr = thirdPartyServer.address();
    thirdPartyBaseUrl = `http://127.0.0.1:${typeof tpAddr === "object" && tpAddr ? tpAddr.port : 0}`;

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
      if (url.pathname === "/strict-csp-modern") {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          // 严格 CSP：禁止一切内联脚本，验证 addInitScript 探针穿透能力
          "content-security-policy": "default-src 'self' data:; style-src 'unsafe-inline'; script-src 'self'",
        });
        res.end(modernRealWorldEdgeHtml);
        return;
      }
      if (url.pathname === "/login") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(
          `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body style="margin:0;padding:32px;background:#fff;color:#111;font:16px sans-serif"><h1>Sign In</h1><button style="outline:none;color:#eee;background:#fff">Broken Login Btn</button></body></html>`,
        );
        return;
      }
      if (url.pathname === "/protected") {
        const cookie = req.headers.cookie || "";
        if (!cookie.includes("sl_session=valid-ok")) {
          res.writeHead(302, { location: "/login?next=%2Fprotected" });
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(
          `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body style="margin:0;padding:32px;background:#fff;color:#111;font:16px sans-serif"><h1>Protected Dashboard</h1><p>Welcome authenticated user.</p></body></html>`,
        );
        return;
      }
      if (url.pathname === "/api/me") {
        sameOriginAuthHeaderSeen = req.headers.authorization;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ authed: Boolean(req.headers.authorization) }));
        return;
      }
      if (url.pathname === "/header-scope") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body style="margin:0;padding:32px;background:#fff;color:#111;font:16px sans-serif">
          <h1>Header Isolation Test</h1>
          <script>
            fetch("/api/me").catch(() => {});
            fetch("${thirdPartyBaseUrl}/pixel.json").catch(() => {});
            fetch("${thirdPartyBaseUrl}/missing-3p.js").catch(() => {});
          </script>
        </body></html>`);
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
    await new Promise<void>((ok) => thirdPartyServer.close(() => ok()));
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  });

  it("catches all 5 real defect classes on buggy page and drops to 0 on ?fixed=1", async () => {
    const store = new RunStore(join(tempDir, "runs-audit"));

    const before = await runAudit({ url: `${fixtureBaseUrl}/`, store, auth: "none" });
    expect(before.viewports).toHaveLength(4);

    const darkVp = before.viewports.find((v) => v.id === "desktop-dark");
    expect(darkVp?.darkActivation).toBe("data-theme-dark");
    expect(
      before.findings.some(
        (f) => f.viewport === "desktop-dark" && f.rule === "severe-contrast-break" && f.selector === "#btn-secondary-cta",
      ),
    ).toBe(true);
    expect(before.findings.some((f) => f.viewport === "mobile-light" && f.rule === "horizontal-overflow")).toBe(true);
    expect(
      before.findings.some(
        (f) => f.viewport === "narrow-light" && f.rule === "clipped-or-out-of-bounds" && f.selector === "#btn-hero-trial",
      ),
    ).toBe(true);
    expect(
      before.findings.some(
        (f) => f.viewport === "desktop-light" && f.rule === "obscured-or-overlapping" && f.selector === "#btn-signin",
      ),
    ).toBe(true);
    expect(before.findings.some((f) => f.viewport === "desktop-light" && f.rule === "broken-image")).toBe(true);
    expect(
      before.findings.some(
        (f) => f.viewport === "desktop-light" && f.rule === "missing-focus-indicator" && f.selector === "#nav-docs",
      ),
    ).toBe(true);

    const withCrop = before.findings.find((f) => f.cropPath);
    expect(withCrop?.cropPath && existsSync(withCrop.cropPath)).toBe(true);

    const after = await runAudit({ url: `${fixtureBaseUrl}/?fixed=1`, store, auth: "none" });
    expect(after.findings).toHaveLength(0);

    const diff = compareRuns(before, after);
    expect(diff.summary.fixedCount).toBe(before.findings.length);
    expect(diff.summary.remainingCount).toBe(0);
    expect(diff.summary.regressionCount).toBe(0);
  });

  it("marks light-only sites as single-theme and avoids duplicate findings", async () => {
    const store = new RunStore(join(tempDir, "runs-single"));
    const run = await runAudit({ url: `${fixtureBaseUrl}/single-theme`, store, auth: "none" });
    const darkVp = run.viewports.find((v) => v.id === "desktop-dark");
    expect(darkVp?.status).toBe("single-theme");
    expect(darkVp?.darkActivation).toBe("single-theme");
    expect(run.findings).toHaveLength(0);
  });

  it("produces 0 false positives on h-screen scroll panes and intentional text-overflow ellipsis", async () => {
    const store = new RunStore(join(tempDir, "runs-scroll"));
    const run = await runAudit({ url: `${fixtureBaseUrl}/scroll-pane`, store, auth: "none" });
    expect(run.findings).toHaveLength(0);
  });

  it("ignores component .dark buttons, gradients, hidden modal imgs, strict CSP, oklch/lab, inline wraps, and 3lh clamps", async () => {
    const store = new RunStore(join(tempDir, "runs-edge"));
    const first = await runAudit({ url: `${fixtureBaseUrl}/dark-button-edge`, store, auth: "none" });
    const darkVp = first.viewports.find((v) => v.id === "desktop-dark");
    expect(darkVp?.status).toBe("single-theme");
    expect(first.findings).toHaveLength(0);

    const second = await runAudit({ url: `${fixtureBaseUrl}/dark-button-edge`, store, auth: "none" });
    expect(second.comparedToPrevious?.previousRunId).toBe(first.runId);
    expect(second.comparedToPrevious?.regressionCount).toBe(0);

    // 严格 CSP + 现代框架（oklch/lab/overflow-x:clip/wrapped inline <a>/img-card/off-screen skip links/3lh clamp）零误报
    const modern = await runAudit({ url: `${fixtureBaseUrl}/strict-csp-modern`, store, auth: "none" });
    expect(modern.viewports.every((v) => v.status !== "error")).toBe(true);
    expect(modern.findings).toHaveLength(0);
  });

  it("reuses auto-matched auth storageState, detects expired login redirects without polluting history, and isolates same-origin headers", async () => {
    const store = new RunStore(join(tempDir, "runs-auth"));
    const authStore = new AuthStore(join(tempDir, "auth-profiles"));
    const profileName = defaultProfileNameForUrl(fixtureBaseUrl);

    // 1. 存入有效 Cookie -> 自动匹配访问 /protected 成功且 0 缺陷，且 manifest 不泄露 Cookie 明文
    authStore.saveStorageState(profileName, {
      cookies: [{ name: "sl_session", value: "valid-ok", domain: "127.0.0.1", path: "/" }],
      origins: [],
    });
    const okRun = await runAudit({ url: `${fixtureBaseUrl}/protected`, store, authStore });
    expect(okRun.authProfile).toBe(profileName);
    expect(okRun.authRedirectDetected).toBeUndefined();
    expect(okRun.findings).toHaveLength(0);
    const manifestText = readFileSync(join(store.runDir(okRun.runId), "manifest.json"), "utf8");
    expect(manifestText).not.toContain("valid-ok");

    // 2. 换入过期 Cookie -> 跳转到 /login，标记 authRedirectDetected=true、跳过登录页自身缺陷、且不参与 comparedToPrevious
    authStore.saveStorageState(profileName, {
      cookies: [{ name: "sl_session", value: "expired-val", domain: "127.0.0.1", path: "/" }],
      origins: [],
    });
    const expiredRun = await runAudit({ url: `${fixtureBaseUrl}/protected`, store, authStore });
    expect(expiredRun.authRedirectDetected).toBe(true);
    expect(expiredRun.finalUrl).toContain("/login");
    expect(expiredRun.findings).toHaveLength(0);
    expect(expiredRun.comparedToPrevious).toBeUndefined();
    expect(expiredRun.viewports.every((v) => v.status === "auth-expired")).toBe(true);

    // 3. 重新恢复有效 Cookie -> 再次扫描时，comparedToPrevious 应跳过刚才的 expiredRun，指向第一次有效的 okRun
    authStore.saveStorageState(profileName, {
      cookies: [{ name: "sl_session", value: "valid-ok", domain: "127.0.0.1", path: "/" }],
      origins: [],
    });
    const recoveredRun = await runAudit({ url: `${fixtureBaseUrl}/protected`, store, authStore });
    expect(recoveredRun.authRedirectDetected).toBeUndefined();
    expect(recoveredRun.comparedToPrevious?.previousRunId).toBe(okRun.runId);

    // 4. --header 同源隔离验证 + ignoreThirdPartyErrors 过滤第三方 404/CORS
    sameOriginAuthHeaderSeen = undefined;
    thirdPartyAuthHeaderSeen = undefined;
    const headerRun = await runAudit({
      url: `${fixtureBaseUrl}/header-scope`,
      store,
      auth: "none",
      headers: { Authorization: "Bearer secret-same-origin-only" },
      ignoreThirdPartyErrors: true,
    });
    expect(sameOriginAuthHeaderSeen).toBe("Bearer secret-same-origin-only");
    expect(thirdPartyAuthHeaderSeen).toBeUndefined();
    expect(headerRun.findings).toHaveLength(0);

    // 5. CLI 路径白名单 vs 配置安全拦截
    const extStateFile = join(tempDir, "ext-playwright-auth.json");
    writeFileSync(
      extStateFile,
      JSON.stringify({ cookies: [{ name: "sl_session", value: "valid-ok", domain: "127.0.0.1", path: "/" }], origins: [] }),
    );
    const cliExtRun = await runAudit({
      url: `${fixtureBaseUrl}/protected`,
      store,
      auth: extStateFile,
      authStore,
      allowArbitraryAuthPath: true,
    });
    expect(cliExtRun.authProfile).toBe("ext-playwright-auth");
    expect(cliExtRun.findings).toHaveLength(0);

    const badCfgPath = join(tempDir, "bad.config.json");
    writeFileSync(badCfgPath, JSON.stringify({ baseUrl: fixtureBaseUrl, routes: ["/"], auth: extStateFile }));
    expect(() => loadBatchConfig(badCfgPath)).toThrow(/安全限制/);
  });

  it("runs shared-browser multi-route batch audit and serves batch & auth security boundaries on board server", async () => {
    const store = new RunStore(join(tempDir, "runs-board"));
    const authStore = new AuthStore(join(tempDir, "auth-board"));

    const { batch, runs } = await runBatchAudit({
      baseUrl: fixtureBaseUrl,
      routes: ["/", { path: "/?fixed=1", label: "Fixed Landing" }],
      store,
      auth: "none",
      authStore,
    });
    expect(runs).toHaveLength(2);
    expect(batch.routes).toHaveLength(2);
    expect(batch.summary.totalRoutes).toBe(2);
    expect(batch.summary.cleanRoutes).toBe(1);
    expect(batch.summary.totalFindings).toBeGreaterThan(0);

    const handle = await startBoardServer({ store, authStore });
    try {
      const unauth = await fetch(`${handle.origin}/api/runs`);
      expect(unauth.status).toBe(401);

      const authed = await fetch(`${handle.origin}/api/runs`, { headers: { "X-Sightline-Token": handle.token } });
      expect(authed.status).toBe(200);

      const batchRes = await fetch(`${handle.origin}/api/batches/${encodeURIComponent(batch.batchId)}`, {
        headers: { "X-Sightline-Token": handle.token },
      });
      expect(batchRes.status).toBe(200);
      const batchJson = (await batchRes.json()) as { batchId: string; routes: unknown[] };
      expect(batchJson.batchId).toBe(batch.batchId);
      expect(batchJson.routes).toHaveLength(2);

      const authListRes = await fetch(`${handle.origin}/api/auth`, { headers: { "X-Sightline-Token": handle.token } });
      expect(authListRes.status).toBe(200);

      const portsRes = await fetch(`${handle.origin}/api/ports`, { headers: { "X-Sightline-Token": handle.token } });
      expect(portsRes.status).toBe(200);

      // 跨站 Origin 写请求必须被 403 拦截
      const csrf = await fetch(`${handle.origin}/api/runs`, {
        method: "POST",
        headers: { "content-type": "application/json", "X-Sightline-Token": handle.token, Origin: "https://evil.example" },
        body: JSON.stringify({ url: `${fixtureBaseUrl}/?fixed=1` }),
      });
      expect(csrf.status).toBe(403);

      // 活画板 API 必须拒绝任意本地路径作为 authProfile
      const pathTraversal = await fetch(`${handle.origin}/api/runs`, {
        method: "POST",
        headers: { "content-type": "application/json", "X-Sightline-Token": handle.token, Origin: handle.origin },
        body: JSON.stringify({ url: `${fixtureBaseUrl}/?fixed=1`, authProfile: "/etc/passwd" }),
      });
      expect(pathTraversal.status).toBe(400);

      // 同源 + 正确 token 允许触发单页扫描与离线 HTML 导出
      const okPost = await fetch(`${handle.origin}/api/runs`, {
        method: "POST",
        headers: { "content-type": "application/json", "X-Sightline-Token": handle.token, Origin: handle.origin },
        body: JSON.stringify({ url: `${fixtureBaseUrl}/?fixed=1`, authProfile: "none" }),
      });
      expect(okPost.status).toBe(200);
      const created = (await okPost.json()) as { runId: string; summary: { total: number } };
      expect(created.summary.total).toBe(0);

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

  it("serves all 5 MCP stdio tools including audit_routes and native ImageContent crop retrieval", async () => {
    const mcpOutDir = join(tempDir, "runs-mcp");
    const mcpAuthDir = join(tempDir, "auth-mcp");
    const child = spawn(
      "node",
      [resolve("packages/cli/dist/bin.js"), "mcp", "--out", mcpOutDir, "--auth-dir", mcpAuthDir],
      { stdio: ["pipe", "pipe", "pipe"] },
    );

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
      const names = (tools.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
      expect(names).toEqual(["audit_url", "audit_routes", "get_finding_image", "compare_audits", "list_runs"]);

      // 调 audit_routes 批量扫两条路由
      const batchRes = await rpc("tools/call", {
        name: "audit_routes",
        arguments: { baseUrl: fixtureBaseUrl, routes: ["/", "/?fixed=1"], authProfile: "none" },
      });
      const batchText = (batchRes.result as { content: Array<{ text: string }> }).content[0].text;
      const batchData = JSON.parse(batchText) as {
        batchId: string;
        boardUrl: string;
        summary: { totalRoutes: number; cleanRoutes: number };
        routes: Array<{ runId: string; findings: Array<{ id: string; hasCropImage: boolean }> }>;
      };
      expect(batchData.batchId).toMatch(/^batch-/);
      expect(batchData.boardUrl).toContain(`batch=${batchData.batchId}`);
      expect(batchData.summary.totalRoutes).toBe(2);
      expect(batchData.summary.cleanRoutes).toBe(1);

      // 按需调 get_finding_image，验证返回原生 PNG ImageContent
      const buggyRoute = batchData.routes[0];
      const targetFinding = buggyRoute.findings.find((f) => f.hasCropImage);
      expect(targetFinding).toBeTruthy();
      const imgRes = await rpc("tools/call", {
        name: "get_finding_image",
        arguments: { runId: buggyRoute.runId, findingId: targetFinding!.id },
      });
      const content = (imgRes.result as { content: Array<{ type: string; mimeType?: string; data?: string }> }).content;
      const imgPart = content.find((c) => c.type === "image");
      expect(imgPart?.mimeType).toBe("image/png");
      expect((imgPart?.data?.length ?? 0) > 500).toBe(true);

      // MCP 必须拒绝任意文件路径 authProfile
      const blockedRes = await rpc("tools/call", {
        name: "audit_url",
        arguments: { url: `${fixtureBaseUrl}/?fixed=1`, authProfile: "../secret.json" },
      });
      expect((blockedRes.result as { isError: boolean }).isError).toBe(true);
    } finally {
      child.stdin.end();
      await new Promise<void>((ok) => child.once("close", () => ok()));
    }
  });
});
