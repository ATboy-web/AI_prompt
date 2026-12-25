/** Token 估算（中文 1 字 ≈ 1 token，英文约 4 字符 ≈ 1 token） */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    if (/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(ch)) cjk++;
    else other++;
  }
  return Math.max(1, Math.round(cjk + other / 4));
}
