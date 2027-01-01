# Sightline · 多视口视觉与交互验收仪

[![Sightline CI](https://github.com/Ulanxx/sightline/actions/workflows/ci.yml/badge.svg)](https://github.com/Ulanxx/sightline/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-16a34a.svg)](package.json)

[English](README.md) · [设计文档](docs/superpowers/specs/2026-12-31-visual-qa-radar-design.md) · [开源协议](LICENSE)

**专为 Codex / Antigravity / Claude Code / Cursor 打造的零配置、低误报本地视觉验收仪与 MCP Server。**

Sightline 直接复用你本机已安装的 Chrome（无需下载 200MB 浏览器），约 3 秒并发扫描 **4 视口 × 亮/暗模式**，在真实缺陷上精准标出红框，并通过本地交互活画板与 4 个 stdio MCP 工具，把「发现视觉 Bug → 喂给 Agent 修复 → Before/After 滑块验收」做成完整闭环。

![Sightline Before/After X 对比图](docs/images/x-card-export.png)

## 为什么做 Sightline

Coding Agent 写页面已经很快，但跨视口和暗黑模式下依然高频出现肉眼漏检的硬伤：

- **移动端横向溢出**（390px 撑出横向滚动条）
- **窄屏按钮/文案硬裁切**（768px 容器边界把按钮切掉一半）
- **吸顶栏/徽章遮挡可交互元素**
- **暗黑模式严重对比度崩坏**（暗底暗字、漏适配次按钮）
- **可见裂图、资源加载失败、控制台报错与键盘 Tab 焦点框缺失**

相比把一整张模糊长截图硬塞给大模型碰运气，Sightline 在真实浏览器里用经过实战抗误报加固的 DOM + 计算样式探针测量，输出紧凑结构化 JSON 与按需红框局部裁剪图，再配一张可拖拽验收的 Before/After 活画板。

## 交互式本地活画板

| 4 视口总览（4-Up Grid） | Before / After 拖拽对比与回归清单 |
| --- | --- |
| ![4 视口总览](docs/images/board-grid.png) | ![Before/After 对比](docs/images/board-compare.png) |

- **三视图无缝切换**：4-Up Grid 总览、1:1 Inspect 精查（Fit/100% 缩放、红框开关、底部实时像素坐标 HUD、局部裁剪 Lightbox）、Before/After 像素级滑块（附可点击 `Fixed` / `Remaining` / `Regressions` 回归差异清单）。
- **一键导出两种交付物**：在对比页一键导出 **1600×900 高清 X 对比图 PNG**，或在画板 / CLI 一键导出**内嵌截图的单文件离线 HTML 报告**（适合贴进 GitHub PR）。
- **本机开发端口自动探测**：自动发现本机正在运行的 dev server，点一下即可开扫。
- **本地安全边界**：仅绑定 `127.0.0.1`，开启随机 Session Token 与严格同源防 CSRF 校验。

![1:1 精查视图](docs/images/board-inspect.png)

## 6 类高置信度检测规则（经 10 个外部主流真实站点压测加固）

1. **`horizontal-overflow`**：抓真实横向溢出（含移动端视口放大陷阱），尊重根级 `overflow-x: clip/hidden` 装饰层并自动去重同级噪声。
2. **`clipped-or-out-of-bounds`**：抓元素被祖先硬裁切，自动放行主动写的 `text-overflow: ellipsis`（Tailwind `truncate`）、`-webkit-line-clamp` / `max-height: N×lh` 多行摘要截断、纯图裁切画框、离屏跳转链接、`sr-only` 以及 `h-screen` 内部滚动容器。
3. **`obscured-or-overlapping`**：对首屏可交互控件做 `elementFromPoint` 遮挡检测，并对多行 `inline <a>` 按 `getClientRects()` 行盒判定，彻底消除换行链接假重叠。
4. **`severe-contrast-break`**：内置完整 CSS Color 4 色彩换算（`oklch()`、`oklab()`、CIE `lab()`、`lch()`、`color(srgb | display-p3)`）+ 两段式安全暗黑探测（先 `prefers-color-scheme: dark`，再检测根样式表 `.dark` / `[data-theme="dark"]` 并校验画布亮度变暗；自动排除渐变字 `background-clip: text`、祖先弱化透明度与纯装饰分隔符）。
5. **`broken-image` / `console-error` / `page-error` / `failed-request`**：抓可见裂图（排除隐藏弹窗占位图与首屏外未加载 lazy 图）及运行时错误；采用 CDP `addInitScript` 预注入探针穿透严格 CSP（GitHub Docs / MDN 实测稳定运行），并按本地/公网智能过滤第三方资源与 CORS 噪点。
6. **`missing-focus-indicator`**：截屏后执行首屏键盘 `Tab` 探测，揪出被误删焦点轮廓的可交互控件。

## 快速上手

环境要求：**Node.js 20+**、**pnpm**，以及本机任意 Chromium 系浏览器（Chrome / Edge / Arc / Brave / Playwright Chromium）。

```sh
pnpm install
pnpm build
pnpm test
```

### 1. 一键启动内置 Before / After 体验场

```sh
pnpm playground
```

会自动拉起内置翻车页与修复态（`?fixed=1`），跑完两次真实扫描并直接打开 Before/After 对比画板。

### 2. 扫描任意本地服务或线上网址（单页 / 多路由批量 / 登录态）

```sh
# 扫描并打开活画板
node packages/cli/dist/bin.js http://localhost:3000

# 多路由批量扫描（共享单个 Chrome 进程，活画板自动展示顶部路由切换条）
node packages/cli/dist/bin.js http://localhost:3000 --routes /,/pricing,/dashboard

# 使用项目配置文件 sightline.config.json 批量验收
node packages/cli/dist/bin.js batch --config sightline.config.json

# 本地登录态：打开可见 Chrome 手动登录一次并保存到 ~/.cache/sightline/auth/（0600 权限，不进仓库）
# 后续 CLI / 活画板 / MCP 扫描同域名会自动复用（加 --no-auth 可强制匿名）
node packages/cli/dist/bin.js auth http://localhost:3000/login
node packages/cli/dist/bin.js auth list
node packages/cli/dist/bin.js auth clear localhost-3000

# 附加仅同源生效的自定义请求头（绝不向第三方域名泄露）
node packages/cli/dist/bin.js http://localhost:3000/dashboard --header "Authorization: Bearer <token>"

# 无头输出结构化 JSON（适合 CI / 脚本）
node packages/cli/dist/bin.js http://localhost:3000 --no-open --json

# 导出单文件离线 HTML 报告（内嵌截图与红框）
node packages/cli/dist/bin.js http://localhost:3000 --no-open --export report.html

# 环境自检并打印可直接粘贴的 Codex / Antigravity MCP 配置
node packages/cli/dist/bin.js doctor
```

## 接入 Coding Agent（MCP stdio）

直接运行 `node packages/cli/dist/bin.js doctor`，会自动带出本机 Node 绝对路径（避免 macOS 桌面应用找不到 nvm PATH）。

### Codex（`~/.codex/config.toml`）

```sh
codex mcp add sightline -- "$(which node)" "$(pwd)/packages/cli/dist/bin.js" mcp
```

### Antigravity / Claude Code / Cursor（`mcp_config.json`）

```json
{
  "mcpServers": {
    "sightline": {
      "command": "/absolute/path/to/node",
      "args": [
        "/absolute/path/to/sightline/packages/cli/dist/bin.js",
        "mcp"
      ]
    }
  }
}
```

### 暴露的 5 个 MCP 工具

- `audit_url`：多视口并发体检（自动复用本机已保存的同源登录态，除非传 `authProfile: "none"`），返回紧凑结构化缺陷、红框坐标、`authRedirectDetected` 以及与上次同 URL 扫描的自动对比增量（`comparedToPrevious`）。
- `audit_routes`：单浏览器实例复用，批量扫描最多 20 条路由，返回每条路由摘要并给出带 Batch 路由切换条的活画板链接。
- `get_finding_image`：按需返回单条缺陷的红框局部裁剪 PNG（原生 MCP `ImageContent`，15–40KB，不受沙箱文件系统限制）。
- `compare_audits`：对比 `beforeRunId` 与 `afterRunId`（`fixed` / `remaining` / `regressions`）。
- `list_runs`：列出本机最近扫描记录。

## 三层解耦架构

- `packages/probe`：零外部依赖纯 JS 浏览器探针（独立 IIFE + 纯 WCAG 对比度数学计算）。
- `packages/board`：独立静态多视口活画板前端（通过 `BoardTransport` 抽象与宿主通信，便于后续封装桌面端）。
- `packages/cli`：薄 TypeScript 调度层（`playwright-core` 调本机 Chrome + 运行存储 + 安全本地 HTTP 服务 + 离线 HTML 导出 + CLI + stdio MCP）。

## 开源协议

采用 [Apache License 2.0](LICENSE) 开源协议。
