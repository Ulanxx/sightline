# 多视口视觉与交互验收仪（工作名：Sightline）— 设计文档

- **日期**：2026-12-31
- **状态**：盲审修订完毕，待需求方最终拍板
- **体量定级**：独立新项目（Standalone Project）
- **说明**：「Sightline」仅为本文档工作名，正式英文品牌名需在发版前查重 npm、GitHub 与域名。

---

## 1. 背景与核心动机（Intent & Why）

随着 Codex / Claude Code 在 2026 年底变得极少写出低级语法错误或单测失败，前端研发的新高频瓶颈已经从「代码跑不起来」转移到「**单测全绿，但 UI 细节频繁翻车**」：移动端横向溢出、暗黑模式文字与背景融在一起、窄屏下按钮被遮挡或裁切、弹窗焦点丢失、裂图与控制台静默报错。

开发者自己就是第一号高频受众（例如在 `zmzai-tome/scripts/` 中不得不手写 `visual-audit.mjs`、`smoke-interaction.mjs` 等 20 余个定制脚本来覆盖多分辨率和亮/暗模式）。市面上虽已有 Polypane（验证了前端/独立开发者愿为多视口视觉检查付费）、OverlayQA（浏览器插件）和重型云端视觉回归平台（Percy/Chromatic），但缺少一款**零配置、零误报、专为 Coding Agent（Codex / Claude Code / Cursor）闭环设计的本地视觉验收仪**。

**产品核心闭环**：
1. 开发者或 Codex 指向任意 `http://localhost:*`（或公开 URL）；
2. 5–10 秒内并发完成多视口 × 亮/暗扫描，用精准红框标出 100% 实锤的几何/视觉/运行时硬伤；
3. 通过 MCP 把带红框裁剪图、精确 selector 与实测数值喂回 Codex 修复，修完复测，在本地高颜值画板上用 **Before / After 滑块** 验收全绿。

**分阶段商业路径**：
- **v0.1（验证期）**：极简 CLI + 自动弹出的本地多视口画板 + MCP stdio Server（`npx` 零门槛试用，验证真实抓 Bug 能力与 X 传播反馈）；
- **v0.2（变现期）**：验证跑热后，将完全解耦的**审计探针**与**画板 UI** 原样装进 **Tauri 2 macOS 原生应用**，走经过验证的独立开发神器模式（**$39–$49 一次性买断**）。

---

## 2. 目标、非目标与反目标（Goals / Non-Goals / Anti-Goals）

### Goals（v0.1 必须达成）
1. **零浏览器下载负担**：不内置 200MB Chromium，自动探测并复用用户本机已安装的 Chrome / Edge / Arc / Playwright 缓存 Chromium。
2. **默认零副作用巡检**：贴入任何开发服 `localhost` 或线上 URL，默认只做只读视觉与键盘 `Tab` 焦点探测（*架构裁定：v0.1 不包含鼠标 Hover 遍历，避免触发 Tooltip/下拉层制造遮挡误报并保住 `< 8 秒` 耗时预算*），绝不触发写操作或破坏业务数据。
3. **极低误报率的 5 类硬伤检测**：只报 100% 实锤的布局溢出、裁切/遮挡、严重对比度崩坏、裂图/报错、明显缺失焦点样式；拒绝主观审美建议。
4. **Codex / Claude Code 原生 MCP 闭环**：提供精简结构化的 `audit_url`、`compare_audits`、`list_runs` 与按需取图工具 `get_finding_image`，让 Agent 即使在严格工作区沙箱内也能自主「扫 → 按需看局部红框图 → 修 → 复测并验证无新回归」。
5. **高审美本地活画板**：扫描后自动打开本地网页画板，支持多视口红框视图、页内修改 URL 与一键「重新扫描」、缺陷详情、一键 `Copy Fix Prompt` 与 **Before / After 对比滑块**。
6. **面向 Tauri 2 的三层解耦架构**：浏览器探针与画板前端完全独立于 Node/Playwright 调度壳，保证二期切入桌面买断版时核心代码零重写。

