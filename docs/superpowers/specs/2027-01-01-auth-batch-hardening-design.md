# Sightline v0.2（方案 A）：登录态复用、多路由批量验收与外部真实站点误报压测设计

- 日期：2027-01-01
- 状态：已完成（全链路测试与外部 10 站压测通过）
- 关联基线：[2026-12-31-visual-qa-radar-design.md](./2026-12-31-visual-qa-radar-design.md)

---

## 1. 背景与目标（Intent & Why）

Sightline v0.1 已经跑通单 URL 并发 4 视口扫描、两段安全暗黑探测、活画板与 4 个 stdio MCP 工具，并已发布公开仓库 `Ulanxx/sightline`。但将它用于日常业务前端开发（Codex / Antigravity 改完代码立刻验收）时，存在三个直接卡脖子的短板：

1. **无法扫描需要登录的页面**：每次扫描都是空白无痕浏览器上下文，SaaS 控制台、管理后台、用户中心都会被重定向到 `/login`，只能扫公开落地页。
2. **一次只能扫单页**：修改全局导航、主题色或公共组件后，需要手动对多个路由逐一触发扫描，且每次都冷启动一次 Chrome，缺少整批路由的聚合视图。
3. **外部真实框架站点覆盖不足**：v0.1 的抗误报规则主要用本机静态页面与工作区项目压测，尚未经过外部主流现代前端框架（Tailwind v4 `oklch()`、Next.js、Shadcn UI、VitePress/Docusaurus、复杂水平轮播/隐藏无障碍文本等）的高压实测。

### 核心目标（Goals）
- **G1. 零泄漏本地登录态复用**：开发者只需执行一次 `sightline auth <url>` 在可见 Chrome 中完成登录，后续 CLI、活画板与 MCP 扫描同一域名时自动复用本机 `storageState`，并支持多账号角色与强制匿名切换。
- **G2. 多路由批量扫描与统一浏览**：支持命令行 `--routes`、项目配置 `sightline.config.json` 与 MCP `audit_routes`，单次批量复用同一个 Chrome 进程提速，活画板支持按路由一键切换，且每个路由保持与现有单 `AuditRun` 100% 兼容。
- **G3. 外部 10+ 真实站点压测与误报收敛**：建立可复现的真实站点基准脚本，逐条人工复核缺陷，将所有系统性误报修复回 `packages/probe` 与 `packages/cli`，并为每类新边界补齐离线确定性回归测试，整体真实站点误报率压至 **< 5%**。

### 非目标与反目标（Non-Goals & Anti-Goals）
- **不做**自动化破解验证码 / 自动模拟 OAuth 密码表单登录（用户自己在真实 Chrome 窗口登录，Sightline 只保存和复用会话态）。
- **不做**把 Cookie、LocalStorage 或自定义 Auth Header 写入项目目录、`manifest.json`、MCP 返回值或离线 HTML 报告（严格防凭证泄露）。
- **不做**GitHub Actions PR 评论机器人或 Tauri 2 桌面端（归属后续独立迭代）。
- **反目标**：不允许因新增规则或登录态逻辑破坏 v0.1 的零配置体验、拉高单页扫描耗时（仍保持 ~3s 量级）或把敏感 Header 泄漏给页面内的第三方域名请求。

---

## 2. 约束条件（Constraints）

