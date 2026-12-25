/** 断网自检脚本自己的判定:用一个假 Chrome 摆出各种情形。
 *  页面完整就采用,不管退出码;不完整只重开一次;自检、工具数、单个工具的判定都不能放松 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const ids = [...readFileSync(at("../src/App.tsx"), "utf8").matchAll(/^\s*\{ id: "([\w-]+)"/gm)].map((m) => m[1]);
const home = (count = "24/24", state = "pass", tools = ids) => `<html><body><button data-selftest="${state}">✓ 引擎自检 ${count}</button>${tools.map((t) => `<button data-tool="${t}"></button>`).join("")}<main data-active="${tools[0]}"></main></body></html>\n`;
const page = (id, body = `<section><h2>${id}</h2><p>行权价、障碍、期限、价格、敏感度各一行</p></section>`) => `<html><body><main data-active="${id}"><h1>${id} 工具的标题在这里,不算内容</h1><div data-tool-body="">${body}</div><footer>页脚</footer></main></body></html>\n`;
// 最后一个参数是网址;同一页第 n 次打开时,有“页名.n”就用它;有 rough 文件就在输出之后崩掉
const FAKE = `#!/bin/sh
for u; do :; done
case "$u" in *#*) h="\${u##*#}";; *) h=home;; esac
n=$(ls "$FAKE_DIR" | grep -c "^hit-$h-"); : > "$FAKE_DIR/hit-$h-$n"
f="$FAKE_DIR/$h"; [ -f "$f.$n" ] && f="$f.$n"
cat "$f"
[ -f "$FAKE_DIR/rough" ] && { echo "Teardown watchdog expired; recording dump and terminating." >&2; exit 2; }
exit 0
`;

/** 产物开头:内容安全策略和许可证,缺一样都不通过 */
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:", policy = (p = CSP) => `<meta http-equiv="Content-Security-Policy" content="${p}" />`, LICENSE = "<!-- Copyright (c) Meta Platforms, Inc. -->";
const dist = (body = "", head = policy(), tail = LICENSE) => `<html><head>${head}</head>${body}${tail}</html>`;

let dir;
const put = (name, text) => writeFileSync(join(dir, name), text);
const check = (env = {}) => { const r = spawnSync(process.execPath, [at("./check-offline.mjs"), join(dir, "dist.html")], { env: { ...process.env, CHROME: join(dir, "chrome"), FAKE_DIR: dir, ...env }, encoding: "utf8", timeout: 20_000, killSignal: "SIGKILL" }); return { code: r.status, text: r.stdout + r.stderr, opened: readdirSync(dir).filter((f) => f.startsWith("hit-")).length }; };
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fx-fake-chrome-"));
  writeFileSync(join(dir, "chrome"), FAKE, { mode: 0o755 }); put("dist.html", dist()); put("home", home()); for (const id of ids) put(id, page(id));
});
/** 假 Chrome 开头加这一段就会卡死,并记下自己的进程号 */
const stuck = (when) => put("chrome", FAKE.replace("#!/bin/sh\n", () => `#!/bin/sh\ntrap "" TERM INT\necho $$ >> "$FAKE_DIR/pids"\ncase "$*" in ${when}) while :; do sleep 0.05; done;; esac\n`));
const pids = () => { try { return readFileSync(join(dir, "pids"), "utf8").trim().split("\n").map(Number); } catch { return []; } };
const alive = () => pids().filter((p) => { try { process.kill(p, 0); return true; } catch { return false; } });
afterEach(() => { for (const p of alive()) process.kill(p, "SIGKILL"); rmSync(dir, { recursive: true, force: true }); });

