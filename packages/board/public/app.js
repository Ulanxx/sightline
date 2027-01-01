// Sightline 活画板前端逻辑（无框架零依赖 ESM，v0.2 可直塞 Tauri 2 WebView）
import { createHttpTransport } from "/transport.js";

const transport = createHttpTransport();

const I18N = {
  en: {
    rescan: "Rescan",
    scanning: "Scanning…",
    scanTitle: "Auditing 4 viewports with local Chrome…",
    modeGrid: "4-Up Grid",
    modeFocus: "Inspect",
    modeCompare: "Before / After",
    exportHtml: "Export HTML",
    exportPng: "Export X Card PNG",
    exportHtmlDone: "Standalone offline HTML report downloaded.",
    exportPngDone: "1600×900 Before/After showcase PNG downloaded.",
    findings: "Findings",
    compareFindings: "Regression Diff",
    copyAll: "Copy Fix Prompt",
    copyOne: "Copy",
    inspectOne: "Inspect ↗",
    all: "All",
    critical: "Critical",
    warning: "Warning",
    allVps: "All",
    issues: (n) => `${n} issue${n === 1 ? "" : "s"}`,
    clean: "0 issues",
    singleTheme: "Single-theme · deduped",
    authExpired: "Auth expired",
    authExpiredTitle: "Auth session expired — findings skipped",
    authExpiredDesc: (u) => `Redirected to ${u}. Re-authenticate to audit this protected route:`,
    authAuto: "Auth: Auto",
    authNone: "Anonymous",
    batchSummary: (c, t) => `Batch ${c}/${t} clean`,
    rescanBatch: "Rescan Batch",
    rescanBatchDone: (c, t, s) => `Batch done in ${s}s · ${c}/${t} routes clean.`,
    emptyTitle: "Ready to inspect",
    emptyDesc: "Enter any localhost or web URL above to run a zero-noise multi-viewport audit.",
    cleanTitle: "All viewports clean",
    cleanDesc: "0 visual, contrast, clipping, or runtime defects detected.",
    copied: "Fix prompt copied for Codex / Claude Code.",
    rescanDone: (n, s) => `Audit done in ${s}s · ${n} finding(s).`,
    compareNeedTwo: "Run at least two audits to compare Before / After.",
    beforeLabel: "BEFORE",
    afterLabel: "AFTER",
    fixed: (n) => `Fixed: ${n}`,
    remaining: (n) => `Remaining: ${n}`,
    regressions: (n) => `Regressions: ${n}`,
    fixedGroup: "Fixed",
    remainingGroup: "Still Remaining",
    regressionGroup: "New Regressions",
    viewportLabel: "Viewport",
    showBoxes: "Show boxes",
    zoomFit: "Fit",
    zoomActual: "100%",
    backGrid: "← 4-Up Grid",
    localServers: "Local servers:",
    footNav: "↑/↓ step",
    footView: "1·2·3 view",
    footEsc: "Esc grid",
    lbInspect: "Open in Inspect ↗",
  },
  zh: {
    rescan: "重新扫描",
    scanning: "扫描中…",
    scanTitle: "正在调用本机 Chrome 并发体检 4 个视口…",
    modeGrid: "四视口画格",
    modeFocus: "单视口放大",
    modeCompare: "修前 / 修后对比",
    exportHtml: "导出离线报告",
    exportPng: "导出 X 对比图",
    exportHtmlDone: "单文件离线 HTML 报告已下载，可直接发进 PR 或双击打开。",
    exportPngDone: "1600×900 高清 Before/After 对比卡片 PNG 已下载。",
    findings: "缺陷清单",
    compareFindings: "修前 / 修后差异",
    copyAll: "复制修复指令",
    copyOne: "复制",
    inspectOne: "定位 ↗",
    all: "全部",
    critical: "高危",
    warning: "警告",
    allVps: "全部",
    issues: (n) => `${n} 处问题`,
    clean: "0 问题",
    singleTheme: "单主题 · 已去重",
    authExpired: "登录已过期",
    authExpiredTitle: "登录态已失效，已跳过缺陷采集",
    authExpiredDesc: (u) => `页面已跳转至 ${u}，请重新登录后再扫受保护路由：`,
    authAuto: "登录态：自动",
    authNone: "匿名访问",
    batchSummary: (c, t) => `批量 ${c}/${t} 路由通过`,
    rescanBatch: "重扫整批",
    rescanBatchDone: (c, t, s) => `整批扫描完成（${s}s）· ${c}/${t} 条路由通过。`,
    emptyTitle: "准备就绪",
    emptyDesc: "在上方输入任意 localhost 或线上网址，几秒完成多视口零误报视觉验收。",
    cleanTitle: "全部视口验证通过",
    cleanDesc: "未检测到溢出、裁切、遮挡、严重对比度崩坏或运行时报错。",
    copied: "已复制精准修复指令，可直接粘贴给 Codex / Claude Code。",
    rescanDone: (n, s) => `扫描完成（${s}s）· 发现 ${n} 处缺陷。`,
    compareNeedTwo: "至少需要两次扫描记录才能开启修前 / 修后对比滑块。",
    beforeLabel: "修复前",
    afterLabel: "修复后",
    fixed: (n) => `已修复：${n}`,
    remaining: (n) => `仍残留：${n}`,
    regressions: (n) => `新回归：${n}`,
    fixedGroup: "已修复",
    remainingGroup: "仍残留",
    regressionGroup: "新引入回归",
    viewportLabel: "视口",
    showBoxes: "显示红框",
    zoomFit: "自适应",
    zoomActual: "100% 原寸",
    backGrid: "← 返回四视口",
    localServers: "本机开发服：",
    footNav: "↑/↓ 切换",
    footView: "1·2·3 视图",
    footEsc: "Esc 四宫格",
    lbInspect: "切到单视口定位 ↗",
  },
};

const SHORT_VP_LABELS = {
  "desktop-light": { en: "Desktop L", zh: "桌面·亮" },
  "desktop-dark": { en: "Desktop D", zh: "桌面·暗" },
  "narrow-light": { en: "Narrow", zh: "窄屏" },
  "mobile-light": { en: "Mobile", zh: "手机" },
};

const state = {
  lang: "en",
  mode: "grid", // "grid" | "focus" | "compare"
  runs: [],
  localPorts: [],
  authProfiles: [],
  selectedAuthProfile: "auto",
  activeBatch: null,
  activeRun: null,
  focusViewportId: null,
  focusZoom: "fit", // "fit" | "actual"
  showFocusBoxes: true,
  selectedFindingId: null,
  lightboxFinding: null,
  filterSeverity: "all",
  filterViewport: "all",
  compareBeforeId: null,
  compareAfterId: null,
  compareBeforeRun: null,
  compareAfterRun: null,
  compareDiff: null,
  compareViewportId: null,
  showCompareBoxes: true,
  sliderPct: 50,
  scanning: false,
};

