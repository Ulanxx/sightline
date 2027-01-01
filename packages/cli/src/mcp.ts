// 零外部 SDK 依赖的 stdio JSON-RPC 2.0 MCP 服务器（5 个工具：audit_url / audit_routes / get_finding_image / compare_audits / list_runs）
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { ActionStep, BatchRouteInput, ViewportPreset } from "@sightline/probe";
import { AuthStore } from "./auth";
import { compareRuns } from "./compare";
import { runAudit, runBatchAudit } from "./runner";
import { startBoardServer, type BoardServerHandle } from "./server";
import { RunStore } from "./store";

const SERVER_VERSION = "0.2.0";

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function writeResponse(id: string | number | null, payload: { result?: unknown; error?: { code: number; message: string } }): void {
  const msg = { jsonrpc: "2.0", id, ...payload };
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function openExternalUrl(url: string): void {
  try {
    const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
    const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.unref();
  } catch {
    // 静默忽略无桌面环境打开失败
  }
}

const VIEWPORT_ITEM_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" },
    label: { type: "string" },
    width: { type: "integer", minimum: 280, maximum: 3840 },
    height: { type: "integer", minimum: 320, maximum: 2160 },
    scheme: { type: "string", enum: ["light", "dark"] },
    isMobile: { type: "boolean" },
    hasTouch: { type: "boolean" },
  },
  required: ["id", "label", "width", "height", "scheme"],
};

const STEP_ITEM_SCHEMA = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["click", "fill", "press", "waitFor"] },
    selector: { type: "string" },
    value: { type: "string" },
    key: { type: "string" },
    ms: { type: "integer" },
  },
  required: ["action"],
};

function toolDefinitions() {
  return [
    {
      name: "audit_url",
      description:
        "Audit a local or public URL across multiple viewports (desktop light/dark, narrow, mobile) for high-confidence visual and runtime defects. Automatically reuses any locally saved auth profile for the origin unless authProfile is 'none'. Returns compact structured JSON with selectors, measurements, and finding IDs (use get_finding_image to inspect a cropped red-box PNG on demand).",
      inputSchema: {
        type: "object",
        properties: {
          url: { type: "string", description: "Target http/https URL, e.g. http://localhost:3000" },
          authProfile: {
            type: "string",
            description:
              "Optional local auth profile name (default 'auto' matches saved origin session; 'none' forces anonymous; named profile only, no file paths)",
          },
          ignoreThirdPartyErrors: {
            type: "boolean",
            description: "Filter out third-party failed requests and CORS console noise (defaults to false on localhost, true on public sites)",
          },
          viewports: {
            type: "array",
            description: "Optional viewport overrides",
            items: VIEWPORT_ITEM_SCHEMA,
          },
          steps: {
            type: "array",
            description: "Optional read-only/setup actions (click, fill, press, waitFor) before auditing",
            items: STEP_ITEM_SCHEMA,
          },
          openBoard: { type: "boolean", description: "Open the local interactive visual board in browser" },
        },
        required: ["url"],
        additionalProperties: false,
      },
    },
    {
      name: "audit_routes",
      description:
        "Batch-audit multiple routes (up to 20) under a baseUrl using a single shared Chrome process. Automatically reuses saved local auth profiles per origin and opens/links the live visual board with a clickable Batch Route Strip.",
      inputSchema: {
        type: "object",
        properties: {
          baseUrl: { type: "string", description: "Base http/https URL, e.g. http://localhost:3000" },
          routes: {
            type: "array",
            minItems: 1,
            maxItems: 20,
            description: "Array of route paths (e.g. ['/', '/pricing', '/dashboard']) or { path, label?, steps? } objects",
            items: {
              oneOf: [
                { type: "string" },
                {
                  type: "object",
                  properties: {
                    path: { type: "string" },
                    label: { type: "string" },
                    steps: { type: "array", items: STEP_ITEM_SCHEMA },
                  },
                  required: ["path"],
                },
              ],
            },
          },
          authProfile: {
            type: "string",
            description: "Optional auth profile ('auto', 'none', or named profile inside local auth store)",
          },
          ignoreThirdPartyErrors: { type: "boolean" },
          viewports: { type: "array", items: VIEWPORT_ITEM_SCHEMA },
          openBoard: { type: "boolean", description: "Open the batch view in the local interactive board" },
        },
        required: ["baseUrl", "routes"],
        additionalProperties: false,
      },
    },
    {
      name: "get_finding_image",
      description:
        "Fetch the cropped red-box PNG screenshot for one specific finding as native MCP ImageContent (15-40KB). Works reliably inside sandboxed Codex/Cursor agents.",
      inputSchema: {
        type: "object",
        properties: {
          runId: { type: "string" },
          findingId: { type: "string" },
        },
        required: ["runId", "findingId"],
        additionalProperties: false,
      },
    },
    {
      name: "compare_audits",
      description:
        "Compare a beforeRunId and afterRunId to verify which visual defects were fixed, which remain, and whether any new regressions were introduced.",
      inputSchema: {
        type: "object",
        properties: {
          beforeRunId: { type: "string" },
          afterRunId: { type: "string" },
        },
        required: ["beforeRunId", "afterRunId"],
        additionalProperties: false,
      },
    },
    {
      name: "list_runs",
      description: "List recent local visual audit runs stored on this machine.",
      inputSchema: {
        type: "object",
        properties: {
          url: { type: "string", description: "Optional exact URL filter" },
          limit: { type: "integer", minimum: 1, maximum: 50 },
        },
        additionalProperties: false,
      },
    },
  ];
}

