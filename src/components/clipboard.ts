/** 复制文本。file:// 打开或权限被拒时 navigator.clipboard 可能不可用,退回隐藏文本框 + execCommand */
export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* 走后备方案 */ }
  const box = document.createElement("textarea");
  box.value = text;
  box.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  const focused = document.activeElement as HTMLElement | null;
  document.body.append(box);
  box.select();
  try { return document.execCommand("copy"); } catch { return false; } finally { box.remove(); focused?.focus(); }
}
/** 存成文件:只在本机生成,不经过网络 */
export function saveFile(name: string, text: string): void {
  const a = document.createElement("a"), url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000); // 立刻收回的话,有的浏览器还没来得及存
}