const $ = (id) => document.getElementById(id);
const t = (key) => I18N[state.lang][key];

function showToast(text) {
  const el = $("toast");
  el.textContent = text;
  el.classList.add("show");
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.remove("show"), 2800);
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function shortVpName(vp) {
  return SHORT_VP_LABELS[vp.id]?.[state.lang] || vp.label;
}

function formatRunLabel(r) {
  const d = new Date(r.timestamp);
  const hhmmss = Number.isNaN(d.getTime())
    ? r.runId.slice(-9)
    : d.toTimeString().slice(0, 8);
  const count = r.summary?.total ?? 0;
  return `${hhmmss} · ${count === 0 ? (state.lang === "zh" ? "0 问题" : "clean") : `${count} ${state.lang === "zh" ? "处" : "issues"}`}`;
}

function formatFixPrompt(run, findings) {
  const lines = [
    `Fix the following visual QA defects found by Sightline on ${run.url} (run ${run.runId}):`,
    "",
  ];
  findings.forEach((f, idx) => {
    const measured = Object.entries(f.measured || {})
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    lines.push(
      `${idx + 1}. [${f.severity.toUpperCase()}][${f.viewport}] ${f.rule}`,
      `   - Selector: ${f.selector}`,
      `   - Problem: ${f.summary}${measured ? ` (${measured})` : ""}`,
      f.textSnippet ? `   - Element text: "${f.textSnippet}"` : null,
      `   - Hint: ${f.hint}`,
      "",
    );
  });
  lines.push("After fixing, re-run Sightline audit_url to verify 0 defects and 0 regressions.");
  return lines.filter((line) => line !== null).join("\n");
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

/** 一键在 Canvas 上渲染 1600×900 高清 X 传播级 Before/After 对比卡片 PNG */
async function exportCompareCardPng() {
  if (!state.compareBeforeRun || !state.compareAfterRun || !state.compareDiff) return;
  const beforeVp =
    state.compareBeforeRun.viewports.find((v) => v.id === state.compareViewportId) ||
    state.compareBeforeRun.viewports[0];
  const afterVp =
    state.compareAfterRun.viewports.find((v) => v.id === state.compareViewportId) ||
    state.compareAfterRun.viewports[0];

  const [beforeImg, afterImg] = await Promise.all([
    loadImage(beforeVp.screenshotUrl),
    loadImage(afterVp.screenshotUrl),
  ]);

  const W = 1600;
  const H = 900;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");

  // 深色精密画布底色
  ctx.fillStyle = "#0b0d12";
  ctx.fillRect(0, 0, W, H);

  // 顶部信息条
  ctx.fillStyle = "#eef1f7";
  ctx.font = '700 20px -apple-system, "SF Pro Display", sans-serif';
  ctx.fillText("SIGHTLINE", 64, 58);

  ctx.strokeStyle = "#f04c45";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(42, 51, 9, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = "#f04c45";
  ctx.beginPath();
  ctx.arc(42, 51, 3.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#9ea8bc";
  ctx.font = '500 15px "SF Mono", Menlo, monospace';
  ctx.fillText(`${state.compareAfterRun.url}  ·  ${afterVp.label} (${afterVp.width}×${afterVp.height})`, 190, 57);

  // 右上角修复战绩药丸
  const diff = state.compareDiff.summary;
  const summaryText = `FIXED ${diff.fixedCount}  ·  REMAINING ${diff.remainingCount}  ·  REGRESSIONS ${diff.regressionCount}`;
  ctx.font = '700 14px "SF Mono", Menlo, monospace';
  const tw = ctx.measureText(summaryText).width;
  ctx.fillStyle = "rgba(48, 196, 130, 0.16)";
  ctx.strokeStyle = "rgba(48, 196, 130, 0.5)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(W - tw - 72, 34, tw + 32, 32, 16);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#30c482";
  ctx.fillText(summaryText, W - tw - 56, 55);

  // 中间视口对比卡片区
  const padX = 48;
  const frameY = 88;
  const frameW = W - padX * 2;
  const frameH = H - frameY - 56;
  const scale = Math.min(frameW / beforeImg.naturalWidth, frameH / Math.min(beforeImg.naturalHeight, beforeImg.naturalWidth * 0.65));
  const drawW = Math.round(beforeImg.naturalWidth * scale);
  const drawH = Math.min(frameH, Math.round(beforeImg.naturalHeight * scale));
  const drawX = Math.round((W - drawW) / 2);
  const drawY = frameY + Math.round((frameH - drawH) / 2);
  const splitX = drawX + Math.round((drawW * state.sliderPct) / 100);

  // 绘制左半边 BEFORE + 红框
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(drawX, drawY, drawW, drawH, 12);
  ctx.clip();

  ctx.drawImage(beforeImg, 0, 0, beforeImg.naturalWidth, drawH / scale, drawX, drawY, drawW, drawH);

  if (state.showCompareBoxes) {
    const docW = Math.max(beforeVp.docWidth || beforeVp.width, 1);
    const sx = drawW / docW;
    state.compareBeforeRun.findings
      .filter((f) => f.viewport === beforeVp.id && f.box)
      .forEach((f) => {
        const bx = drawX + f.box.x * sx;
        const by = drawY + f.box.y * sx;
        const bw = Math.max(8, f.box.w * sx);
        const bh = Math.max(8, f.box.h * sx);
        ctx.fillStyle = f.severity === "warning" ? "rgba(239, 176, 59, 0.16)" : "rgba(240, 76, 69, 0.16)";
        ctx.strokeStyle = f.severity === "warning" ? "#efb03b" : "#f04c45";
        ctx.lineWidth = 2.5;
        ctx.fillRect(bx, by, bw, bh);
        ctx.strokeRect(bx, by, bw, bh);
      });
  }

  // 绘制右半边 AFTER
  ctx.save();
  ctx.beginPath();
  ctx.rect(splitX, drawY, drawX + drawW - splitX, drawH);
  ctx.clip();
  ctx.drawImage(afterImg, 0, 0, afterImg.naturalWidth, drawH / scale, drawX, drawY, drawW, drawH);
  ctx.restore();

  // 中线分割线与标签
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(splitX - 1.5, drawY, 3, drawH);

  ctx.beginPath();
  ctx.arc(splitX, drawY + drawH / 2, 20, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.fillStyle = "#0b0d12";
  ctx.font = '700 18px sans-serif';
  ctx.textAlign = "center";
  ctx.fillText("⇄", splitX, drawY + drawH / 2 + 6);
  ctx.textAlign = "left";

  // BEFORE / AFTER 浮标
  ctx.fillStyle = "rgba(240, 76, 69, 0.92)";
  ctx.beginPath();
  ctx.roundRect(drawX + 16, drawY + 16, 128, 30, 7);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = '700 13px "SF Mono", monospace';
  ctx.fillText(`BEFORE · ${beforeVp.findingCount}`, drawX + 28, drawY + 36);

  ctx.fillStyle = "rgba(48, 196, 130, 0.94)";
  ctx.beginPath();
  ctx.roundRect(drawX + drawW - 132, drawY + 16, 116, 30, 7);
  ctx.fill();
  ctx.fillStyle = "#06180f";
  ctx.fillText(`AFTER · ${afterVp.findingCount}`, drawX + drawW - 120, drawY + 36);

  ctx.restore();

  // 卡片外边框
  ctx.strokeStyle = "rgba(255,255,255,0.18)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(drawX, drawY, drawW, drawH, 12);
  ctx.stroke();

  // 底部极简水印
  ctx.fillStyle = "#687288";
  ctx.font = '500 13px "SF Mono", Menlo, monospace';
  ctx.fillText("Sightline · Zero-noise multi-viewport visual QA for Coding Agents", 48, H - 20);

  canvas.toBlob((blob) => {
    if (!blob) return;
    downloadBlob(blob, `sightline-compare-${afterVp.id}.png`);
    showToast(t("exportPngDone"));
  }, "image/png");
}

function syncStaticText() {
  $("btnRescanLabel").textContent = state.scanning ? t("scanning") : t("rescan");
  $("scanOverlayTitle").textContent = t("scanTitle");
  $("modeGrid").textContent = t("modeGrid");
  $("modeFocus").textContent = t("modeFocus");
  $("modeCompare").textContent = t("modeCompare");
  $("btnExportHtml").textContent = t("exportHtml");
  $("inspectorTitle").textContent = state.mode === "compare" ? t("compareFindings") : t("findings");
  $("btnCopyAll").textContent = t("copyAll");
  $("inspectorFoot").innerHTML = `<span>${t("footNav")}</span><span>${t("footView")}</span><span>${t("footEsc")}</span>`;
}

function renderAuthSelector() {
  const sel = $("authSelect");
  if (!state.authProfiles.length) {
    sel.hidden = true;
    return;
  }
  sel.hidden = false;
  const opts = [
    { value: "auto", label: t("authAuto") },
    { value: "none", label: t("authNone") },
    ...state.authProfiles.map((p) => ({ value: p.name, label: `auth:${p.name}` })),
  ];
  sel.innerHTML = opts
    .map(
      (o) =>
        `<option value="${escapeHtml(o.value)}" ${state.selectedAuthProfile === o.value ? "selected" : ""}>${escapeHtml(o.label)}</option>`,
    )
    .join("");
}

function renderBatchStrip() {
  const strip = $("batchStrip");
  const batch = state.activeBatch;
  if (!batch || !batch.routes?.length) {
    strip.hidden = true;
    return;
  }
  strip.hidden = false;
  const cleanCount = batch.routes.filter((r) => !r.authRedirectDetected && r.total === 0).length;
  const pillsHtml = batch.routes
    .map((r) => {
      const isActive = state.activeRun?.runId === r.runId;
      const dotCls = r.authRedirectDetected ? "expired" : r.critical > 0 ? "crit" : r.warning > 0 ? "warn" : "";
      const countText = r.authRedirectDetected ? "auth" : String(r.total);
      return `<button type="button" class="route-pill ${isActive ? "active" : ""}" data-batch-run="${escapeHtml(r.runId)}" title="${escapeHtml(r.url)}">
        <span class="route-dot ${dotCls}"></span>
        <span class="route-pill-label mono">${escapeHtml(r.routeLabel || r.routePath)}</span>
        <span class="route-count mono">${escapeHtml(countText)}</span>
      </button>`;
    })
    .join("");

  strip.innerHTML = `
    <span class="batch-meta mono">${escapeHtml(t("batchSummary")(cleanCount, batch.routes.length))}</span>
    <div class="batch-routes">${pillsHtml}</div>
    <button type="button" class="btn btn-subtle" id="btnRescanBatch" ${state.scanning ? "disabled" : ""}>${t("rescanBatch")}</button>
  `;

  strip.querySelectorAll("[data-batch-run]").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectRun(btn.dataset.batchRun, { keepBatch: true });
    });
  });

  $("btnRescanBatch").addEventListener("click", async () => {
    if (state.scanning || !state.activeBatch) return;
    state.scanning = true;
    render();
    try {
      const nextBatch = await transport.triggerBatchAudit({
        baseUrl: state.activeBatch.baseUrl,
        routes: state.activeBatch.routes.map((r) => ({ path: r.url, label: r.routeLabel })),
        authProfile: state.selectedAuthProfile,
      });
      state.activeBatch = nextBatch;
      state.runs = await transport.listRuns(40);
      const firstId = nextBatch.routes[0]?.runId;
      if (firstId) await selectRun(firstId, { keepBatch: true });
      showToast(
        t("rescanBatchDone")(
          nextBatch.summary.cleanRoutes,
          nextBatch.summary.totalRoutes,
          (nextBatch.durationMs / 1000).toFixed(1),
        ),
      );
    } catch (err) {
      showToast(`Batch scan failed: ${err.message}`);
    } finally {
      state.scanning = false;
      render();
    }
  });
}

