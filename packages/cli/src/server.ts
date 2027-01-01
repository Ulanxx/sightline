// 本地安全 HTTP 服务（托管纯静态画板 + 带随机 Session Token 与 Origin 校验的活画板扫描/批量 API）
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ActionStep, BatchRouteInput, ViewportPreset } from "@sightline/probe";
import { AuthStore } from "./auth";
import { compareRuns } from "./compare";
import { buildStandaloneHtmlReport } from "./export-html";
import { runAudit, runBatchAudit } from "./runner";
import { isValidId, RunStore } from "./store";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function resolveBoardPublicDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "../../board/public"),
    resolve(here, "../../../board/public"),
    resolve(process.cwd(), "packages/board/public"),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, "index.html"))) return dir;
  }
  throw new Error(`找不到画板静态目录 packages/board/public（已检查：${candidates.join(", ")}）`);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

function sendFile(res: ServerResponse, filePath: string): void {
  if (!existsSync(filePath)) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }
  const mime = MIME_TYPES[extname(filePath).toLowerCase()] || "application/octet-stream";
  res.writeHead(200, {
    "content-type": mime,
    "cache-control": mime.startsWith("image/") ? "public, max-age=3600" : "no-store",
  });
  res.end(readFileSync(filePath));
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 256 * 1024) throw new Error("请求体过大");
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  return text ? JSON.parse(text) : {};
}

const COMMON_DEV_PORTS = [3000, 3001, 3015, 4321, 5173, 5174, 8000, 8080, 1420];

interface LocalPortInfo {
  port: number;
  url: string;
  title?: string;
}

/** 并发快速探测本机常见开发端口，方便画板一键点选扫描（单端口超时 180ms） */
async function probeLocalDevPorts(excludePort: number): Promise<LocalPortInfo[]> {
  const checks = COMMON_DEV_PORTS.filter((p) => p !== excludePort).map(async (port): Promise<LocalPortInfo | null> => {
    const url = `http://127.0.0.1:${port}/`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(180) });
      const contentType = res.headers.get("content-type") || "";
      let title: string | undefined;
      if (contentType.includes("text/html")) {
        const text = (await res.text()).slice(0, 4096);
        const m = text.match(/<title[^>]*>([^<]{1,48})<\/title>/i);
        if (m) title = m[1].replace(/\s+/g, " ").trim();
      }
      return { port, url, title };
    } catch {
      return null;
    }
  });
  const settled = await Promise.all(checks);
  return settled.filter((item): item is LocalPortInfo => item !== null);
}

export interface BoardServerHandle {
  server: Server;
  port: number;
  origin: string;
  token: string;
  boardUrl(params?: { runId?: string; batchId?: string; compareBefore?: string; compareAfter?: string }): string;
  close(): Promise<void>;
}