- **架构解耦不变**：`packages/probe` 保持零外部依赖纯 JS IIFE；`packages/board` 保持纯静态资源并通过 `BoardTransport` 通信；所有新增能力不破坏 v0.2+ 封装 Tauri 2 的边界。
- **向后兼容**：现有 CLI 用法（`sightline <url>`）、现有 4 个 MCP 工具（`audit_url` / `get_finding_image` / `compare_audits` / `list_runs`）及已有 `~/.cache/sightline/runs/` 中的旧 `manifest.json` 必须完全兼容。
- **隐私与安全**：
  - 登录态文件只保存在用户本机私有目录 `~/.cache/sightline/auth/`（目录权限 `0700`，文件权限 `0600`），绝不落盘到工作区。
  - **路径隔离边界（盲审加固）**：仅限本机终端 CLI `--auth <path>` 允许加载外部任意 `.json` 路径（且 `manifest.json` 仅记录脱敏后的文件名，不记完整路径）；活画板 HTTP API（`POST /api/runs` / `POST /api/batches`）、MCP 工具（`audit_url` / `audit_routes`）与项目配置文件 `sightline.config.json` **仅接受 `"auto" | "none"` 或严格校验的命名 profile**（仅允许 `SAFE_ID_RE`，固定解析自 `~/.cache/sightline/auth/<name>.json`），彻底杜绝本地文件探测与提示词注入读文件风险。
  - 自定义请求头（`--header`）仅注入与主目标 **同源（same-origin）** 的请求（批量模式下仅匹配 `baseUrl` 的 Origin），绝不透传给第三方脚本/CDN/分析域名或跨 Origin 路由。
  - 活画板仍仅绑定 `127.0.0.1` + 随机 Session Token + 严格 `Host` / `Origin` 校验。

---

## 3. 备选方案与已定路线（Approaches）

在规划下一阶段产品能力时，对比了 3 条路线：
1. **方案 A（已选定）**：真实业务应用刚需套件——本地登录态 `storageState` + 多路由批量扫描 + 外部 10 站误报压测。优先解决日常 Codex / Antigravity 开发业务前端时的真实阻塞点，同时用现代框架真实站点把探针可靠性打牢。
2. **方案 B**：GitHub Action (`action.yml`) + PR 评论机器人。利于 GitHub 生态接入，但无法解决本地登录后页面扫描与多路由日常开发痛点，延后到下一阶段。
3. **方案 C**：交互态流程与 CLS / 触控热区新规则。规则扩充在外部站点误报未完全打透前风险偏高，延后到探针底座进一步夯实后。

### 关键实现决策（设计提案，待确认）

#### 决策 1：登录态默认匹配策略
- **提案（推荐）**：**按 Origin 自动匹配 + 显式覆盖**。
  - `sightline auth <url> [--name <profile>]` 默认用规范化后的 `host-port`（如 `localhost-3000`、`app.example.com`）作为 profile 名保存。
  - 后续 CLI / 活画板 / MCP 扫描该 Origin 时，若存在对应 profile 则**默认自动加载**（无需每次传路径，Codex/Antigravity 也能零配置扫后台）；传 `--no-auth`（MCP `authProfile: "none"`）强制匿名，传 `--auth <name|path>` 切换指定角色（如 `admin`）或外部 Playwright `storageState.json`。
- **取舍**：自动匹配让 MCP 体验最丝滑；若用户想看未登录态落地页，显式带 `--no-auth` 或在画板切换即可。

#### 决策 2：多路由批量数据模型
- **提案（推荐）**：**复用单 `AuditRun` + 轻量 `BatchRun` 索引**。
  - 每个路由仍产出标准 `AuditRun`（带可选字段 `batchId`、`routePath`、`routeLabel`、`authProfile`、`authRedirectDetected`），同时在 `~/.cache/sightline/batches/<batchId>.json` 写入整批摘要索引。
  - 理由：单页的 Inspect 1:1、Before/After 滑块、X 对比图 PNG 导出、单页 HTML 导出、`compare_audits` 与 `get_finding_image` **零改造成本全部复用**；同时活画板加载 `?batch=<batchId>` 或某个含 `batchId` 的 `runId` 时，在顶栏下方展示一行 **Batch Route Strip** 供一键切路由。
  - 同步调整 `RunStore` 滚动清理策略：保留上限从 `20` 提升至 `60` 次，且清理时按整批感知，避免同一批次的前几个路由被截断删除。

---

## 4. 详细设计