describe.skipIf(process.platform === "win32")("断网自检的判定", () => {
  it("一切正常:通过,每页只开一次", () => { const r = check(); expect(r.text).toContain(`${ids.length} 个工具都能渲染,引擎自检 24/24`); expect([r.code, r.opened]).toEqual([0, ids.length + 1]); });
  it("页面完整、Chrome 收尾时崩掉(退出码 2):照样通过,不重开", () => { put("rough", ""); const r = check(); expect(r.text).toContain(`有 ${ids.length + 1} 次在页面完整输出之后没有正常退出`); expect([r.code, r.opened]).toEqual([0, ids.length + 1]); });
  it("页面不完整:重开一次,第二次完整就通过", () => { put("home.0", home().slice(0, 200)); const r = check(); expect(r.text).toContain("首页 输出不完整"); expect([r.code, r.opened]).toEqual([0, ids.length + 2]); });
  it("两次都不完整:报错,点名是哪一页", () => { put(ids[3], page(ids[3]).slice(0, 30)); const r = check(); expect(r.text).toContain(`两次都没有输出完整的页面:#${ids[3]}`); expect(r.code).toBe(1); });
  it("崩掉不能掩盖自检没过", () => { put("rough", ""); put("home", home("23/24", "fail")); const r = check(); expect(r.text).toContain("引擎自检没有全部通过:23/24"); expect(r.code).toBe(1); });
  it("一项自检都没有,不算通过", () => { put("home", home("0/0")); expect(check().code).toBe(1); });
  it("某个工具渲染出错:报错,点名", () => { put(ids[5], page(ids[5], "<div data-tool-error></div>")); const r = check(); expect(r.text).toContain(`没有正常渲染:${ids[5]}`); expect(r.code).toBe(1); });
  it("某个工具什么也没画出来:报错,点名", () => { put(ids[2], page(ids[2], "")); const r = check(); expect(r.text).toContain(`没有正常渲染:${ids[2]}`); expect(r.code).toBe(1); });
  it("产物引用外部文件,包括样式里的字体和图片:报错,不开浏览器", () => {
    for (const bad of ['<script src="https://x.test/a.js"></script>', '<style>@import "https://x.test/f.css";</style>', "<style>a{background:url(https://x.test/a.png)}</style>", "<style>a{background:url('img/a.png')}</style>"]) {
      put("dist.html", dist(bad)); const r = check(); expect(r.text, bad).toContain("产物引用了外部文件"); expect([r.code, r.opened], bad).toEqual([1, 0]);
    }
    put("dist.html", dist(`<style>a{background:url("data:image/svg+xml,x")} b{fill:url(#g)}</style><script>const s = "https://x.test/a.js";</script>`)); expect(check().code).toBe(0); // 内嵌的不算,脚本里的字符串也不算
  });
  it("内容安全策略没有、放在脚本后面、或者放宽了:报错,不开浏览器", () => {
    const cases = [[dist("", ""), "没有内容安全策略"], [dist("", `<script>1</script>${policy()}`), "没有内容安全策略"], [dist("", policy("script-src 'unsafe-inline'")), "default-src 不是 'none'"],
      [dist("", policy(`${CSP} https:`)), "放得太宽:https:"], [dist("", policy(`${CSP}; connect-src *`)), "放得太宽:*"], [dist("", policy(CSP.replace("'none'", "'self'"))), "放得太宽:'self'"]];
    for (const [html, want] of cases) { put("dist.html", html); const r = check(); expect(r.text, html).toContain(want); expect([r.code, r.opened], html).toEqual([1, 0]); }
  });
  it("没带上 React 的许可证原文:报错", () => { put("dist.html", dist("", policy(), "")); const r = check(); expect(r.text).toContain("许可证原文"); expect([r.code, r.opened]).toEqual([1, 0]); });
  it("环境变量 CHROME 写错:报错,不悄悄换成系统的 Chrome", () => { const r = check({ CHROME: join(dir, "nope") }); expect(r.text).toContain("CHROME 指的文件不存在"); expect(r.code).toBe(1); });
  it("Chrome 卡死、不理会 SIGTERM:到时限强制结束;报错退出时不留下浏览器和临时目录", async () => {
    const tmp = join(dir, "tmp"); mkdirSync(tmp); stuck("*#*");
    const r = check({ OFFLINE_TIMEOUT: "400", TMPDIR: tmp }); expect(r.text).toContain("两次都没有输出完整的页面"); expect(r.code).toBe(1);
    expect(readdirSync(tmp)).toEqual([]); expect(pids().every((x) => x > 0) && pids().length >= 4).toBe(true); await vi.waitFor(() => expect(alive()).toEqual([]));
  });
  it("中途 Ctrl+C:还开着的浏览器和临时目录一并清掉", async () => {
    const tmp = join(dir, "tmp"); mkdirSync(tmp); stuck("*");
    const p = spawn(process.execPath, [at("./check-offline.mjs"), join(dir, "dist.html")], { env: { ...process.env, CHROME: join(dir, "chrome"), FAKE_DIR: dir, TMPDIR: tmp }, stdio: "ignore" }), code = new Promise((done) => p.on("exit", done));
    try { await vi.waitFor(() => expect(alive()).toHaveLength(1), 20_000); } finally { p.kill("SIGINT"); }
    expect(await code).toBe(130); expect(readdirSync(tmp)).toEqual([]); await vi.waitFor(() => expect(alive()).toEqual([]));
  });
  it("导航里少了一个登记过的工具:报错,点名", () => { put("home", home("24/24", "pass", ids.slice(1))); const r = check(); expect(r.text).toContain(`少了 ${ids[0]}`); expect(r.code).toBe(1); });
});
