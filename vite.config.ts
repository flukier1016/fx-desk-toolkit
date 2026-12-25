import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").trim();
/** 产物会被单独拷走,所以往里面加两样东西:一条内容安全策略,由浏览器挡住一切对外请求;打包进去的开源库的许可证原文,MIT 要求随副本保留 */
const standalone = (): Plugin => ({
  name: "standalone", apply: "build", enforce: "post",
  generateBundle(_, bundle) {
    const used = [...this.getModuleIds()].map((id) => /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(id)?.[1]).filter((p) => p !== undefined);
    const texts = new Map([[read("./LICENSE"), ["fx-desk-toolkit"]]]); // 原文相同的合在一起
    for (const p of [...new Set([...used, "tailwindcss"])].sort()) { const text = read(`./node_modules/${p}/LICENSE`); texts.set(text, [...(texts.get(text) ?? []), p]); } // 样式由 tailwindcss 生成,不在模块列表里
    const page = bundle["index.html"], head = '<meta charset="UTF-8" />';
    if (page?.type !== "asset" || !String(page.source).includes(head)) return this.error("产物里没有 index.html,或者它的开头变了");
    page.source = String(page.source).replace(head, () => `${head}\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`)
      .replace(/(?=<\/body>\s*<\/html>\s*$)/, () => `<!--\n${[...texts].map(([text, names]) => `${names.join(", ")}\n\n${text}`).join("\n\n----------\n\n")}\n-->\n  `);
  },
});

// 单文件构建:dist/index.html 自包含,可拷到任何机器双击使用(数据不出浏览器)
export default defineConfig({
  plugins: [react(), tailwindcss(), viteSingleFile(), standalone()],
  build: { chunkSizeWarningLimit: 4096 },
  test: { testTimeout: 30_000 }, // 默认 5 秒。最慢的一条平时 1 到 2 秒,机器忙的时候会超时误报
});
