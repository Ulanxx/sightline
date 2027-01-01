// 浏览器注入入口（同时支持 addInitScript 闭环作用域与全局脚本，稳定穿透严格 CSP）
import { detectDarkStylesheetHooks, runDomProbe } from "./probe";
import { buildStableSelector } from "./selector";

const api = { runDomProbe, detectDarkStylesheetHooks, buildStableSelector };
(globalThis as unknown as { __SIGHTLINE_PROBE__: typeof api }).__SIGHTLINE_PROBE__ = api;

export { runDomProbe, detectDarkStylesheetHooks, buildStableSelector };
