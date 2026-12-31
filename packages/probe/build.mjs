// 将纯浏览器探针打包为独立零依赖 IIFE（供 Playwright 或未来 Rust CDP 直接注入执行）
import { build } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";

mkdirSync("dist", { recursive: true });

// 1. 编译浏览器内执行的零依赖 IIFE
await build({
  entryPoints: ["src/browser-entry.ts"],
  bundle: true,
  format: "iife",
  globalName: "__SIGHTLINE_PROBE__",
  target: "es2020",
  minify: false,
  outfile: "dist/probe.iife.js",
});

// 2. 生成内联源码字符串导出，方便 Node / 未来 Rust 零 IO 读取
const iifeSource = readFileSync("dist/probe.iife.js", "utf8");
writeFileSync(
  "src/generated-iife.ts",
  `// 由 build.mjs 自动生成，请勿手动编辑\nexport const PROBE_IIFE_SOURCE = ${JSON.stringify(iifeSource)};\n`,
);

// 3. 编译供 Node 侧导入的纯函数与类型模块
await build({
  entryPoints: ["src/index.ts"],
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2022",
  outfile: "dist/index.js",
});

execSync("npx tsc --emitDeclarationOnly", { stdio: "inherit" });