### Non-Goals（v0.1 明确不做）
- 不做自主乱点探索爬虫（不自动遍历点击业务按钮/提交表单）。
- 不做 Lighthouse 式综合评分（SEO、包体压缩、HTTP 缓存、图片格式建议等一律不报）。
- 不做云端服务、账号登录、团队权限、在线存储或支付系统。
- 不在 v0.1 打包签名 Tauri 2 桌面安装包（验证达标后再启动 v0.2）。
- 不内置大模型推理调用（所有缺陷检测在 v0.1 均由确定性规则完成，零 API 费用；修复由用户自己的 Codex/Claude Code 通过 MCP 完成）。

### Anti-Goals（哪怕跑通也算失败的情况）
- **告警噪音泛滥**：正常设计（如带省略号的合法截断、横向可滚表格、渐变背景上的文字、刻意做暗的次要辅助线）被大面积误报，导致用户失去信任。
- **冷启动门槛过高**：需要写配置文件、装额外浏览器或启动数据库才能跑出第一张报告。
- **MCP 输出撑爆上下文**：把整页 DOM 或巨型 Base64 全塞进 tool 返回值，导致 Codex 注意力被污染或 token 激增。
- **画板观感像简陋测试报表**：视觉质感粗糙将直接毁掉 X 上 15 秒演示的传播力与未来 $39 买断意愿。

---

## 3. 约束条件（Constraints）

- **纯本地、零遥测**：所有页面内容、DOM 结构与截图均只留在用户本机，不上传任何外部服务器。
- **可复用既有经验**：浏览器路径探测与字体加载防卡死超时机制，直接参考 `zmzai-tome/scripts/ui-harness.mjs` 的成熟实践。
- **双语边界**：代码注释与内部文档使用简体中文；对外产品界面与 CLI 输出默认英文（面向海外 X 开发者），并支持一键切换简体中文。
- **单兵节奏约束**：v0.1 需在约 1 周核心开发时间内可针对真实项目（`zmzai-tome`、`memory`、`blog` 本地 dev 服务）跑通完整闭环。

---

## 4. 技术路线对比与选型（Approaches）

在立项阶段评估了以下实现路线（已排除体积过重的 Electron 内置 Chromium 方案及维护成本高的 Rust+Node 双运行时混搭方案）：

| 方案 | 核心架构 | 优势 | 代价与取舍 |
| --- | --- | --- | --- |
| **方案 1（已选定）**：TypeScript + `playwright-core`（复用本机 Chrome）+ 解耦 JS 探针 + 静态画板 | Node/TS 调度层通过 `playwright-core` 调用系统已装 Chrome；纯 JS 探针注入页面；独立静态前端渲染画板；同包提供 CLI 与 MCP stdio | 2–3 天即可产出真实可用版；直接复用 Playwright 成熟的视口仿真、亮暗媒体查询、网络监听与等待策略；`npx` 零阻力分发最利于 X 验证；探针与画板 100% 语言无关 | 非单二进制，需用户本机具备 Node 环境；v0.2 打包独立 Tauri 2 Mac App 时需将薄控制壳迁为 Rust CDP（或以 sidecar 打包） |
| **方案 2**：纯 Rust 单二进制（直连本机 Chrome CDP）+ 内嵌画板 | Rust 自行拉起本机 Chrome `--headless=new` 并通过 ~8 个 CDP 命令驱动；复用 `zheye-cli` MCP 骨架；静态画板 `include_dir!` 内嵌 | ~8MB 零依赖单二进制、极客传播光环强；v0.2 进 Tauri 2 零迁移 | 首版需多花约 2 天打磨 CDP 页面稳定等待、跨平台 Chrome 发现及可选动作回放；前期分发不如 `npx` 轻 |