### 4.1 本地登录态捕获与安全注入

#### CLI 命令
- `sightline auth <url> [--name <profile>]`
  - 以有头模式（`headless: false`）启动本机 Chrome 并打开 `<url>`。
  - 终端提示用户在浏览器中完成登录，回到终端按 `Enter` 保存（或关闭窗口取消）；也可设 `--timeout <sec>` 防挂死。
  - 保存 `context.storageState()` 到 `~/.cache/sightline/auth/<profile>.json`（`0600`），打印生效域名、Cookie 数量与 LocalStorage Origin 数量（不打印任何值）。
- `sightline auth list`：列出本机已保存的 profile 名称、保存时间与涵盖域名。
- `sightline auth clear <profile|--all>`：删除指定或全部本地登录态文件。

#### 扫描时加载与登录失效探测
- `RunAuditOptions` 新增：
  - `auth?: string | "auto" | "none"`（默认 `"auto"`：按目标 URL 的 `host-port` 自动查找 `~/.cache/sightline/auth/<host-port>.json`，找不到则静默匿名；传命名 profile 则查 `~/.cache/sightline/auth/<name>.json`；传以 `.json` 结尾或含路径分隔符的字符串则按文件路径加载并校验存在）。
  - `headers?: Record<string, string>`（CLI 支持多次 `--header "Name: Value"`，解析后通过 Playwright `context.route("**/*", ...)` 仅对 `new URL(req.url()).origin === targetOrigin` 的请求附加 Header，第三方请求完全不透传）。
- **登录态失效探测与隔离策略（`authRedirectDetected`，盲审细化）**：
  - 当本次扫描加载了 `authProfile` 时，记录请求前路径与 `page.goto()` 完成后的 `page.url()`。
  - 若原始路径并非登录页（非 `/login`、`/signin`、`/auth`），但最终跳转到了常见登录路径（`/login`、`/signin`、`/sign-in`、`/auth/login` 或带 `redirect=`/`callbackUrl=` 的认证页），触发以下确定性行为：
    1. 保留视口截屏（方便用户在画板一眼确认已跳登录页），但**跳过 DOM/焦点/运行时缺陷采集**（`findings: []`，视口状态记 `auth-expired`，`AuditRun` 标记 `authRedirectDetected: true` 与 `finalUrl`），避免把 `/login` 页面问题错算到 `/dashboard` 头上或误导 Agent 瞎改业务代码；
    2. **不参与 `comparedToPrevious`**：既不与上一次有效扫描做 diff，在 `RunStore.listRuns()` 查找历史基线时也跳过 `authRedirectDetected: true` 的记录，防止污染重登后的对比基线；
    3. **批量模式不中断公开路由**：单个受保护路由会话过期时，仅对该路由快速跳过缺陷采集并标红提示，不熔断后续路由（确保同批后面的公开页如 `/`、`/pricing` 仍能正常扫完）。

### 4.2 多路由批量扫描（CLI + Config + Board + MCP）

#### 入口与配置
1. **CLI 快捷参数**：`sightline http://localhost:3000 --routes /,/pricing,/dashboard`（逗号分隔，自动与 `baseUrl` 拼接；也支持完整 URL 列表用于多子域场景，此时 `auth: "auto"` 按每条路由自身 Origin 独立匹配 profile，但 `--header` 严格仅匹配 `baseUrl` Origin 绝不跨源透传）。
2. **项目配置文件**：`sightline batch [--config sightline.config.json]`（未传 `--config` 时默认读取当前目录 `./sightline.config.json`）。
   ```json
   {
     "baseUrl": "http://localhost:3000",
     "auth": "auto",
     "ignoreThirdPartyErrors": true,
     "routes": [
       "/",
       "/pricing",
       { "path": "/dashboard", "label": "Dashboard", "steps": [{ "action": "waitFor", "ms": 400 }] }
     ]
   }
   ```