/** 启动仅绑定 127.0.0.1 的本地画板服务，写操作严格校验 Host + Origin + 随机 Token */
export async function startBoardServer(options: {
  store: RunStore;
  authStore?: AuthStore;
  port?: number;
  boardDir?: string;
}): Promise<BoardServerHandle> {
  const boardDir = options.boardDir ?? resolveBoardPublicDir();
  const authStore = options.authStore ?? new AuthStore();
  const token = randomBytes(24).toString("hex");
  let boundPort = options.port ?? 0;

  const server = createServer(async (req, res) => {
    const urlObj = new URL(req.url || "/", `http://127.0.0.1:${boundPort || 80}`);
    const pathname = urlObj.pathname;
    const method = req.method || "GET";
    const expectedHost = `127.0.0.1:${boundPort}`;
    const expectedOrigin = `http://${expectedHost}`;

    // 防止 DNS Rebinding：强制检查 Host 头必须为本机回环地址
    if (req.headers.host !== expectedHost) {
      sendJson(res, 403, { error: "Forbidden host" });
      return;
    }

    // API 路由
    if (pathname.startsWith("/api/")) {
      const providedToken = req.headers["x-sightline-token"];
      if (providedToken !== token) {
        sendJson(res, 401, { error: "Missing or invalid session token" });
        return;
      }

      if (method === "GET" && pathname === "/api/ports") {
        const ports = await probeLocalDevPorts(boundPort);
        sendJson(res, 200, { ports });
        return;
      }

      if (method === "GET" && pathname === "/api/auth") {
        sendJson(res, 200, { profiles: authStore.listProfiles() });
        return;
      }

      if (method === "GET" && pathname === "/api/batches") {
        const limit = Number(urlObj.searchParams.get("limit") || "15");
        sendJson(res, 200, { batches: options.store.listBatches(limit) });
        return;
      }

      if (method === "GET" && pathname.startsWith("/api/batches/")) {
        const batchId = decodeURIComponent(pathname.slice("/api/batches/".length));
        const batch = options.store.loadBatch(batchId);
        if (!batch) {
          sendJson(res, 404, { error: "Batch not found" });
          return;
        }
        sendJson(res, 200, batch);
        return;
      }

      if (method === "POST" && pathname === "/api/batches") {
        if (req.headers.origin !== expectedOrigin) {
          sendJson(res, 403, { error: "Cross-origin write blocked" });
          return;
        }
        try {
          const body = (await readJsonBody(req)) as {
            baseUrl?: string;
            routes?: BatchRouteInput[];
            authProfile?: string;
            viewports?: ViewportPreset[];
            ignoreThirdPartyErrors?: boolean;
          };
          if (!body.baseUrl || typeof body.baseUrl !== "string") {
            sendJson(res, 400, { error: "Missing baseUrl" });
            return;
          }
          if (!Array.isArray(body.routes) || body.routes.length === 0) {
            sendJson(res, 400, { error: "Missing routes array" });
            return;
          }
          const { batch } = await runBatchAudit({
            baseUrl: body.baseUrl,
            routes: body.routes,
            viewports: body.viewports,
            store: options.store,
            auth: typeof body.authProfile === "string" ? body.authProfile : undefined,
            authStore,
            allowArbitraryAuthPath: false,
            ignoreThirdPartyErrors:
              typeof body.ignoreThirdPartyErrors === "boolean" ? body.ignoreThirdPartyErrors : undefined,
          });
          sendJson(res, 200, batch);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          sendJson(res, 400, { error: message });
        }
        return;
      }

      if (method === "GET" && pathname === "/api/runs") {
        const limit = Number(urlObj.searchParams.get("limit") || "40");
        const runs = options.store.listRuns({ limit });
        sendJson(res, 200, {
          runs: runs.map((r) => ({
            runId: r.runId,
            url: r.url,
            timestamp: r.timestamp,
            durationMs: r.durationMs,
            batchId: r.batchId,
            routePath: r.routePath,
            routeLabel: r.routeLabel,
            authProfile: r.authProfile,
            authRedirectDetected: r.authRedirectDetected,
            summary: r.summary,
          })),
        });
        return;
      }

      if (method === "GET" && pathname.startsWith("/api/runs/") && pathname.endsWith("/export")) {
        const rawId = pathname.slice("/api/runs/".length, -"/export".length);
        const runId = decodeURIComponent(rawId);
        const run = options.store.loadRun(runId);
        if (!run) {
          sendJson(res, 404, { error: "Run not found" });
          return;
        }
        const html = buildStandaloneHtmlReport(run, options.store);
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "content-disposition": `attachment; filename="sightline-${run.runId}.html"`,
          "cache-control": "no-store",
        });
        res.end(html);
        return;
      }

      if (method === "GET" && pathname.startsWith("/api/runs/")) {
        const runId = decodeURIComponent(pathname.slice("/api/runs/".length));
        const run = options.store.loadRun(runId);
        if (!run) {
          sendJson(res, 404, { error: "Run not found" });
          return;
        }
        sendJson(res, 200, run);
        return;
      }

      if (method === "GET" && pathname === "/api/compare") {
        const beforeId = urlObj.searchParams.get("before") || "";
        const afterId = urlObj.searchParams.get("after") || "";
        const before = options.store.loadRun(beforeId);
        const after = options.store.loadRun(afterId);
        if (!before || !after) {
          sendJson(res, 404, { error: "Before or after run not found" });
          return;
        }
        sendJson(res, 200, compareRuns(before, after));
        return;
      }

      if (method === "POST" && pathname === "/api/runs") {
        // 写接口双重防护：严格要求同源 Origin + 随机 Token，禁止传入任意本地文件路径
        if (req.headers.origin !== expectedOrigin) {
          sendJson(res, 403, { error: "Cross-origin write blocked" });
          return;
        }
        try {
          const body = (await readJsonBody(req)) as {
            url?: string;
            viewports?: ViewportPreset[];
            steps?: ActionStep[];
            authProfile?: string;
            ignoreThirdPartyErrors?: boolean;
          };
          if (!body.url || typeof body.url !== "string") {
            sendJson(res, 400, { error: "Missing url" });
            return;
          }
          const run = await runAudit({
            url: body.url,
            viewports: body.viewports,
            steps: body.steps,
            store: options.store,
            auth: typeof body.authProfile === "string" ? body.authProfile : undefined,
            authStore,
            allowArbitraryAuthPath: false,
            ignoreThirdPartyErrors:
              typeof body.ignoreThirdPartyErrors === "boolean" ? body.ignoreThirdPartyErrors : undefined,
          });
          sendJson(res, 200, run);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          sendJson(res, 400, { error: message });
        }
        return;
      }

      sendJson(res, 404, { error: "Unknown API route" });
      return;
    }

    // 静态截图产物路由：/runs/<runId>/<file> 或 /runs/<runId>/crops/<file>
    if (method === "GET" && pathname.startsWith("/runs/")) {
      const parts = pathname.slice("/runs/".length).split("/").map(decodeURIComponent);
      if (parts.length === 2 && isValidId(parts[0]) && /^[A-Za-z0-9_.-]+\.(png|json)$/.test(parts[1])) {
        sendFile(res, join(options.store.runDir(parts[0]), parts[1]));
        return;
      }
      if (
        parts.length === 3 &&
        isValidId(parts[0]) &&
        parts[1] === "crops" &&
        /^[A-Za-z0-9_.-]+\.png$/.test(parts[2])
      ) {
        sendFile(res, join(options.store.cropsDir(parts[0]), parts[2]));
        return;
      }
      res.writeHead(404);
      res.end("Not Found");
      return;
    }

    // 静态画板资源
    if (method === "GET") {
      const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const candidate = resolve(boardDir, rel);
      if (!candidate.startsWith(boardDir)) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      sendFile(res, candidate);
      return;
    }

    res.writeHead(405);
    res.end("Method Not Allowed");
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(boundPort, "127.0.0.1", () => {
      const addr = server.address();
      if (addr && typeof addr === "object") boundPort = addr.port;
      resolveListen();
    });
  });

  const origin = `http://127.0.0.1:${boundPort}`;
  return {
    server,
    port: boundPort,
    origin,
    token,
    boardUrl(params) {
      const qs = new URLSearchParams();
      if (params?.batchId) qs.set("batch", params.batchId);
      if (params?.runId) qs.set("run", params.runId);
      if (params?.compareBefore) qs.set("before", params.compareBefore);
      if (params?.compareAfter) qs.set("after", params.compareAfter);
      const query = qs.toString() ? `?${qs.toString()}` : "";
      return `${origin}/${query}#token=${token}`;
    },
    close() {
      return new Promise((resolveClose) => server.close(() => resolveClose()));
    },
  };
}
