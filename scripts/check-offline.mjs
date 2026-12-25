/** 断网验证:用无头 Chrome 打开 dist/index.html,确认单文件自足、每个工具都能渲染、引擎自检全部通过。
 *  用法:npm run build && npm run check:offline(找不到 Chrome 时用环境变量 CHROME 指定路径) */
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
/** 机器很忙时无头 Chrome 偶尔在退出阶段自己崩掉,重开一次;页面内容的检查不受影响 */
const run = (...args) => exec(...args).catch(() => exec(...args));
const file = resolve(process.argv[2] ?? "dist/index.html");
const fail = (msg) => { console.error(`✗ ${msg}`); process.exit(1); };
if (!existsSync(file)) fail(`没有 ${file},先跑 npm run build`);

const html = readFileSync(file, "utf8");
const external = html.match(/<(?:script|link|img|iframe|source)\b[^>]*\b(?:src|href)=["'](?!data:|#)[^"']+["']/gi);
if (external) fail(`产物引用了外部文件:${external.slice(0, 3).join(" ")}`);

const chrome = [process.env.CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"].find((p) => p && existsSync(p));
if (!chrome) fail("找不到 Chrome,用环境变量 CHROME 指定可执行文件");

const open = async (hash) => {
  const profile = mkdtempSync(join(tmpdir(), "fx-offline-"));
  try {
    const { stdout } = await run(chrome, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-features=MacAppCodeSignClone", `--user-data-dir=${profile}`,
      "--host-resolver-rules=MAP * ~NOTFOUND", "--virtual-time-budget=4000", "--dump-dom", pathToFileURL(file).href + hash], { maxBuffer: 32 * 1024 * 1024, timeout: 60_000 });
    return stdout.replace(/<script\b[\s\S]*?<\/script>/gi, ""); // 只看渲染出来的页面,内联脚本里的字符串不算
  } finally { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
};

const first = await open("");
const state = /data-selftest="(\w+)"/.exec(first)?.[1], count = /自检\s*(?:<!--.*?-->)?\s*(\d+)(?:<!--.*?-->)?\/(?:<!--.*?-->)?(\d+)/.exec(first);
if (!state) fail("页面没有渲染出来");
if (state !== "pass" || !count || count[1] !== count[2]) fail("引擎自检没有全部通过");

const ids = [...new Set([...first.matchAll(/data-tool="([\w-]+)"/g)].map((m) => m[1]))];
if (ids.length === 0) fail("导航里没有找到工具");
const bad = [];
for (let i = 0; i < ids.length; i += 3) await Promise.all(ids.slice(i, i + 3).map(async (id) => {
  const page = await open(`#${id}`);
  if (!page.includes(`data-active="${id}"`) || page.includes("data-tool-error")) bad.push(id);
}));
if (bad.length) fail(`这些工具没有正常渲染:${bad.join("、")}`);
console.log(`✓ 断网打开正常:${ids.length} 个工具都能渲染,引擎自检 ${count[1]}/${count[2]},文件 ${(html.length / 1024).toFixed(0)} KB`);
