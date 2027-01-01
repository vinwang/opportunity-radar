import { repeatCue } from "./frontier.ts";
import type { Demand, Evidence } from "../types.ts";
import { optionsFor, safeDemandText, type DemandAnalysis } from "./local-research.ts";

// 不让私有笔记、受限平台、账号、链接、粘贴的代码或日志进入模型。
export function publicExcerpt(e: Evidence) {
  if (
    e.manual ||
    e.withdrawn ||
    e.supplyLocked ||
    !["rss", "hn", "github", "network", "appstore", "wordpress", "firefox", "v2ex"].includes(e.platform)
  )
    return "";
  const raw = e.text.normalize("NFKC");
  if (
    /\b(?:bearer|secret|api[_-]?key|token|credentials?|authorization|cookies?|private key|private message)\b\s*[:= ]|身份证|私信|微信号|密码|密钥|联系方式|(?:^|\s)(?:sudo|curl|function |SELECT |Traceback|Stack trace)|[{}]{2}/i.test(
      raw,
    )
  )
    return "";
  return raw
    .replace(
      /(?:https?:\/\/|www\.|\S+@|@)\S+|(?:\+?\d[\d ()-]{6,}\d)|[a-z\d_-]{24,}|[a-z]:\\\S+|\/(?:home|Users)\/\S+/gi,
      "…",
    )
    .replace(/\b(?:hi|dear|hey) [A-Z]\w{1,15}\b/gi, "")
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .trim()
    .slice(0, 350);
}

// 亲历和相关帖都送审，不把旧关键词命中作为模型入口。人工判断始终优先。
export function demandText(e: Evidence) {
  if (e.resolved || (e.kind !== "pain" && e.kind !== "related")) return "";
  const text = publicExcerpt(e).replace(/\s+/g, " ");
  return safeDemandText(text) ? text : "";
}

// 旧资料按平台轮流取最新一条，不让一次批量导入占满整个窗口。
export function sampleDemand(rows: Evidence[], limit = 36) {
  const groups = Map.groupBy(rows, (e) => e.platform);
  const picks: Evidence[] = [];
  for (let i = 0; picks.length < Math.min(limit, rows.length); i++) {
    for (const group of groups.values()) {
      if (group[i]) picks.push(group[i]);
      if (picks.length === limit) break;
    }
  }
  return picks;
}

export function demandOptions(text: string) {
  const options = optionsFor(text).filter((phrase) => phrase.length <= 60 && text.toLowerCase().includes(phrase));
  for (const part of text.split(
    /(?:需要|无法|检查|手动|每次|不能|导致|可以|必须|导出|导入|处理|我的|只能|经常|还是|[^\p{Script=Han}])/u,
  )) {
    if (
      part.length >= 3 &&
      part.length <= 12 &&
      !/我|你|他|的|了|是|怎么|没有|现在|这个|那个|为什么|如何|什么|因为|一直|软件|功能|使用|时候|谢谢|但是|希望|问题/.test(
        part,
      )
    )
      options.push(part);
  }
  return [...new Set(options)].slice(0, 20);
}

export function interpret(vote: DemandAnalysis, options: string[], text: string, legacy = false): Demand {
  const self = legacy
    ? /\b(?:i|we|my|our|me|us)\b|我|本人|求助|请问|有没有|怎么办|どうすれば/i.test(text)
    : /\b(?:i|we|my|our|me|us|ich|mir|mich|mein(?:e|er|em|en)?|je|moi|mes|yo)\b|我|本人|求助|请问|有没有|怎么办|どうすれば/i.test(
        text,
      ) || /\btrying to\b.{1,180}\b(?:interrupted|blocked|unable|failed|denied)\b/i.test(text);
  let kind = vote.kind;
  if (legacy && !self && (kind === "repeat" || kind === "pain")) kind = "other";
  if (!legacy && (kind === "repeat" || kind === "pain")) {
    // 截断是采样长度，不是内容质量。只对缺少具体冲突的功能愿望降级。
    const incomplete = /\bit would be (?:nice|great)|\bi (?:would like|wish)|wish there|我想|想过|希望/i.test(text);
    const friction =
      /\b(?:trouble|problems?|issues?|can't|cannot|unable|doesn't|don't|fails?|failed|failure|error|broken|timeout|timed out|stopped|unavailable|difficult|lost|delet\w*|struggl\w*|forced|stuck|have to|had to|need to|tedious|painful|keeps? \w+ing|trying to|without losing|how (?:to|can|do|best)|would like to know)\b|[?？]|求助|请问|怎么办|遇到|无法|失败|问题|费时|不得不|反复|出错/i.test(
        text,
      );
    const assignment =
      /#+ (?:what to build|acceptance criteria|definition of done)|^(?:task|chore|test):|\b(?:they|users?|customers?) (?:have to|must|should) manually\b/i.test(
        text,
      );
    const personalTask = /\b(?:i|we)\s+(?:have to|must|cannot|can't|manually|tried)\b/i.test(text);
    const replacement =
      /\b(?:i|we) (?:switched|moved) (?:over )?to (?:an? |another |different )|我(?:改用|换成)了?/i.exec(text);
    const outcome = replacement ? text.slice(replacement.index).toLowerCase() : "";
    if (!self || /(\S)\1{19,}/u.test(text) || (incomplete && !friction) || (assignment && !personalTask))
      kind = "other";
    else if (
      /\b(?:works|working|solved|resolved|fixed|fine|happy|perfectly|correctly|satisfied|seamlessly|successfully)\b|正常|解决|满意/.test(
        outcome,
      ) &&
      !/\b(?:not|never|still|no|doesn't|didn't|but|except|don't|failed|however|yet|stopped|without|isn't)\b|没|不|但|还/.test(
        outcome,
      )
    )
      kind = "solved";
  }
  if (
    kind === "repeat" &&
    !repeatCue.test(text.replace(/\b(?:monthly|weekly|daily) (?:fees?|price|plan|subscription)\b/gi, "")) &&
    !/\b(?:repeatedly|constantly|often|regularly|every|keep|keeps)\b|反复|总是|经常|每隔/i.test(text)
  )
    kind = "pain";
  const relevant = kind === "repeat" || kind === "pain";
  return {
    kind,
    action: relevant ? vote.action : "other",
    object: relevant && vote.object != null ? (options[vote.object] ?? "") : "",
  };
}