**选型结论**：选定 **方案 1**。原因在于当前最高优先级是**最快跑出真实项目扫描结果并在 X 上验证付费意愿**，同时通过把「纯 JS 审计探针」与「静态画板 UI」彻底解耦，确保 v0.2 切换至 Tauri 2 桌面买断版时 90% 的核心产品逻辑无需重写。

---

## 5. 产品与系统设计（What's Decided）

### 5.1 三层解耦架构

```text
┌─────────────────────────────────────────────────────────────┐
│  packages/cli (薄 TS 调度壳 · v0.2 可替换为 Rust/Tauri 壳)   │
│   • CLI: sightline <url> / sightline mcp / sightline open   │
│   • Browser Runner: playwright-core + 本机 Chrome 自动探测   │
│   • Run Queue: 协调画板重扫与 MCP 并发调用的轻量任务锁/队列   │
│   • Run Store: 本地落盘 manifest.json + 整页图 + 红框裁剪图  │
│   • Local Server: 本地 HTTP（静态资产 + 受保护的扫描 API）   │
│   • MCP stdio Server: audit_url / get_finding_image /       │
│                       compare_audits / list_runs            │
└───────────────┬───────────────────────────────┬─────────────┘
                │ 注入执行                       │ BoardTransport 接口
                ▼                               ▼ (HTTP / Tauri invoke)
┌──────────────────────────────┐  ┌───────────────────────────┐
│ packages/probe (纯 JS 探针)   │  │ packages/board (静态画板)  │
│ • 零外部依赖 IIFE             │  │ • 消费标准 manifest.json   │
│ • 产出标准 Finding[] JSON     │  │ • 多视口红框视图 + 页内重扫 │
│ • 未来 Rust CDP 原样复用      │  │ • Before/After 对比滑块    │
└──────────────────────────────┘  │ • Copy Fix Prompt         │
                                  │ • 未来直塞 Tauri WebView   │
                                  └───────────────────────────┘
```

**解耦边界与本地安全约束（已拍板：活画板 1B）**：
- `packages/board` 依然编译为纯静态前端产物，所有读写交互（读历史 Run、发起新扫描/重扫、订阅扫描进度）统一走内部 `BoardTransport` 抽象接口——v0.1 实现为本地 HTTP Client，v0.2 进 Tauri 2 时直接替换为 `invoke()`，画板 UI 零重写。
- 本地写接口（`POST /api/runs` 触发扫描）必须同时校验：**绑定 `127.0.0.1` + 启动时生成的随机 session token（通过初始打开的 URL fragment/header 注入，不落盘日志）+ 严格校验 `Origin`/`Host` 仅允许当前本地端口**，防止用户浏览外部网页时被恶意跨站 POST 驱动本机 Chrome 探测内网。
- 画板触发「重新扫描」默认继承当前 Run 的 `viewports` 与 `steps` 配置（修改 URL 时重置 `steps`），并通过单机并发队列与 MCP 的 `audit_url` 协调，避免同时拉起过多 Chrome 实例。

### 5.2 默认扫描矩阵、暗黑模式策略与可选动作

- **默认 4 组视口 × 主题（并发执行，目标总耗时 < 8 秒）** *(默认建议，可由参数覆盖)*：
  1. `desktop-light`：`1440×900` · `light`
  2. `desktop-dark`：`1440×900` · `dark`
  3. `narrow-light`：`900×600` · `light`
  4. `mobile-light`：`390×844` · `light`（`isMobile: true`, `hasTouch: true`）
- **暗黑模式安全两段触发（已拍板：3B）**：
  1. 首先通过 Playwright `colorScheme: 'dark'`（`prefers-color-scheme: dark`）渲染 `desktop-dark`；
  2. 若渲染后页面根部有效视觉背景/前景色与 `desktop-light` 完全一致，则检查已加载样式表（同源 `document.styleSheets` 规则文本，跳过跨域不可读表）是否显式定义了 `.dark` 或 `[data-theme="dark"]` 样式规则——**仅在确认站点显式声明了该暗黑样式时**，安全切上对应 class/attribute 并等待一帧重绘后重新采样；
  3. 若两步之后页面仍与亮色完全一致，则把 `desktop-dark` 标记为 `status: "single-theme"`（未检测到暗黑模式），**自动去重且不重复上报亮色缺陷**，彻底杜绝强行加 `.dark` 制造假对比度告警。
