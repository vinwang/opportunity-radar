import type { Evidence } from "./types.ts";

// “note that” 不是笔记，“missing a feature” 也不表示笔记不见了。
export const noteLoss =
  /\bnotes?\b(?: for (?:[a-z]+ ){1,4}| )(?:(?:are|were|was|is|will|have|has|had|been|went|gone|suddenly|randomly|just|all|keep|keeps) ){0,4}(?:disappear\w*|vanish\w*|missing|lost|gone|deleted)\b(?! (?:a |the |an )?(?:feature|option|button|ability))|\b(?:lose|losing|lost|missing|deleted|delete|restore|recover|recovering) (?:(?:all|some|of|the|my|our|their|old|deleted|missing|obsidian|notion) ){0,5}notes?\b|(?:笔记(?:内容|文件)?(?:突然|全部|都|被|发生|已经|意外)?(?:丢失|不见|消失|误删|删了)|(?:找回|恢复|误删|丢失)(?:的|我的|原来的)?笔记)/i;

// Higher-recall queue for a second look, never an automatic evidence upgrade.
export function keywordClue(title: string, text: string, resolved = false) {
  return (
    !resolved &&
    /\b(bug|error|broken|problem|manual(?:ly)?|wish|fails?|issue|can[’']t|cannot|unable|doesn[’']t|not working|feature request|i need|i have to|hand[- ]written|takes? too much time|time[- ]consuming)\b|报错|故障|手动|每次|失败|不能|无法|耗时|太贵|不支持|求替代/i.test(
      title + " " + text,
    )
  );
}
export function checkAgain(e: Evidence) {
  return (
    !e.confirmed &&
    !e.withdrawn &&
    (e.kind === "related" || e.kind === "noise") &&
    keywordClue(e.type === "comment" ? "" : e.title, e.text, e.resolved)
  );
}
