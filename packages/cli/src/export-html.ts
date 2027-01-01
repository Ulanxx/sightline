// 生成单文件离线 HTML 视觉验收报告（内嵌截图，双击即看，适合附进 GitHub PR / 邮件 / 归档）
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AuditRun } from "@sightline/probe";
import type { RunStore } from "./store";

function esc(s: unknown): string {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function pngDataUri(filePath: string): string {
  if (!existsSync(filePath)) return "";
  return `data:image/png;base64,${readFileSync(filePath).toString("base64")}`;
}

export function buildStandaloneHtmlReport(run: AuditRun, store: RunStore): string {
  const runDir = store.runDir(run.runId);

  const viewportCards = run.viewports
    .map((vp) => {
      const src = pngDataUri(join(runDir, vp.screenshotFile));
      const vpFindings = run.findings.filter((f) => f.viewport === vp.id && f.box && f.box.w > 0 && f.box.h > 0);
      const docW = Math.max(vp.docWidth || vp.width, 1);
      const docH = Math.max(vp.docHeight || vp.height, 1);
      const overlays = vpFindings
        .map((f, idx) => {
          const left = Math.max(0, Math.min(99, (f.box!.x / docW) * 100));
          const top = Math.max(0, Math.min(99, (f.box!.y / docH) * 100));
          const width = Math.max(1.2, Math.min(100 - left, (f.box!.w / docW) * 100));
          const height = Math.max(0.8, Math.min(100 - top, (f.box!.h / docH) * 100));
          const warn = f.severity === "warning" ? "warn" : "";
          const below = f.box!.y < 26 ? "below" : "";
          return `<div class="box ${warn}" title="${esc(f.summary)}" style="left:${left}%;top:${top}%;width:${width}%;height:${height}%"><span class="tag ${below}">#${idx + 1}</span></div>`;
        })
        .join("");

      const badge =
        vp.status === "auth-expired"
          ? `<span class="pill warn">Auth expired</span>`
          : vp.status === "single-theme"
            ? `<span class="pill muted">Single-theme · deduped</span>`
            : vp.findingCount === 0
              ? `<span class="pill clean">0 issues</span>`
              : `<span class="pill ${vp.criticalCount ? "crit" : "warn"}">${vp.findingCount} issue(s)</span>`;

      return `
        <article class="vp-card">
          <div class="vp-head">
            <div><strong>${esc(vp.label)}</strong> <span class="mono muted">${vp.width}×${vp.height}</span></div>
            ${badge}
          </div>
          <div class="vp-shot ${vp.width <= 480 ? "narrow" : ""}">
            ${src ? `<img src="${src}" alt="${esc(vp.label)}" />` : ""}
            ${overlays}
          </div>
        </article>`;
    })
    .join("");

  const authBanner = run.authRedirectDetected
    ? `<div class="auth-banner"><strong>Auth session expired</strong><span>Redirected to ${esc(run.finalUrl || "login page")}. Visual findings were skipped to avoid false reports.</span></div>`
    : "";
  const authPill = run.authProfile ? `<span class="pill muted mono">auth: ${esc(run.authProfile)}</span>` : "";

  const findingRows =
    run.authRedirectDetected
      ? authBanner
      : run.findings.length === 0
        ? `<div class="clean-banner"><strong>All viewports clean</strong><span>0 visual, contrast, clipping, or runtime defects detected.</span></div>`
        : run.findings
          .map((f) => {
            const metrics = Object.entries(f.measured || {})
              .slice(0, 4)
              .map(([k, v]) => `<span class="chip mono">${esc(k)}: ${esc(v)}</span>`)
              .join("");
            const cropSrc = f.cropPath ? pngDataUri(f.cropPath) : "";
            return `
              <article class="finding ${f.severity === "warning" ? "warn" : ""}">
                <div class="f-top">
                  <span class="f-rule">${esc(f.rule)}</span>
                  <span class="pill muted mono">${esc(f.viewport)}</span>
                </div>
                <div class="f-sum">${esc(f.summary)}</div>
                <div class="f-sel mono">${esc(f.selector)}</div>
                ${metrics ? `<div class="f-metrics">${metrics}</div>` : ""}
                ${cropSrc ? `<img class="f-crop" src="${cropSrc}" alt="${esc(f.summary)}" />` : ""}
                <div class="f-hint">${esc(f.hint)}</div>
              </article>`;
          })
          .join("");

  const deltaBadge = run.comparedToPrevious
    ? `<span class="pill clean">Fixed: ${run.comparedToPrevious.fixedCount}</span>
       <span class="pill ${run.comparedToPrevious.regressionCount ? "crit" : "muted"}">Regressions: ${run.comparedToPrevious.regressionCount}</span>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Sightline Report · ${esc(run.url)}</title>
<style>
  :root{--bg:#0c0e13;--s:#13161e;--line:rgba(255,255,255,.09);--ink:#eef1f6;--ink2:#9ca5b8;--red:#f04c45;--amber:#efb03b;--green:#30c482;--blue:#589dff}
  *{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:13.5px/1.55 -apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",sans-serif}
  .mono{font-family:"SF Mono",Menlo,Consolas,monospace;font-variant-numeric:tabular-nums}.muted{color:var(--ink2)}
  .wrap{max-width:1360px;margin:0 auto;padding:24px 20px 56px}
  header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding-bottom:18px;border-bottom:1px solid var(--line);margin-bottom:22px}
  h1{margin:0;font-size:18px;display:flex;align-items:center;gap:10px}
  .dot{width:12px;height:12px;border-radius:50%;border:2px solid var(--red);display:inline-block}
  .pills{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
  .pill{display:inline-flex;align-items:center;height:22px;padding:0 9px;border-radius:999px;font-size:11.5px;font-weight:650}
  .pill.crit{background:rgba(240,76,69,.15);color:var(--red);border:1px solid rgba(240,76,69,.45)}
  .pill.warn{background:rgba(239,176,59,.15);color:var(--amber);border:1px solid rgba(239,176,59,.45)}
  .pill.clean{background:rgba(48,196,130,.14);color:var(--green);border:1px solid rgba(48,196,130,.42)}
  .pill.muted{background:rgba(255,255,255,.06);color:var(--ink2);border:1px solid var(--line)}
  .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin-bottom:28px}
  @media(max-width:900px){.grid{grid-template-columns:1fr}}
  .vp-card{background:var(--s);border:1px solid var(--line);border-radius:12px;overflow:hidden}
  .vp-head{padding:10px 12px;display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid var(--line);font-size:12.5px}
  .vp-shot{position:relative;background:#08090c;margin:0 auto}.vp-shot.narrow{max-width:390px}
  .vp-shot img{display:block;width:100%;height:auto}
  .box{position:absolute;border:2px solid var(--red);background:rgba(240,76,69,.12);border-radius:2px}
  .box.warn{border-color:var(--amber);background:rgba(239,176,59,.12)}
  .tag{position:absolute;top:-19px;left:-2px;padding:1px 5px;border-radius:3px;background:var(--red);color:#fff;font:700 10px/1.3 "SF Mono",monospace}
  .tag.below{top:calc(100% + 2px)}.box.warn .tag{background:var(--amber);color:#161108}
  h2{font-size:15px;margin:0 0 12px}
  .findings{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:12px}
  .finding{background:var(--s);border:1px solid var(--line);border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:6px}
  .f-top{display:flex;justify-content:space-between;align-items:center}.f-rule{font-size:11px;font-weight:700;text-transform:uppercase;color:var(--red)}
  .finding.warn .f-rule{color:var(--amber)}.f-sum{font-weight:600}.f-sel{font-size:11.5px;color:var(--blue);background:rgba(88,157,255,.08);padding:3px 7px;border-radius:5px;word-break:break-all}
  .f-metrics{display:flex;flex-wrap:wrap;gap:5px}.chip{font-size:11px;padding:1px 6px;border-radius:4px;background:rgba(255,255,255,.05);border:1px solid var(--line);color:var(--ink2)}
  .f-crop{width:100%;max-height:160px;object-fit:contain;border-radius:6px;border:1px solid var(--line);background:#08090c}
  .f-hint{font-size:11.5px;color:var(--ink2)}
  .clean-banner{padding:24px;border-radius:10px;border:1px solid rgba(48,196,130,.4);background:rgba(48,196,130,.12);color:var(--green)}
  .clean-banner strong{display:block;font-size:15px;margin-bottom:4px}
  .auth-banner{padding:16px 20px;border-radius:10px;border:1px solid rgba(239,176,59,.45);background:rgba(239,176,59,.12);color:var(--amber);margin-bottom:18px}
  .auth-banner strong{display:block;font-size:14px;margin-bottom:3px}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1><span class="dot"></span> SIGHTLINE · Visual QA Report</h1>
      <div class="mono muted" style="font-size:12px;margin-top:4px">${esc(run.url)} · ${esc(run.runId)} · ${(run.durationMs / 1000).toFixed(2)}s</div>
    </div>
    <div class="pills">
      ${authPill}
      <span class="pill ${run.summary.critical ? "crit" : "clean"}">Critical: ${run.summary.critical}</span>
      <span class="pill ${run.summary.warning ? "warn" : "muted"}">Warning: ${run.summary.warning}</span>
      ${deltaBadge}
    </div>
  </header>
  ${authBanner}
  <section class="grid">${viewportCards}</section>
  <h2>Findings (${run.findings.length})</h2>
  <section class="findings">${findingRows}</section>
</div>
</body>
</html>`;
}