- **可选轻量动作（`--steps`）**：默认空（100% 零副作用只读）。当需要检查弹窗、抽屉、切换后的 Tab 或简单登录态时，允许用户传入轻量有序动作数组（仅支持 `click`、`fill`、`press`、`waitFor` 四类原语），在每个视口加载完成后执行动作，再运行同一套探针与截屏。

### 5.3 五类零误报硬伤检查规则与扫描范围（Probe Spec）

**扫描范围与坐标系契约（已拍板：2B）**：
- 每个视口截取**整页 PNG**（对 `h-screen` 内部滚动应用壳如 `zmzai-tome`，整页天然等价于全屏）；
- **静态硬伤全页扫描**：`horizontal-overflow`、`clipped-or-out-of-bounds`、`severe-contrast-break`、已加载 `broken-image`、请求与运行时报错均覆盖整页 DOM；
- **首屏限定动态探测**：依赖视口命中的 `elementFromPoint` 遮挡检测与会触发滚动的 `Tab` 键盘焦点检测**仅限首屏视口内元素**，且键盘 `Tab` 探针必须在完成整页截屏与几何坐标采样**之后**再执行（避免滚屏和焦点框污染截图）；
- **统一坐标系**：所有 `Finding.box` 统一输出相对文档左上角的 CSS 像素坐标（`x = rect.left + scrollX`, `y = rect.top + scrollY`, `w`, `h`），并附 `positionType: "normal" | "fixed" | "sticky"` 标记，供画板叠加红框与裁剪局部图时精确对齐（对 `fixed/sticky` 元素直接按首屏视口坐标落位，不因长页滚动错位）。
- **核心原则**：凡无法 100% 确定为真缺陷的边界情形，一律跳过不报。

每条缺陷均输出标准化结构：`{ id, rule, severity, viewport, scheme, selector, textSnippet, box: {x, y, w, h}, positionType, measured, summary, hint }`：

1. **`horizontal-overflow`（横向溢出 · 全页）**
   - 判定：`document.documentElement.scrollWidth > window.innerWidth + 1`。
   - 定位：找出所有 `getBoundingClientRect().right > window.innerWidth + 1` 且不在合法横滚容器（祖先具有 `overflow-x: auto|scroll` 且该祖先未撑出视口）内的可见叶子/组件元素，归并为最外层肇事元素，记录 `overflowPx`。
2. **`clipped-or-out-of-bounds`（裁切与越界 · 全页）**
   - 判定 A（容器裁切）：可见文本或按钮元素满足 `overflow-x/y: hidden|clip`，且 `scrollWidth > clientWidth + 2` 或 `scrollHeight > clientHeight + 2`；**明确排除**合法单行省略（`text-overflow: ellipsis` + `white-space: nowrap` 且具有 `title` / `aria-label` 或位于数据表单元格内）及主动可滚动区域。
   - 判定 B（交互越界）：可见可交互元素（`button`、`a[href]`、`input`、`select`、`textarea`、`[role="button"]`）的包围盒超出视口左右边界（`rect.right > innerWidth + 1` 或 `rect.left < -1`）。
3. **`obscured-or-overlapping`（遮挡与碰撞重叠）**
   - 判定 A（点不到 · 仅首屏）：对首屏可见且宽高 `>= 8px` 的可交互元素，取其视口内中心点调用 `document.elementFromPoint(cx, cy)`；若命中元素既非自身、也非其后代或将其直接包裹的 label/外层交互容器，则标为被遮挡（记录挡在上面的元素 selector）。
   - 判定 B（控件碰撞 · 全页）：两个非父子关系的可见可交互元素包围盒发生重叠，且重叠面积占较小元素面积 `> 25%`（跳过跨 `fixed/sticky` 浮层与底部正常文档流的误碰）。