function renderAuthBanner() {
  const banner = $("authBanner");
  const run = state.activeRun;
  if (!run || !run.authRedirectDetected) {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  const cmd = `sightline auth ${run.url}`;
  banner.innerHTML = `
    <div><strong>${escapeHtml(t("authExpiredTitle"))}</strong> · ${escapeHtml(t("authExpiredDesc")(run.finalUrl || "/login"))}</div>
    <code>${escapeHtml(cmd)}</code>
  `;
}

function renderLocalPorts() {
  const strip = $("portsStrip");
  if (!state.localPorts.length) {
    strip.hidden = true;
    return;
  }
  strip.hidden = false;
  strip.innerHTML =
    `<span>${t("localServers")}</span>` +
    state.localPorts
      .map(
        (p) =>
          `<button type="button" class="port-pill mono" data-port-url="${escapeHtml(p.url)}"><span class="port-dot"></span>:${p.port}${p.title ? ` · ${escapeHtml(p.title.slice(0, 22))}` : ""}</button>`,
      )
      .join("");
  strip.querySelectorAll("[data-port-url]").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("urlInput").value = btn.dataset.portUrl;
      $("scanForm").requestSubmit();
    });
  });
}

function filteredFindings() {
  if (!state.activeRun) return [];
  return state.activeRun.findings.filter((f) => {
    if (state.filterSeverity !== "all" && f.severity !== state.filterSeverity) return false;
    if (state.filterViewport !== "all" && f.viewport !== state.filterViewport) return false;
    return true;
  });
}

