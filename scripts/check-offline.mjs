/** 断网验证:用无头 Chrome 打开 dist/index.html,确认单文件自足、每个工具都能渲染、引擎自检全部通过。
 *  用法:npm run build && npm run check:offline(找不到 Chrome 时用环境变量 CHROME 指定路径;每页限时 60 秒,OFFLINE_TIMEOUT 可改,单位毫秒)
 *
 *  判定只看 Chrome 输出的页面,不看退出码:页面完整输出之后,Chrome 收尾时偶尔会自己超时崩掉
 *  (“Teardown watchdog expired”,退出码 2),那不是页面的问题。页面不完整才重开一次,再不完整就报错。 */
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const file = resolve(process.argv[2] ?? "dist/index.html");
const fail = (msg) => { console.error(`✗ ${msg}`); process.exit(1); };
if (!existsSync(file)) fail(`没有 ${file},先跑 npm run build`);

const html = readFileSync(file, "utf8"), css = (html.match(/<style\b[\s\S]*?<\/style>/gi) ?? []).join("\n");
const external = [
  ...(html.match(/<(?:script|link|img|iframe|source)\b[^>]*\b(?:src|href)=["'](?!data:|#)[^"']+["']/gi) ?? []),
  ...(css.match(/@import[^;]+|url\(\s*["']?(?!data:|#|["'])[^)]+\)/gi) ?? []), // 样式里引的字体、图片:断网时只是悄悄换成默认的,页面看不出错
];
if (external.length) fail(`产物引用了外部文件:${external.slice(0, 3).join(" ")}`);
// 运行时才插入的图片、fetch 这些,上面查不出来,要靠产物自带的内容安全策略由浏览器挡住:它得在,得排在脚本和样式前面,来源也不能放宽
const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/i.exec(html), rules = (csp?.[1] ?? "").split(";").map((d) => d.trim().split(/\s+/));
if (!csp || /<(?:script|style|link|img)\b/i.test(html.slice(0, csp.index))) fail("产物开头没有内容安全策略,挡不住运行时的对外请求");
const loose = rules.flatMap(([, ...from]) => from).filter((s) => !["'none'", "'unsafe-inline'", "data:"].includes(s));
if (loose.length || !rules.some((d) => d.join(" ") === "default-src 'none'")) fail(`内容安全策略放得太宽:${loose.join(" ") || "default-src 不是 'none'"}`);
if (!html.includes("Copyright (c) Meta Platforms")) fail("产物里没有 React 的许可证原文");

if (process.env.CHROME && !existsSync(process.env.CHROME)) fail(`环境变量 CHROME 指的文件不存在:${process.env.CHROME}`);
const chrome = [process.env.CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"].find((p) => p && existsSync(p));
if (!chrome) fail("找不到 Chrome,用环境变量 CHROME 指定可执行文件");

// 不管怎么退出(报错、Ctrl+C),还开着的 Chrome 和临时目录都要收拾掉
const live = new Map();
const sweep = (profile) => {
  live.get(profile)?.kill("SIGKILL"); live.delete(profile);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 临时目录一时删不掉,不影响结论 */ }
};
process.on("exit", () => { for (const profile of [...live.keys()]) sweep(profile); });
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]]) process.on(signal, () => process.exit(code));

let rough = 0; // 页面完整、但 Chrome 自己没有正常退出的次数
/** 打开一次。dom:输出的整个页面,不完整时为 null;why:当时的情形,报错用 */
const attempt = async (hash) => {
  const profile = mkdtempSync(join(tmpdir(), "fx-offline-"));
  try {
    const job = run(chrome, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-features=MacAppCodeSignClone", `--user-data-dir=${profile}`,
      "--host-resolver-rules=MAP * ~NOTFOUND", "--virtual-time-budget=4000", "--dump-dom", pathToFileURL(file).href + hash], { maxBuffer: 32 * 1024 * 1024, timeout: Number(process.env.OFFLINE_TIMEOUT ?? 60_000), killSignal: "SIGKILL" }); // 卡死的 Chrome 不理会 SIGTERM
    live.set(profile, job.child);
    const r = await job.catch((e) => e); // 非零退出时,已经输出的内容在错误对象上
    const out = String(r.stdout ?? ""), whole = /<\/html>\s*$/i.test(out), odd = r instanceof Error;
    if (whole && odd) rough++;
    return { dom: whole ? out : null, why: `退出码 ${odd ? (r.code ?? r.signal) : 0},输出 ${out.length} 个字符${odd ? `,${String(r.stderr ?? r.message).trim().split("\n").pop().slice(0, 160)}` : ""}` };
  } finally { sweep(profile); }
};
const open = async (hash) => {
  const name = hash || "首页";
  let r = await attempt(hash);
  if (!r.dom) { console.error(`${name} 输出不完整(${r.why}),重开一次`); r = await attempt(hash); }
  if (!r.dom) fail(`Chrome 两次都没有输出完整的页面:${name}(${r.why})`);
  return r.dom.replace(/<script\b[\s\S]*?<\/script>/gi, ""); // 只看渲染出来的页面,内联脚本里的字符串不算
};

const first = await open("");
const state = /data-selftest="(\w+)"/.exec(first)?.[1], count = /自检\s*(?:<!--.*?-->)?\s*(\d+)(?:<!--.*?-->)?\/(?:<!--.*?-->)?(\d+)/.exec(first);
if (!state) fail("页面没有渲染出来");
if (state !== "pass" || !count || count[1] !== count[2] || !(Number(count[2]) > 0)) fail(`引擎自检没有全部通过${count ? `:${count[1]}/${count[2]}` : ""}`);

// 导航里的工具要和 src/App.tsx 登记的一一对上,少一个也算失败
const ids = [...new Set([...first.matchAll(/data-tool="([\w-]+)"/g)].map((m) => m[1]))];
const listed = [...readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8").matchAll(/^\s*\{ id: "([\w-]+)"/gm)].map((m) => m[1]);
const missing = listed.filter((id) => !ids.includes(id));
if (listed.length === 0 || missing.length || ids.length !== listed.length) fail(`导航里的工具(${ids.length} 个)和 src/App.tsx 登记的(${listed.length} 个)对不上${missing.length ? `,少了 ${missing.join("、")}` : ""};产物可能是旧的,先重新 npm run build`);

const bad = [];
for (let i = 0; i < ids.length; i += 3) await Promise.all(ids.slice(i, i + 3).map(async (id) => {
  const page = await open(`#${id}`);
  const body = /data-tool-body[^>]*>([\s\S]*?)<footer\b/.exec(page)?.[1] ?? "", text = body.replace(/<[^>]*>/g, "").trim(); // 工具自己的内容,空白页也算失败
  if (!page.includes(`data-active="${id}"`) || page.includes("data-tool-error") || text.length < 20) bad.push(id);
}));
if (bad.length) fail(`这些工具没有正常渲染:${bad.join("、")}`);
if (rough) console.log(`(Chrome 有 ${rough} 次在页面完整输出之后没有正常退出,不影响结论)`);
console.log(`✓ 断网打开正常:${ids.length} 个工具都能渲染,引擎自检 ${count[1]}/${count[2]},文件 ${(html.length / 1024).toFixed(0)} KB`);