export async function runMcpServer(store: RunStore, authStore = new AuthStore()): Promise<void> {
  let boardHandle: BoardServerHandle | null = null;

  async function ensureBoard(): Promise<BoardServerHandle> {
    if (!boardHandle) {
      boardHandle = await startBoardServer({ store, authStore });
    }
    return boardHandle;
  }

  async function handleToolCall(name: string, args: Record<string, unknown>) {
    try {
      if (name === "audit_url") {
        const url = String(args.url || "").trim();
        if (!url) {
          return { isError: true, content: [{ type: "text", text: "Missing required parameter: url" }] };
        }
        const run = await runAudit({
          url,
          viewports: Array.isArray(args.viewports) ? (args.viewports as ViewportPreset[]) : undefined,
          steps: Array.isArray(args.steps) ? (args.steps as ActionStep[]) : undefined,
          auth: typeof args.authProfile === "string" ? args.authProfile : undefined,
          authStore,
          allowArbitraryAuthPath: false,
          ignoreThirdPartyErrors:
            typeof args.ignoreThirdPartyErrors === "boolean" ? args.ignoreThirdPartyErrors : undefined,
          store,
        });
        const board = await ensureBoard();
        const boardUrl = board.boardUrl({ runId: run.runId });
        if (args.openBoard === true) openExternalUrl(boardUrl);

        const compact = {
          runId: run.runId,
          url: run.url,
          timestamp: run.timestamp,
          durationMs: run.durationMs,
          boardUrl,
          ...(run.authProfile ? { authProfile: run.authProfile } : {}),
          ...(run.authRedirectDetected ? { authRedirectDetected: true, finalUrl: run.finalUrl } : {}),
          summary: run.summary,
          ...(run.comparedToPrevious ? { comparedToPrevious: run.comparedToPrevious } : {}),
          viewports: run.viewports.map((v) => ({
            id: v.id,
            width: v.width,
            height: v.height,
            scheme: v.scheme,
            status: v.status,
            darkActivation: v.darkActivation,
            findingCount: v.findingCount,
          })),
          findings: run.findings.map((f) => ({
            id: f.id,
            rule: f.rule,
            severity: f.severity,
            viewport: f.viewport,
            scheme: f.scheme,
            selector: f.selector,
            textSnippet: f.textSnippet,
            box: f.box,
            positionType: f.positionType,
            measured: f.measured,
            summary: f.summary,
            hint: f.hint,
            hasCropImage: Boolean(f.cropPath),
            cropPath: f.cropPath,
          })),
        };
        return { isError: false, content: [{ type: "text", text: JSON.stringify(compact, null, 2) }] };
      }

      if (name === "audit_routes") {
        const baseUrl = String(args.baseUrl || "").trim();
        const routes = Array.isArray(args.routes) ? (args.routes as BatchRouteInput[]) : [];
        if (!baseUrl || routes.length === 0) {
          return { isError: true, content: [{ type: "text", text: "Missing required parameters: baseUrl and non-empty routes" }] };
        }
        const { batch, runs } = await runBatchAudit({
          baseUrl,
          routes,
          viewports: Array.isArray(args.viewports) ? (args.viewports as ViewportPreset[]) : undefined,
          auth: typeof args.authProfile === "string" ? args.authProfile : undefined,
          authStore,
          allowArbitraryAuthPath: false,
          ignoreThirdPartyErrors:
            typeof args.ignoreThirdPartyErrors === "boolean" ? args.ignoreThirdPartyErrors : undefined,
          store,
        });
        const board = await ensureBoard();
        const firstRunId = batch.routes[0]?.runId;
        const boardUrl = board.boardUrl({ batchId: batch.batchId, runId: firstRunId });
        if (args.openBoard === true) openExternalUrl(boardUrl);

        // 控制整批返回体体积：单路由最多附带 6 条摘要，总计最多 24 条，细节可用 get_finding_image / compare_audits 下钻
        let remainingBudget = 24;
        const compactRoutes = batch.routes.map((r, idx) => {
          const full = runs[idx];
          const take = Math.min(6, remainingBudget);
          const sliced = (full?.findings ?? []).slice(0, take).map((f) => ({
            id: f.id,
            rule: f.rule,
            severity: f.severity,
            viewport: f.viewport,
            selector: f.selector,
            summary: f.summary,
            hasCropImage: Boolean(f.cropPath),
          }));
          remainingBudget = Math.max(0, remainingBudget - sliced.length);
          return {
            ...r,
            truncatedFindingsCount: Math.max(0, (full?.findings.length ?? 0) - sliced.length),
            findings: sliced,
          };
        });

        return {
          isError: false,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  batchId: batch.batchId,
                  baseUrl: batch.baseUrl,
                  durationMs: batch.durationMs,
                  boardUrl,
                  ...(batch.authProfile ? { authProfile: batch.authProfile } : {}),
                  summary: batch.summary,
                  routes: compactRoutes,
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      if (name === "get_finding_image") {
        const runId = String(args.runId || "");
        const findingId = String(args.findingId || "");
        const run = store.loadRun(runId);
        if (!run) {
          return { isError: true, content: [{ type: "text", text: `Run not found: ${runId}` }] };
        }
        const finding = run.findings.find((f) => f.id === findingId);
        if (!finding) {
          return { isError: true, content: [{ type: "text", text: `Finding not found: ${findingId}` }] };
        }
        const buf = store.readCropBuffer(runId, findingId);
        if (!buf) {
          return {
            isError: true,
            content: [{ type: "text", text: `No crop image available for ${findingId} (${finding.rule}).` }],
          };
        }
        return {
          isError: false,
          content: [
            {
              type: "text",
              text: `[${finding.id}] ${finding.viewport} · ${finding.rule} · ${finding.selector} — ${finding.summary}`,
            },
            {
              type: "image",
              data: buf.toString("base64"),
              mimeType: "image/png",
            },
          ],
        };
      }

      if (name === "compare_audits") {
        const beforeRunId = String(args.beforeRunId || "");
        const afterRunId = String(args.afterRunId || "");
        const before = store.loadRun(beforeRunId);
        const after = store.loadRun(afterRunId);
        if (!before || !after) {
          return { isError: true, content: [{ type: "text", text: "Invalid beforeRunId or afterRunId" }] };
        }
        const diff = compareRuns(before, after);
        const board = await ensureBoard();
        return {
          isError: false,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  ...diff,
                  compareBoardUrl: board.boardUrl({
                    runId: afterRunId,
                    compareBefore: beforeRunId,
                    compareAfter: afterRunId,
                  }),
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      if (name === "list_runs") {
        const limit = typeof args.limit === "number" ? args.limit : 15;
        const url = typeof args.url === "string" ? args.url : undefined;
        const runs = store.listRuns({ url, limit });
        return {
          isError: false,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                runs.map((r) => ({
                  runId: r.runId,
                  url: r.url,
                  timestamp: r.timestamp,
                  ...(r.batchId ? { batchId: r.batchId, routePath: r.routePath } : {}),
                  ...(r.authProfile ? { authProfile: r.authProfile } : {}),
                  ...(r.authRedirectDetected ? { authRedirectDetected: true } : {}),
                  summary: r.summary,
                })),
                null,
                2,
              ),
            },
          ],
        };
      }

      return { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
      };
    }
  }

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req: RpcRequest;
    try {
      req = JSON.parse(trimmed) as RpcRequest;
    } catch {
      writeResponse(null, { error: { code: -32700, message: "Parse error" } });
      return;
    }

    if (req.id === undefined) return;
    const id = req.id;
    const method = req.method || "";
    const params = req.params || {};

    if (method === "initialize") {
      const protocol = typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-06-18";
      writeResponse(id, {
        result: {
          protocolVersion: protocol,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "sightline", version: SERVER_VERSION },
        },
      });
    } else if (method === "ping") {
      writeResponse(id, { result: {} });
    } else if (method === "tools/list") {
      writeResponse(id, { result: { tools: toolDefinitions() } });
    } else if (method === "tools/call") {
      const toolName = String(params.name || "");
      const toolArgs = (params.arguments && typeof params.arguments === "object"
        ? params.arguments
        : {}) as Record<string, unknown>;
      const outcome = await handleToolCall(toolName, toolArgs);
      writeResponse(id, { result: outcome });
    } else {
      writeResponse(id, { error: { code: -32601, message: `Method not found: ${method}` } });
    }
  });

  await new Promise<void>((resolveExit) => {
    rl.on("close", async () => {
      if (boardHandle) await boardHandle.close();
      resolveExit();
    });
  });
}