3. **浏览器进程复用**：
   - 将 `runner.ts` 中启动/关闭 Chrome 的逻辑抽为可选传入外部 `Browser` 实例；
   - `runBatchAudit()` 启动 **1 个 Chrome 进程**，按顺序对每条路由跑 4 视口并发验收，全部完成后统一关闭浏览器；
   - 自动记录与上一次同路由 `url` 的 `comparedToPrevious`，汇总整批 `totalRoutes`、`cleanRoutes`、`totalFindings`、`critical`、`warning`、`regressions`。

#### 活画板交互（`packages/board`）
- 新增 API：
  - `GET /api/batches/:batchId`：返回 `BatchRun` 不可变快照摘要及各路由状态。
  - `POST /api/batches`：按给定 `baseUrl`、`routes`、`authProfile` 触发整批重扫并生成新的不可变 `BatchRun`（同源 + Token 校验）。
  - `GET /api/auth`：返回本机可用 profile 名列表（仅名称与域名，无敏感值）。
  - `POST /api/runs`：新增可选 `authProfile` 字段（仅限 `"auto" | "none"` 或命名 profile），支持在画板重扫单页时选择登录态。
- UI 增量（保持现有高密度控制台视觉语言）：
  - 当当前 `run` 属于某个 `batchId` 时，在顶栏下方显示 **Batch Route Strip**：展示批次汇总（如 `3/4 routes clean · 2 critical`）、每个路由的可点击胶囊（含路由名、缺陷数红/黄/绿点或 `auth` 过期标记），以及一个轻量 **Rescan Batch** 按钮；
  - 处于 Batch 视图时点击顶栏 `Rescan` 只重扫当前单页并生成新的 `AuditRun`（落盘 `BatchRun` 保持不可变，但前端内存里就地把当前路由胶囊刷新到新 `runId` 以便立刻看 Before/After，不丢失路由条）；点击 **Rescan Batch** 则重新扫完整个批次；
  - 若 `run.authProfile` 存在，在检查器元信息行显示小徽标 `auth: <profile>`；若 `authRedirectDetected === true`，在舞台顶部显示琥珀色提醒横幅「Session may have expired — redirected to `<finalUrl>`」。

#### MCP 工具扩展（`packages/cli/src/mcp.ts`）
- `audit_url`：向后兼容新增可选参数 `authProfile`（默认 `"auto"`，仅限 `"auto" | "none"` 或命名 profile）和 `ignoreThirdPartyErrors`（三端统一默认值：**本地回环 `localhost` / `127.0.0.1` / `::1` / `*.local` 默认 `false`** 以保留前后端分端口本地 API 报错；**外部公网站点默认 `true`** 自动过滤第三方资源噪点；CLI 同步提供 `--ignore-third-party` / `--no-ignore-third-party` 覆盖）。
- 新增第 5 个工具 **`audit_routes`**：
  - 入参：`baseUrl`（必填）、`routes`（字符串或 `{ path, label?, steps? }` 数组，最多 20 条防止误爆上下文）、可选 `authProfile`、`viewports`、`ignoreThirdPartyErrors`、`openBoard`。
  - 返回紧凑 JSON：`batchId`、`boardUrl`（指向 `?batch=<batchId>`）、整批汇总，以及每条路由的 `runId`、`routePath`、`summary`、`comparedToPrevious`、`authRedirectDetected` 和精简 `findings`（单批总条数封顶并标注可通过 `get_finding_image` / `compare_audits` 下钻）。

### 4.3 外部 10+ 真实站点误报压测与探针硬化