4. **`severe-contrast-break`（亮/暗模式严重对比度崩坏 · 全页）**
   - 判定：对可见且含直接文本节点的非禁用元素，沿 DOM 向上递归合成真实背景色（正确混合 RGBA alpha 通道直至不透明底色或画布默认色）；若中途遇到 `background-image`（图片/渐变）或 `mix-blend-mode` 导致无法静态确定底色，**主动跳过不报**。
   - 阈值：仅当按 WCAG 2.1 算出的真实对比度 **`< 3.0`**（大号粗体/图标 `< 2.5`）时报错，明确过滤 `opacity < 0.5`、`disabled`、`aria-hidden="true"`、`sr-only` 及 placeholder 样式，彻底消除“4.45 vs 4.5”类噪音。
5. **`broken-asset-or-runtime`（资产断裂、运行时报错与首屏焦点缺失）**
   - `broken-image`：可见且已触发加载的 `<img>` 满足 `complete && naturalWidth === 0`（明确跳过 `loading="lazy"` 且尚未进入首屏的未触发图片，避免假裂图）；
   - `failed-request`：主文档或静态/接口请求返回 HTTP `>= 400` 或网络失败（支持可选忽略第三方统计/外链）；
   - `runtime-error`：捕获 `pageerror` 与 `console.error`；
   - `missing-focus-indicator`（仅首屏，于截屏后执行）：模拟按 `Tab` 遍历首屏前最多 12 个可聚焦控件，比对聚焦前后计算样式（`outline`、`box-shadow`、`border-color`、`background-color`）是否完全无变化；仅在焦点完全不可见时以 `warning` 级别报告。

### 5.4 MCP 工具契约（Codex / Claude Code 闭环）

通过 `sightline mcp` 暴露 **4 个极简 stdio MCP 工具**（*架构裁定：新增按需取图工具 `get_finding_image`，既不塞大图撑爆 `audit_url` 上下文，又彻底解决 Codex/Cursor 工作区沙箱无法读取 `~/.cache/` 外文件的痛点*）：

1. **`audit_url`**
   - 输入：`{ url: string, viewports?: ViewportPreset[], steps?: ActionStep[], openBoard?: boolean }`
   - 输出：`{ runId, url, timestamp, boardUrl, summary: { total, critical, warning, byViewport }, findings: FindingSummary[] }`
   - 说明：返回紧凑纯文本 JSON（绝不内联全页 Base64）。每条 `finding` 含精确 CSS selector、元素文本、坐标系 `box`、实测数值（如 `contrastRatio: 1.18`、`overflowPx: 48`）以及本机 `cropPath`；Agent 需要看图时再按 ID 调用 `get_finding_image`。
2. **`get_finding_image`** *(架构裁定新增)*
   - 输入：`{ runId: string, findingId: string }`
   - 输出：MCP 原生 `ImageContent`（仅返回该缺陷带红框标注的局部裁剪 PNG，约 15–40KB）+ 一行文字定位摘要。确保沙箱受限的 Codex / Cursor / Claude 宿主都能直接看到缺陷画面。
3. **`compare_audits`**
   - 输入：`{ beforeRunId: string, afterRunId: string }`
   - 输出：`{ fixed: Finding[], remaining: Finding[], regressions: Finding[], compareBoardUrl }`
   - 说明：按 `(viewport, scheme, rule, normalizedSelector)` 对齐前后两次扫描，清晰标出修掉了哪些、剩下哪些，以及是否引入了新的视觉回归（四格回归拦截思维）。
4. **`list_runs`**
   - 输入：`{ url?: string, limit?: number }`
   - 输出：最近扫描历史摘要（含 `runId`、`url`、`timestamp`、缺陷总数与 `boardUrl`）。

### 5.5 本地多视口活画板设计（Board UX）