function buildOverlayElements(vp, findings) {
  const docW = Math.max(vp.docWidth || vp.width, 1);
  const docH = Math.max(vp.docHeight || vp.height, 1);
  return findings
    .filter((f) => f.viewport === vp.id && f.box && f.box.w > 0 && f.box.h > 0)
    .map((f, idx) => {
      const left = Math.max(0, Math.min(99, (f.box.x / docW) * 100));
      const top = Math.max(0, Math.min(99, (f.box.y / docH) * 100));
      const width = Math.max(1.2, Math.min(100 - left, (f.box.w / docW) * 100));
      const height = Math.max(0.8, Math.min(100 - top, (f.box.h / docH) * 100));
      const cls = [
        "overlay-box",
        f.severity === "warning" ? "warning" : "",
        state.selectedFindingId === f.id ? "selected" : "",
      ].join(" ");
      const tagCls = f.box.y < 26 ? "overlay-tag below" : "overlay-tag";
      return `<div class="${cls}" data-finding-id="${escapeHtml(f.id)}" title="${escapeHtml(f.summary)}" style="left:${left}%;top:${top}%;width:${width}%;height:${height}%"><span class="${tagCls}">#${idx + 1}</span></div>`;
    })
    .join("");
}

function renderViewportCard(vp, findings, isFocus) {
  const vpFindings = findings.filter((f) => f.viewport === vp.id);
  const pill =
    vp.status === "auth-expired"
      ? `<span class="pill warn">${t("authExpired")}</span>`
      : vp.status === "single-theme"
        ? `<span class="pill muted">${t("singleTheme")}</span>`
        : vp.criticalCount > 0
          ? `<span class="pill crit">${t("issues")(vp.findingCount)}</span>`
          : vp.warningCount > 0
            ? `<span class="pill warn">${t("issues")(vp.findingCount)}</span>`
            : `<span class="pill clean">${t("clean")}</span>`;

  const darkChip =
    vp.darkActivation && vp.darkActivation !== "media" && vp.darkActivation !== "single-theme"
      ? `<span class="pill muted mono">${escapeHtml(vp.darkActivation)}</span>`
      : "";

  const cardClass = [
    "vp-card",
    vp.criticalCount > 0 ? "has-crit" : vp.findingCount === 0 && vp.status === "ok" ? "all-clean" : "",
  ].join(" ");

  const frameCls = [
    "shot-frame",
    vp.width <= 480 && !(isFocus && state.focusZoom === "actual") ? "mobile-narrow" : "",
    isFocus && state.focusZoom === "actual" ? "actual-size" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const showBoxes = !isFocus || state.showFocusBoxes;
  const overlays = showBoxes ? buildOverlayElements(vp, vpFindings) : "";

  return `
    <article class="${cardClass}" data-vp-id="${escapeHtml(vp.id)}">
      <div class="vp-head">
        <div class="vp-head-left">
          <span class="vp-title">${escapeHtml(vp.label)}</span>
          <span class="vp-dim mono">${vp.width}×${vp.height}</span>
          ${darkChip}
        </div>
        <div>${pill}</div>
      </div>
      <div class="vp-canvas-wrap ${isFocus ? "focus-mode" : ""}" data-zoom-vp="${escapeHtml(vp.id)}">
        <div class="${frameCls}">
          <img src="${escapeHtml(vp.screenshotUrl)}" alt="${escapeHtml(vp.label)}" loading="eager" />
          ${overlays}
        </div>
      </div>
    </article>
  `;
}

/** 自动挑选最适合展示 Before/After 滑块的视口（优先宽度一致且修复数最多的视口） */
function pickBestCompareViewport(beforeRun, afterRun) {
  let bestId = afterRun.viewports[0]?.id || "desktop-light";
  let bestScore = -1;
  for (const afterVp of afterRun.viewports) {
    const beforeVp = beforeRun.viewports.find((v) => v.id === afterVp.id);
    if (!beforeVp) continue;
    const sameWidth = beforeVp.docWidth === afterVp.docWidth ? 10 : 0;
    const fixedDelta = Math.max(0, beforeVp.findingCount - afterVp.findingCount) * 3;
    const darkBonus = afterVp.id === "desktop-dark" && beforeVp.findingCount > 0 ? 2 : 0;
    const score = sameWidth + fixedDelta + darkBonus;
    if (score > bestScore) {
      bestScore = score;
      bestId = afterVp.id;
    }
  }
  return bestId;
}

async function ensureCompareLoaded() {
  if (state.runs.length < 2) return;
  if (!state.compareAfterId) state.compareAfterId = state.activeRun?.runId || state.runs[0].runId;
  if (!state.compareBeforeId || state.compareBeforeId === state.compareAfterId) {
    const other = state.runs.find((r) => r.runId !== state.compareAfterId);
    state.compareBeforeId = other ? other.runId : state.runs[1]?.runId;
  }
  if (!state.compareBeforeId || !state.compareAfterId) return;

  const [beforeRun, afterRun, diff] = await Promise.all([
    transport.getRun(state.compareBeforeId),
    transport.getRun(state.compareAfterId),
    transport.compareRuns(state.compareBeforeId, state.compareAfterId),
  ]);
  state.compareBeforeRun = beforeRun;
  state.compareAfterRun = afterRun;
  state.compareDiff = diff;
  if (!state.compareViewportId || !afterRun.viewports.some((v) => v.id === state.compareViewportId)) {
    state.compareViewportId = pickBestCompareViewport(beforeRun, afterRun);
  }
}

function renderStageHud() {
  const hud = $("stageHud");
  if (state.mode !== "focus" || !state.activeRun) {
    hud.hidden = true;
    return;
  }
  const f = state.activeRun.findings.find((item) => item.id === state.selectedFindingId);
  const vp = state.activeRun.viewports.find((v) => v.id === state.focusViewportId);
  hud.hidden = false;
  if (f && f.viewport === vp?.id && f.box) {
    hud.innerHTML = `<span>${escapeHtml(f.selector)}</span><span>box (${f.box.x}, ${f.box.y}) · ${f.box.w}×${f.box.h} · ${f.positionType}</span>`;
  } else if (vp) {
    hud.innerHTML = `<span>${escapeHtml(vp.label)}</span><span>doc ${vp.docWidth}×${vp.docHeight} · ${vp.findingCount} issue(s)</span>`;
  }
}

function renderStage() {
  const bar = $("stageBar");
  const body = $("stageBody");
  $("scanOverlay").hidden = !state.scanning;
  $("scanOverlayUrl").textContent = $("urlInput").value.trim();

  if (!state.activeRun) {
    bar.hidden = true;
    $("stageHud").hidden = true;
    body.innerHTML = `<div class="empty-state"><div class="empty-icon">⌖</div><h2>${t("emptyTitle")}</h2><p>${t("emptyDesc")}</p></div>`;
    return;
  }

  if (state.mode === "grid") {
    bar.hidden = true;
    $("stageHud").hidden = true;
    body.innerHTML = `<div class="vp-grid">${state.activeRun.viewports
      .map((vp) => renderViewportCard(vp, state.activeRun.findings, false))
      .join("")}</div>`;
    wireStageEvents();
    return;
  }

  if (state.mode === "focus") {
    const vp =
      state.activeRun.viewports.find((v) => v.id === state.focusViewportId) ||
      state.activeRun.viewports[0];
    state.focusViewportId = vp.id;
    bar.hidden = false;
    bar.innerHTML = `
      <button type="button" class="btn btn-subtle" id="btnBackGrid">${t("backGrid")}</button>
      <div class="segmented">
        ${state.activeRun.viewports
          .map(
            (v) =>
              `<button type="button" data-focus-vp="${escapeHtml(v.id)}" class="${v.id === vp.id ? "active" : ""}">${escapeHtml(shortVpName(v))} (${v.findingCount})</button>`,
          )
          .join("")}
      </div>
      <div class="segmented" style="margin-left:auto">
        <button type="button" data-zoom="fit" class="${state.focusZoom === "fit" ? "active" : ""}">${t("zoomFit")}</button>
        <button type="button" data-zoom="actual" class="${state.focusZoom === "actual" ? "active" : ""}">${t("zoomActual")}</button>
      </div>
      <label class="toggle-check"><input type="checkbox" id="chkFocusBoxes" ${state.showFocusBoxes ? "checked" : ""} />${t("showBoxes")}</label>
    `;
    body.innerHTML = renderViewportCard(vp, state.activeRun.findings, true);
    $("btnBackGrid").addEventListener("click", () => {
      state.mode = "grid";
      render();
    });
    bar.querySelectorAll("[data-focus-vp]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.focusViewportId = btn.dataset.focusVp;
        render();
      });
    });
    bar.querySelectorAll("[data-zoom]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.focusZoom = btn.dataset.zoom;
        renderStage();
      });
    });
    $("chkFocusBoxes").addEventListener("change", (e) => {
      state.showFocusBoxes = e.target.checked;
      renderStage();
    });
    wireStageEvents();
    renderStageHud();
    return;
  }

  // Before / After 对比模式
  $("stageHud").hidden = true;
  if (state.runs.length < 2 || !state.compareBeforeRun || !state.compareAfterRun || !state.compareDiff) {
    bar.hidden = true;
    body.innerHTML = `<div class="empty-state"><div class="empty-icon">⇄</div><h2>${t("modeCompare")}</h2><p>${t("compareNeedTwo")}</p></div>`;
    return;
  }

  const beforeVp =
    state.compareBeforeRun.viewports.find((v) => v.id === state.compareViewportId) ||
    state.compareBeforeRun.viewports[0];
  const afterVp =
    state.compareAfterRun.viewports.find((v) => v.id === state.compareViewportId) ||
    state.compareAfterRun.viewports[0];
  const diff = state.compareDiff.summary;

  bar.hidden = false;
  bar.innerHTML = `
    <label>${t("beforeLabel")}: <select class="select" id="selBefore">${state.runs
      .map(
        (r) =>
          `<option value="${escapeHtml(r.runId)}" ${r.runId === state.compareBeforeId ? "selected" : ""}>${escapeHtml(formatRunLabel(r))}</option>`,
      )
      .join("")}</select></label>
    <label>${t("afterLabel")}: <select class="select" id="selAfter">${state.runs
      .map(
        (r) =>
          `<option value="${escapeHtml(r.runId)}" ${r.runId === state.compareAfterId ? "selected" : ""}>${escapeHtml(formatRunLabel(r))}</option>`,
      )
      .join("")}</select></label>
    <label>${t("viewportLabel")}: <select class="select" id="selCompareVp">${state.compareAfterRun.viewports
      .map((v) => {
        const b = state.compareBeforeRun.viewports.find((bv) => bv.id === v.id);
        const delta = b ? ` (${b.findingCount} → ${v.findingCount})` : "";
        return `<option value="${escapeHtml(v.id)}" ${v.id === state.compareViewportId ? "selected" : ""}>${escapeHtml(v.label)}${delta}</option>`;
      })
      .join("")}</select></label>
    <label class="toggle-check" style="margin-left:auto"><input type="checkbox" id="chkBoxes" ${state.showCompareBoxes ? "checked" : ""} />${t("showBoxes")}</label>
    <button type="button" class="btn btn-accent" id="btnExportPng" style="height:28px">${t("exportPng")}</button>
  `;

  const beforeOverlays = state.showCompareBoxes ? buildOverlayElements(beforeVp, state.compareBeforeRun.findings) : "";
  const afterOverlays = state.showCompareBoxes ? buildOverlayElements(afterVp, state.compareAfterRun.findings) : "";
  const narrowStyle = afterVp.width <= 480 ? "max-width: 420px; margin: 0 auto;" : "";

  body.innerHTML = `
    <div class="compare-wrap">
      <div class="compare-summary">
        <span class="pill clean">${t("fixed")(diff.fixedCount)}</span>
        <span class="pill ${diff.remainingCount ? "warn" : "muted"}">${t("remaining")(diff.remainingCount)}</span>
        <span class="pill ${diff.regressionCount ? "crit" : "muted"}">${t("regressions")(diff.regressionCount)}</span>
      </div>
      <div class="slider-shell" id="sliderShell" style="${narrowStyle}">
        <span class="slider-label before">${t("beforeLabel")} · ${beforeVp.findingCount}</span>
        <span class="slider-label after">${t("afterLabel")} · ${afterVp.findingCount}</span>
        <div class="slider-layer">
          <img src="${escapeHtml(beforeVp.screenshotUrl)}" alt="Before" />
          ${beforeOverlays}
        </div>
        <div class="slider-after" id="sliderAfter" style="clip-path: inset(0 0 0 ${state.sliderPct}%);">
          <img src="${escapeHtml(afterVp.screenshotUrl)}" alt="After" />
          ${afterOverlays}
        </div>
        <div class="slider-handle" id="sliderHandle" style="left: ${state.sliderPct}%;">
          <div class="slider-knob">⇄</div>
        </div>
      </div>
    </div>
  `;

  $("selBefore").addEventListener("change", async (e) => {
    state.compareBeforeId = e.target.value;
    state.compareViewportId = null;
    await ensureCompareLoaded();
    render();
  });
  $("selAfter").addEventListener("change", async (e) => {
    state.compareAfterId = e.target.value;
    state.compareViewportId = null;
    await ensureCompareLoaded();
    render();
  });
  $("selCompareVp").addEventListener("change", (e) => {
    state.compareViewportId = e.target.value;
    render();
  });
  $("chkBoxes").addEventListener("change", (e) => {
    state.showCompareBoxes = e.target.checked;
    renderStage();
  });
  $("btnExportPng").addEventListener("click", () => {
    exportCompareCardPng().catch((err) => showToast(err.message));
  });

  const shell = $("sliderShell");
  const afterEl = $("sliderAfter");
  const handle = $("sliderHandle");
  let dragging = false;
  const moveSlider = (clientX) => {
    const rect = shell.getBoundingClientRect();
    const pct = Math.max(2, Math.min(98, ((clientX - rect.left) / rect.width) * 100));
    state.sliderPct = pct;
    afterEl.style.clipPath = `inset(0 0 0 ${pct}%)`;
    handle.style.left = `${pct}%`;
  };
  shell.addEventListener("pointerdown", (e) => {
    dragging = true;
    shell.setPointerCapture(e.pointerId);
    moveSlider(e.clientX);
  });
  shell.addEventListener("pointermove", (e) => {
    if (dragging) moveSlider(e.clientX);
  });
  shell.addEventListener("pointerup", () => {
    dragging = false;
  });
}

