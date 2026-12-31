// 零外部 SDK 依赖的 stdio JSON-RPC 2.0 MCP 服务器（4 个核心工具：audit_url / get_finding_image / compare_audits / list_runs）
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { ActionStep, ViewportPreset } from "@sightline/probe";
import { compareRuns } from "./compare";
import { runAudit } from "./runner";
import { startBoardServer, type BoardServerHandle } from "./server";
import { RunStore } from "./store";

const SERVER_VERSION = "0.1.0";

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

function toolDefinitions() {
  return [
    {
      name: "audit_url",
      description:
        "Audit a local or public URL across multiple viewports (desktop light/dark, narrow, mobile) for high-confidence visual and runtime defects. Returns compact structured JSON with selectors, measurements, and finding IDs (use get_finding_image to inspect a cropped red-box PNG on demand).",
      inputSchema: {
        type: "object",
        properties: {
          url: { type: "string", description: "Target http/https URL, e.g. http://localhost:3000" },
          viewports: {
            type: "array",
            description: "Optional viewport overrides",
            items: {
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
            },
          },
          steps: {
            type: "array",
            description: "Optional read-only/setup actions (click, fill, press, waitFor) before auditing",
            items: {
              type: "object",
              properties: {
                action: { type: "string", enum: ["click", "fill", "press", "waitFor"] },
                selector: { type: "string" },
                value: { type: "string" },
                key: { type: "string" },
                ms: { type: "integer" },
              },
              required: ["action"],
            },
          },
          openBoard: { type: "boolean", description: "Open the local interactive visual board in browser" },
        },
        required: ["url"],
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

export async function runMcpServer(store: RunStore): Promise<void> {
  let boardHandle: BoardServerHandle | null = null;

  async function ensureBoard(): Promise<BoardServerHandle> {
    if (!boardHandle) {
      boardHandle = await startBoardServer({ store });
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
          store,
        });
        const board = await ensureBoard();
        const boardUrl = board.boardUrl({ runId: run.runId });
        if (args.openBoard === true) openExternalUrl(boardUrl);

        // 返回紧凑 JSON，不包含任何大图 Base64
        const compact = {
          runId: run.runId,
          url: run.url,
          timestamp: run.timestamp,
          durationMs: run.durationMs,
          boardUrl,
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

    // 通知类消息无 id，不需要回包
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
