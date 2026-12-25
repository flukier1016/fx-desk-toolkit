import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// 单文件构建:dist/index.html 自包含,可拷到任何机器双击使用(数据不出浏览器)
export default defineConfig({
  plugins: [react(), tailwindcss(), viteSingleFile()],
  build: { chunkSizeWarningLimit: 4096 },
  test: { testTimeout: 30_000 }, // 默认 5 秒。最慢的一条平时 1 到 2 秒,机器忙的时候会超时误报
});