function wireStageEvents() {
  const body = $("stageBody");
  body.querySelectorAll("[data-finding-id]").forEach((box) => {
    box.addEventListener("click", (e) => {
      e.stopPropagation();
      selectFinding(box.dataset.findingId);
    });
  });

  if (state.mode === "grid") {
    body.querySelectorAll("[data-zoom-vp]").forEach((wrap) => {
      wrap.addEventListener("click", () => {
        state.focusViewportId = wrap.dataset.zoomVp;
        state.mode = "focus";
        render();
      });
    });
  }
}

function openLightbox(finding) {
  if (!finding || !finding.cropUrl) return;
  state.lightboxFinding = finding;
  $("lbTitle").textContent = `[${finding.viewport}] ${finding.rule} — ${finding.summary}`;
  $("lbSelector").textContent = finding.selector;
  $("lbImg").src = finding.cropUrl;
  $("lbMetrics").innerHTML = Object.entries(finding.measured || {})
    .map(([k, v]) => `<span class="metric-tag mono">${escapeHtml(k)}: ${escapeHtml(v)}</span>`)
    .join("");
  $("btnLbInspect").textContent = t("lbInspect");
  $("btnLbCopy").textContent = t("copyAll");
  $("lightbox").hidden = false;
}

function closeLightbox() {
  state.lightboxFinding = null;
  $("lightbox").hidden = true;
}

