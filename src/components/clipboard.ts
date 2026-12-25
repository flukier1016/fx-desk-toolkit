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
