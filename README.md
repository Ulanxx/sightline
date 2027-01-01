# Sightline

[![Sightline CI](https://github.com/Ulanxx/sightline/actions/workflows/ci.yml/badge.svg)](https://github.com/Ulanxx/sightline/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-16a34a.svg)](package.json)

[简体中文](README.zh-CN.md) · [Design Spec](docs/superpowers/specs/2026-12-31-visual-qa-radar-design.md) · [License](LICENSE)

**Zero-noise, multi-viewport visual QA instrument & MCP server for Coding Agents (Codex, Antigravity, Claude Code, Cursor).**

Sightline reuses your locally installed Chrome (no 200 MB browser download), concurrently audits **4 viewports × Light/Dark themes** in ~3 seconds, draws exact red-box overlays on real visual and interaction defects, and closes the fix-and-verify loop through an interactive local board and 4 stdio MCP tools.

![Sightline Before/After X Card](docs/images/x-card-export.png)

## Why Sightline

Coding Agents write clean components fast, yet still ship subtle layout breaks across viewports and themes:

- **Mobile horizontal overflow** that only shows up at 390px
- **Narrow-viewport button/label clipping** around 768px
- **Obscured interactive controls** hidden behind sticky headers or overlapping badges
- **Severe dark-mode contrast failures** (e.g., dark text on dark surfaces)
- **Broken images, failed asset requests, console errors, and missing keyboard focus rings**

Instead of dumping a blurry full-page screenshot into an LLM and hoping it spots a 12px clip, Sightline measures the live DOM and computed styles with strict anti-false-positive guards, returns compact structured JSON + on-demand cropped red-box PNGs, and lets you inspect Before/After diffs side by side.

## Live Visual Board

| 4-Up Multi-Viewport Grid | Before / After Slider & Regression Diff |
| --- | --- |
| ![4-Up Grid](docs/images/board-grid.png) | ![Before/After Compare](docs/images/board-compare.png) |

- **3 interactive views**: 4-Up Grid, 1:1 Inspect (Fit/100% zoom, toggleable red boxes, live coordinate HUD, crop lightbox), and Before/After drag slider with clickable `Fixed` / `Remaining` / `Regressions` list.
- **One-click exports**: Export a **1600×900 Before/After PNG card** directly from the board, or export a **standalone single-file offline HTML report** (embedded screenshots + overlays) for GitHub PRs.
- **Local dev port discovery**: Automatically detects running local dev servers so you can click and audit without copying URLs.
- **Strict local security**: Bound to `127.0.0.1` with a random session token and same-origin CSRF checks.

![1:1 Inspect View](docs/images/board-inspect.png)

## High-Confidence Rules (Engineered for Zero Noise)

1. **`horizontal-overflow`** — Catches real page/element horizontal overflow (including mobile zoom-out traps) while deduplicating sibling noise.
2. **`clipped-or-out-of-bounds`** — Detects text/controls clipped by ancestors, while respecting intentional `text-overflow: ellipsis` (`truncate`), `-webkit-line-clamp`, and `h-screen` scrollable containers.
3. **`obscured-or-overlapping`** — Samples `elementFromPoint` across first-screen interactive controls to find real click/tap blockers.
4. **`severe-contrast-break`** — Two-stage dark-mode activation (`prefers-color-scheme: dark` first, then verified stylesheet root `.dark` / `[data-theme="dark"]` with canvas luminance rollback so `.dark` utility buttons never trigger false dark mode; excludes `background-clip: text` gradients and ancestor-faded text).
5. **`broken-image` / `console-error` / `page-error` / `failed-request`** — Flags visible broken images (ignoring hidden modal placeholders and below-the-fold lazy images) and runtime errors.
6. **`missing-focus-indicator`** — Post-screenshot keyboard `Tab` probe across first-screen interactive elements to catch stripped focus outlines.

## Quickstart

Requires **Node.js 20+**, **pnpm**, and a local Chromium-based browser (Chrome, Edge, Arc, Brave, or Playwright Chromium).

```sh
pnpm install
pnpm build
pnpm test
```

### 1. Try the built-in Before / After playground

```sh
pnpm playground
```

This starts a local fixture page with 5 realistic visual bugs alongside its fixed version (`?fixed=1`), audits both, and opens the live board directly in Before/After compare mode.

### 2. Audit any local or public URL

```sh
# Audit and open the live board
node packages/cli/dist/bin.js http://localhost:3000

# Headless JSON output (CI / scripts)
node packages/cli/dist/bin.js http://localhost:3000 --no-open --json

# Export a standalone offline HTML report with embedded screenshots
node packages/cli/dist/bin.js http://localhost:3000 --no-open --export report.html

# Check browser detection & print ready-to-paste MCP configs
node packages/cli/dist/bin.js doctor
```

## Connect to Coding Agents (MCP stdio)

Run `node packages/cli/dist/bin.js doctor` to print exact paths (using your absolute Node binary so macOS desktop apps with nvm/Homebrew work out of the box).

### Codex (`~/.codex/config.toml`)

```sh
codex mcp add sightline -- "$(which node)" "$(pwd)/packages/cli/dist/bin.js" mcp
```

### Antigravity / Claude Code / Cursor (`mcp_config.json`)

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

### Exposed MCP Tools

- `audit_url` — Runs a multi-viewport audit and returns compact structured findings, coordinates, and automatic `comparedToPrevious` deltas (`fixed` / `remaining` / `regressions`).
- `get_finding_image` — Returns the cropped red-box PNG for one specific finding as native MCP `ImageContent` (15–40 KB), working cleanly even inside sandboxed agents.
- `compare_audits` — Compares `beforeRunId` and `afterRunId` to verify fixes and detect regressions.
- `list_runs` — Lists recent local audit runs.

## Architecture

Sightline is intentionally decoupled into three layers so the probe and board can be wrapped into a native desktop shell without rewrites:

- `packages/probe` — Zero-dependency pure JS browser probe compiled to a standalone IIFE + pure WCAG color math.
- `packages/board` — Static multi-viewport live board UI behind a clean `BoardTransport` interface.
- `packages/cli` — Thin TypeScript runner (`playwright-core` using local Chrome), run store, local HTTP server, standalone HTML exporter, CLI, and stdio MCP server.

## License

Licensed under the [Apache License 2.0](LICENSE).