function renderCompareInspector() {
  const meta = $("runMeta");
  const filterBar = $("filterBar");
  const listEl = $("findingsList");
  const diff = state.compareDiff;

  if (!diff || !state.compareAfterRun) {
    meta.textContent = "—";
    filterBar.innerHTML = "";
    listEl.innerHTML = `<div class="clean-panel"><strong>${t("modeCompare")}</strong><span>${t("compareNeedTwo")}</span></div>`;
    $("btnCopyAll").disabled = true;
    return;
  }

  meta.textContent = `${diff.beforeRunId.slice(-11)} → ${diff.afterRunId.slice(-11)}`;
  const actionable = [...diff.regressions, ...diff.remaining];
  $("btnCopyAll").disabled = actionable.length === 0;
  filterBar.innerHTML = `<div class="filter-row">
    <span class="pill clean">${t("fixed")(diff.summary.fixedCount)}</span>
    <span class="pill ${diff.summary.remainingCount ? "warn" : "muted"}">${t("remaining")(diff.summary.remainingCount)}</span>
    <span class="pill ${diff.summary.regressionCount ? "crit" : "muted"}">${t("regressions")(diff.summary.regressionCount)}</span>
  </div>`;

  const renderGroup = (title, cls, items) => {
    if (!items.length) return "";
    return `
      <div class="diff-group">
        <div class="diff-group-title ${cls}">${title} (${items.length})</div>
        ${items
          .map(
            (f) => `
          <button type="button" class="diff-item ${cls}" data-jump-vp="${escapeHtml(f.viewport)}">
            <div class="diff-item-top">
              <strong class="mono">${escapeHtml(f.rule)}</strong>
              <span class="pill muted mono">${escapeHtml(f.viewport)}</span>
            </div>
            <div class="diff-item-sum">${escapeHtml(f.summary)}</div>
            <div class="finding-selector mono">${escapeHtml(f.selector)}</div>
          </button>
        `,
          )
          .join("")}
      </div>
    `;
  };

  const html =
    renderGroup(t("regressionGroup"), "regression", diff.regressions) +
    renderGroup(t("remainingGroup"), "remaining", diff.remaining) +
    renderGroup(t("fixedGroup"), "fixed", diff.fixed);

  listEl.innerHTML =
    html || `<div class="clean-panel"><strong>${t("cleanTitle")}</strong><span>${t("cleanDesc")}</span></div>`;

  listEl.querySelectorAll("[data-jump-vp]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.compareViewportId = btn.dataset.jumpVp;
      renderStage();
    });
  });
}