画板采用高对比精密仪器美学（克制、零花哨渐变，优先让被测页面和红框成为视觉主角）：
- **顶栏**：被测 URL 输入框 +「重新扫描」按钮（带实时进度指示）+ 历史 Run 选择器 +「Before / After 对比模式」开关 + 中/英切换。
- **主视图（双模式）**：
  - **多视口画格模式**：一屏铺开 4 块视口画格，每块顶部标明分辨率、主题状态（含 `Single-theme` 去重标记）与红/绿缺陷计数；图上按真实文档坐标叠加编号红框，点击任意视口可放大至 1:1 审阅；
  - **Before / After 对比模式**：选中前后两次 Run 后，在同一视口上提供可拖拽中线滑块，直观展示修复前红框与修复后全绿的对比（也是 X 15 秒演示视频的核心镜头）。
- **右侧缺陷面板**：
  - 按 `critical` / `warning` 分组；点击任意条目，左侧自动定位并高亮对应视口与红框；
  - 展开显示精确 selector、实测值与修复提示，提供单条或全部一键 **「Copy Fix Prompt」**（格式化为 Codex / Claude Code 可直接执行的精简修改指令）。

### 5.6 本地数据存储与生命周期

- 扫描产物默认存放在系统临时/用户缓存目录（如 `~/.cache/sightline/runs/<runId>/`，可通过 `--out` 覆盖），包含 `manifest.json`、各视口整页 PNG 及红框局部裁剪 PNG。
- 自动滚动清理：默认仅保留最近 20 次运行记录，避免占满磁盘。
- 运行 `sightline <url>` 扫完后，在 `127.0.0.1` 随机空闲端口启动本地 HTTP 服务（承载静态画板与带 token 保护的扫描 API）并自动打开系统默认浏览器（CLI 支持 `--no-open` / `--json` 供脚本或 CI 使用）。

---

## 6. 留给实现者决定的事项（What's Left to the Builder）

以下工程细节无需回到需求方反复确认，由实现者在计划与编码阶段合理定夺：
- 仓库目录结构、monorepo 工具（pnpm workspace）与打包器选型（`tsup` / `esbuild` / `vite`）。
- `packages/board` 的具体前端技术选型（轻量 Vite + React/Preact 或原生 TS/CSS），只需满足产出纯静态目录且零后端强耦合。
- 各操作系统（macOS / Windows / Linux）系统已装 Chrome / Edge / Arc / Playwright 缓存路径的完整探测优先级与缺失时的安装引导文案。
- 局部红框裁剪图的具体绘制方式（如 Playwright `screenshot({ clip })` 配合轻量图片/SVG 叠加或前端 Canvas 渲染红框）。
- 本地画板 HTTP 服务的驻留与退出策略（例如前台运行按 `Ctrl+C` 退出，以及在 MCP 模式下按需复用同一只读静态端口）。
- 稳定的 CSS selector 生成算法（优先 `data-testid` / `id` / 语义标签 + 文本，避免脆弱的深层 `nth-child` 链）。

---

## 7. 两周验证路径与进入 v0.2（Tauri 2 买断版）门槛

- **第 1 周**：完成 `probe` + `cli/mcp` + `board` 首版；拿本机 `zmzai-tome`、`memory`、`blog` 及 10 个外部公开/Vibe-Coded 站点实测，人工复核并把误报率压到 **< 10%**。
- **第 2 周**：录制 15–20 秒 X 核心演示（Codex 调 MCP `audit_url` 抓出 4 处红框 → 自动修完 → 拖动 Before/After 滑块全绿），发布免费 `npx` 试跑并挂出 **macOS 原生买断版（$39）Waitlist**。
- **进入 Tauri 2 买断版开发的硬门槛**：至少 **5 位陌生开发者**用它扫了自己的 `localhost` 项目并反馈抓到了真实 UI 问题，且 Waitlist / 明确付费意向达到 **20+ 人**。若误报难控或无人主动二次运行，则保留为内部自用质检工具，不投入桌面商业版开发。
