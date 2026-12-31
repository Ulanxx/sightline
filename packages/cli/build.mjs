// 使用 esbuild 打包 CLI 入口与可编程模块，保留 playwright-core 为外部依赖
import { build } from "esbuild";
import { chmodSync, mkdirSync } from "node:fs";

mkdirSync("dist", { recursive: true });

await build({
  entryPoints: ["src/bin.ts", "src/index.ts"],
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
  outdir: "dist",
  external: ["playwright-core"],
  banner: {
    js: "#!/usr/bin/env node\n",
  },
});

chmodSync("dist/bin.js", 0o755);