function renderInspector() {
  if (state.mode === "compare") {
    renderCompareInspector();
    return;
  }

  const run = state.activeRun;
  const meta = $("runMeta");
  const filterBar = $("filterBar");
  const listEl = $("findingsList");

  if (!run) {
    meta.textContent = "—";
    filterBar.innerHTML = "";
    listEl.innerHTML = "";
    $("btnCopyAll").disabled = true;
    return;
  }

  const authBadge = run.authProfile ? `<span class="auth-badge mono">auth:${escapeHtml(run.authProfile)}</span>` : "";
  meta.innerHTML = `${escapeHtml(formatRunLabel(run))} · ${(run.durationMs / 1000).toFixed(2)}s${authBadge}`;
  $("btnCopyAll").disabled = run.findings.length === 0;

  const sevChips = [
    { key: "all", label: `${t("all")} (${run.summary.total})` },
    { key: "critical", label: `${t("critical")} (${run.summary.critical})` },
    { key: "warning", label: `${t("warning")} (${run.summary.warning})` },
  ];
  const vpChips = [
    { key: "all", label: t("allVps") },
    ...run.viewports.map((v) => ({ key: v.id, label: `${shortVpName(v)} ${v.findingCount}` })),
  ];

  filterBar.innerHTML = `
    <div class="filter-row">
      ${sevChips
        .map(
          (c) =>
            `<button type="button" class="filter-chip ${state.filterSeverity === c.key ? "active" : ""}" data-sev="${c.key}">${c.label}</button>`,
        )
        .join("")}
    </div>
    <div class="filter-row">
      ${vpChips
        .map(
          (c) =>
            `<button type="button" class="filter-chip ${state.filterViewport === c.key ? "active" : ""}" data-vp="${escapeHtml(c.key)}">${escapeHtml(c.label)}</button>`,
        )
        .join("")}
    </div>
  `;

  filterBar.querySelectorAll("[data-sev]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.filterSeverity = btn.dataset.sev;
      renderInspector();
    });
  });
  filterBar.querySelectorAll("[data-vp]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.filterViewport = btn.dataset.vp;
      renderInspector();
    });
  });

  const items = filteredFindings();
  if (run.authRedirectDetected) {
    listEl.innerHTML = `<div class="clean-panel" style="border-color:var(--amber-line);background:var(--amber-dim);color:#f9d589"><strong>${escapeHtml(t("authExpiredTitle"))}</strong><span>${escapeHtml(t("authExpiredDesc")(run.finalUrl || "/login"))}</span><code class="mono" style="margin-top:6px;background:rgba(0,0,0,0.38);color:#fff6e0;padding:4px 8px;border-radius:5px;font-size:11px;word-break:break-all">sightline auth ${escapeHtml(run.url)}</code></div>`;
    return;
  }
  if (items.length === 0) {
    listEl.innerHTML = `<div class="clean-panel"><strong>${t("cleanTitle")}</strong><span>${t("cleanDesc")}</span></div>`;
    return;
  }

  listEl.innerHTML = items
    .map((f) => {
      const selected = state.selectedFindingId === f.id;
      const metricsHtml = Object.entries(f.measured || {})
        .slice(0, 4)
        .map(([k, v]) => `<span class="metric-tag mono">${escapeHtml(k)}: ${escapeHtml(v)}</span>`)
        .join("");
      const cropHtml = f.cropUrl
        ? `<img class="finding-crop" data-crop-id="${escapeHtml(f.id)}" src="${escapeHtml(f.cropUrl)}" alt="${escapeHtml(f.summary)}" loading="lazy" />`
        : "";
      return `
        <article class="finding-card ${f.severity === "warning" ? "warning" : ""} ${selected ? "selected" : ""}" data-card-id="${escapeHtml(f.id)}">
          <div class="finding-top">
            <span class="finding-rule">${escapeHtml(f.rule)}</span>
            <span class="pill muted mono">${escapeHtml(f.viewport)}</span>
          </div>
          <div class="finding-summary">${escapeHtml(f.summary)}</div>
          <div class="finding-selector mono" title="${escapeHtml(f.selector)}">${escapeHtml(f.selector)}</div>
          ${metricsHtml ? `<div class="finding-metrics">${metricsHtml}</div>` : ""}
          ${selected ? cropHtml : ""}
          <div class="finding-foot">
            <span class="finding-hint" title="${escapeHtml(f.hint)}">${escapeHtml(f.hint)}</span>
            <div class="finding-actions">
              <button type="button" class="btn btn-subtle" data-inspect-one="${escapeHtml(f.id)}">${t("inspectOne")}</button>
              <button type="button" class="btn btn-subtle" data-copy-one="${escapeHtml(f.id)}">${t("copyOne")}</button>
            </div>
          </div>
        </article>
      `;
    })
    .join("");

  listEl.querySelectorAll("[data-card-id]").forEach((card) => {
    card.addEventListener("click", () => {
      selectFinding(card.dataset.cardId);
    });
  });

  listEl.querySelectorAll("[data-crop-id]").forEach((img) => {
    img.addEventListener("click", (e) => {
      e.stopPropagation();
      const f = run.findings.find((item) => item.id === img.dataset.cropId);
      if (f) openLightbox(f);
    });
  });

  listEl.querySelectorAll("[data-inspect-one]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const f = run.findings.find((item) => item.id === btn.dataset.inspectOne);
      if (!f) return;
      state.selectedFindingId = f.id;
      state.focusViewportId = f.viewport;
      state.mode = "focus";
      render();
      const box = document.querySelector(`.overlay-box[data-finding-id="${CSS.escape(f.id)}"]`);
      if (box) box.scrollIntoView({ block: "center", behavior: "smooth" });
    });
  });

  listEl.querySelectorAll("[data-copy-one]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const f = run.findings.find((item) => item.id === btn.dataset.copyOne);
      if (!f) return;
      try { await navigator.clipboard.writeText(formatFixPrompt(run, [f])); } catch {}
      showToast(t("copied"));
    });
  });
}

function selectFinding(id) {
  state.selectedFindingId = id;
  const target = state.activeRun?.findings.find((f) => f.id === id);
  if (target && state.mode === "focus") {
    state.focusViewportId = target.viewport;
  }
  render();
  const box = document.querySelector(`.overlay-box[data-finding-id="${CSS.escape(id)}"]`);
  if (box) box.scrollIntoView({ block: "center", behavior: "smooth" });
  const card = document.querySelector(`.finding-card[data-card-id="${CSS.escape(id)}"]`);
  if (card) card.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function renderRunSelector() {
  const sel = $("runSelect");
  if (!state.runs.length) {
    sel.innerHTML = `<option value="">No runs yet</option>`;
    return;
  }
  sel.innerHTML = state.runs
    .map(
      (r) =>
        `<option value="${escapeHtml(r.runId)}" title="${escapeHtml(r.runId)}" ${state.activeRun?.runId === r.runId ? "selected" : ""}>${escapeHtml(formatRunLabel(r))}</option>`,
    )
    .join("");
}

function render() {
  syncStaticText();
  renderAuthSelector();
  renderLocalPorts();
  renderBatchStrip();
  renderAuthBanner();
  renderRunSelector();
  document.querySelectorAll("[data-mode]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === state.mode);
  });
  document.querySelectorAll("[data-lang]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.lang === state.lang);
  });
  $("btnRescan").disabled = state.scanning;
  $("scanSpinner").hidden = !state.scanning;
  $("btnExportHtml").disabled = !state.activeRun;
  renderStage();
  renderInspector();
}

async function selectRun(runId, opts = {}) {
  const run = await transport.getRun(runId);
  state.activeRun = run;
  state.filterViewport = "all";
  state.selectedFindingId = run.findings[0]?.id || null;
  $("urlInput").value = run.url;
  if (!opts.keepBatch) {
    if (run.batchId) {
      if (state.activeBatch?.batchId !== run.batchId) {
        state.activeBatch = await transport.getBatch(run.batchId).catch(() => null);
      }
    } else {
      state.activeBatch = null;
    }
  }
  render();
}