- 新增可独立运行的基准脚本 `scripts/benchmark-real-sites.mjs`（不放入默认 CI 单元测试，避免外网抖动）：
  - 目标覆盖 10 类典型现代前端栈真实页面（Tailwind v4、Shadcn UI、Next.js、Vite/VitePress、Astro、文档站、营销页、极简文本页等，如 `ui.shadcn.com`、`tailwindcss.com`、`vite.dev`、`nextjs.org`、`astro.build`、`playwright.dev`、`docs.github.com`、`developer.mozilla.org`、`stripe.com`、`news.ycombinator.com`，并内置备选列表确保实测至少跑满 10 个可达真实站）。
  - 重点排查并系统性加固以下现代 Web 高频误报源：
    1. **现代 CSS 颜色空间**：Chrome 对 Tailwind v4 等框架的 `getComputedStyle().color` 返回 `oklch(...)` / `oklab(...)` / `color(srgb ...)` / `color-mix(...)`，需在 `packages/probe/src/color.ts`（或借助浏览器离屏 Canvas 1×1 像素采样回退，保持零外部依赖）准确换算为 sRGB，既不误报也不漏报。
    2. **无障碍视觉隐藏元素（`sr-only`）**：Tailwind `sr-only`（`width: 1px; height: 1px; clip-path: inset(50%); clip: rect(0,0,0,0)`）与 Skip-to-Content 链接不能被误报为裁切或低对比度。
    3. **显式横向滚动容器**：带 `overflow-x: auto/scroll` 的代码框、表格、水平标签条/轮播（carousel）内的正常溢出项，不能误报为页面 `horizontal-overflow` 或 `clipped-or-out-of-bounds`。
    4. **第三方资源与 CORS 报错降噪**：`ignoreThirdPartyErrors` 在 CLI / 活画板 / MCP 三端统一默认规则（本地 `localhost`/`127.0.0.1`/`::1` 默认 `false` 不吞本地后端分端口报错；外部公网站点默认 `true`），开启时同步过滤非同源 `failed-request` **以及可归因于第三方源的 CORS / 网络拦截类 `console.error`**，同源报错始终保留。
    5. **实测过程中新暴露的其他真实误报**：逐条复核截图与 DOM，全部根治并在 `tests/` 中沉淀对应的离线 HTML 回归用例，同时确保 5 类真实缺陷检出率不退化（`fixtures/buggy-landing.html` 仍 100% 检出，`?fixed=1` 仍为 0）。

---

## 5. 留给实现者决定的事项（What's Left to the Builder）

- `auth` profile 名称的合法字符清洗算法与文件读写错误处理细节。
- `oklch()` / `oklab()` / `color(srgb ...)` 的具体纯 JS 转换实现与 Canvas 1×1 回退策略。
- `BatchRun` 磁盘索引的清理时机与 `RunStore` 保留数量上限细节（建议 ≥ 60）。
- `BoardTransport` 在 `packages/board/public/transport.js` 中为 `getBatch` / `listAuthProfiles` 新增的方法签名。
- 批量扫描 CLI 终端进度打印与汇总表格排版。
- `scripts/benchmark-real-sites.mjs` 的命令行筛选与 JSON/Markdown 报告输出格式。

---

## 6. 验收标准

1. `pnpm build && pnpm typecheck && pnpm test` 全绿，新增单元测试与真实 Chrome E2E 用例覆盖：
   - `storageState` 保存/自动匹配/指定 profile/`--no-auth`/登录重定向检测（`authRedirectDetected`）；
   - `--header` 同源注入且实测验证**绝不泄露到第三方 origin**；
   - 多路由批量扫描（CLI `--routes` + `sightline.config.json` + MCP `audit_routes`）单浏览器复用与活画板 Batch Route Strip 切换；
   - `oklch()` 现代颜色空间对比度解析、`sr-only` 与 `overflow-x: auto` 容器零误报回归。
2. 实跑 `scripts/benchmark-real-sites.mjs` 扫满 10 个外部真实网站并人工复核结果，系统性误报全部清零，误报率 < 5%。
3. 活画板自身升级后再次用 Sightline 自检（4 视口）保持 0 缺陷，且截屏人工视觉核验 Batch Route Strip 与登录态提示无截断、无遮挡。