async function boot() {
  const qs = new URLSearchParams(window.location.search);
  const initialBatchId = qs.get("batch");
  const initialRunId = qs.get("run");
  const beforeId = qs.get("before");
  const afterId = qs.get("after");

  try {
    const [runs, ports, authProfiles] = await Promise.all([
      transport.listRuns(40),
      transport.listLocalPorts().catch(() => []),
      transport.listAuthProfiles().catch(() => []),
    ]);
    state.runs = runs;
    state.localPorts = ports;
    state.authProfiles = authProfiles;

    if (initialBatchId) {
      state.activeBatch = await transport.getBatch(initialBatchId).catch(() => null);
    }

    if (beforeId && afterId) {
      state.compareBeforeId = beforeId;
      state.compareAfterId = afterId;
      state.activeRun = await transport.getRun(afterId);
      $("urlInput").value = state.activeRun.url;
      state.mode = "compare";
      await ensureCompareLoaded();
    } else if (initialRunId) {
      await selectRun(initialRunId, { keepBatch: Boolean(state.activeBatch) });
    } else if (state.activeBatch?.routes?.length) {
      await selectRun(state.activeBatch.routes[0].runId, { keepBatch: true });
    } else if (state.runs.length > 0) {
      await selectRun(state.runs[0].runId);
    }
  } catch (err) {
    showToast(err.message);
  }
  render();
}

$("authSelect").addEventListener("change", (e) => {
  state.selectedAuthProfile = e.target.value;
});

$("scanForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const url = $("urlInput").value.trim();
  if (!url || state.scanning) return;
  state.scanning = true;
  render();
  try {
    const steps = state.activeRun && state.activeRun.url === url ? state.activeRun.steps : [];
    const newRun = await transport.triggerAudit({
      url,
      steps,
      authProfile: state.selectedAuthProfile,
    });
    const prevRunId = state.activeRun?.runId;
    state.runs = await transport.listRuns(40);
    state.activeRun = newRun;
    state.selectedFindingId = newRun.findings[0]?.id || null;
    // 若在 Batch 视图下点击单页 Rescan，保持磁盘 BatchRun 不可变，仅在内存中原地更新当前路由胶囊
    if (state.activeBatch) {
      const slot = state.activeBatch.routes.find((r) => r.runId === prevRunId || r.url === newRun.url);
      if (slot) {
        slot.runId = newRun.runId;
        slot.total = newRun.summary.total;
        slot.critical = newRun.summary.critical;
        slot.warning = newRun.summary.warning;
        slot.authRedirectDetected = Boolean(newRun.authRedirectDetected);
      }
    }
    if (prevRunId && prevRunId !== newRun.runId) {
      state.compareBeforeId = prevRunId;
      state.compareAfterId = newRun.runId;
      state.compareViewportId = null;
    }
    showToast(t("rescanDone")(newRun.summary.total, (newRun.durationMs / 1000).toFixed(1)));
  } catch (err) {
    showToast(`Scan failed: ${err.message}`);
  } finally {
    state.scanning = false;
    if (state.mode === "compare") {
      await ensureCompareLoaded().catch(() => {});
    }
    render();
  }
});

$("runSelect").addEventListener("change", async (e) => {
  if (!e.target.value) return;
  await selectRun(e.target.value);
});

$("btnExportHtml").addEventListener("click", async () => {
  if (!state.activeRun) return;
  try {
    const html = await transport.exportRunHtml(state.activeRun.runId);
    downloadBlob(new Blob([html], { type: "text/html;charset=utf-8" }), `sightline-${state.activeRun.runId}.html`);
    showToast(t("exportHtmlDone"));
  } catch (err) {
    showToast(err.message);
  }
});

document.querySelectorAll("[data-mode]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    state.mode = btn.dataset.mode;
    if (state.mode === "compare") {
      await ensureCompareLoaded().catch(() => {});
    }
    render();
  });
});

document.querySelectorAll("[data-lang]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.lang = btn.dataset.lang;
    render();
  });
});

$("btnCopyAll").addEventListener("click", async () => {
  const run = state.mode === "compare" ? state.compareAfterRun : state.activeRun;
  const targets =
    state.mode === "compare" && state.compareDiff
      ? [...state.compareDiff.regressions, ...state.compareDiff.remaining]
      : state.activeRun?.findings || [];
  if (!run || !targets.length) return;
  try {
    await navigator.clipboard.writeText(formatFixPrompt(run, targets));
  } catch {}
  showToast(t("copied"));
});

$("btnCloseLb").addEventListener("click", closeLightbox);
$("lightbox").addEventListener("click", (e) => {
  if (e.target === $("lightbox")) closeLightbox();
});
$("btnLbInspect").addEventListener("click", () => {
  const f = state.lightboxFinding;
  closeLightbox();
  if (!f) return;
  state.selectedFindingId = f.id;
  state.focusViewportId = f.viewport;
  state.mode = "focus";
  render();
});
$("btnLbCopy").addEventListener("click", async () => {
  const f = state.lightboxFinding;
  if (!f || !state.activeRun) return;
  try { await navigator.clipboard.writeText(formatFixPrompt(state.activeRun, [f])); } catch {}
  showToast(t("copied"));
  closeLightbox();
});

window.addEventListener("keydown", async (e) => {
  if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
  if (e.key === "Escape") {
    if (!$("lightbox").hidden) { closeLightbox(); return; }
    if (state.mode !== "grid") { state.mode = "grid"; render(); return; }
    return;
  }
  if (!$("lightbox").hidden) return;
  if (e.key === "1") { state.mode = "grid"; render(); return; }
  if (e.key === "2") { state.mode = "focus"; render(); return; }
  if (e.key === "3") { state.mode = "compare"; await ensureCompareLoaded().catch(() => {}); render(); return; }

  if (state.mode === "compare" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
    e.preventDefault();
    state.sliderPct = Math.max(2, Math.min(98, state.sliderPct + (e.key === "ArrowRight" ? 4 : -4)));
    const afterEl = $("sliderAfter");
    const handle = $("sliderHandle");
    if (afterEl && handle) {
      afterEl.style.clipPath = `inset(0 0 0 ${state.sliderPct}%)`;
      handle.style.left = `${state.sliderPct}%`;
    }
    return;
  }

  if (state.mode !== "compare" && (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "j" || e.key === "k")) {
    const items = filteredFindings();
    if (!items.length) return;
    e.preventDefault();
    const cur = items.findIndex((f) => f.id === state.selectedFindingId);
    const delta = e.key === "ArrowDown" || e.key === "j" ? 1 : -1;
    const next = items[(cur + delta + items.length) % items.length];
    if (next) selectFinding(next.id);
  }
});

boot();
