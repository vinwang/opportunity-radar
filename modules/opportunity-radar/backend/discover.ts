import type { Evidence, Topic } from "../types.ts";
import { noteLoss } from "../signals.ts";

const words = new Intl.Segmenter("zh-CN", { granularity: "word" });
const stop = new Set(
  `
  a an the i me my we our you your he she it its they their that this those these there here
  and or but as if when why where what how of to at by in on for from with into about out up
  be am is are was were has have had do does did should could would can cannot not just please
  very really every day week month time times hours minutes need needs want wish like help looking using use
  spend spent waste wasted takes took much many lot more some anyone someone know fix already still available
  manually manual automatically automatic batch bulk multiple tool app software issue feature request
  support add problem work works working way version error github hacker news youtube thanks
  bug steps reproduce actual expected behavior behaviour operating system installation latest
  price cost pay paying paid willing happily budget buy product free new best great thank
  year month hour week ago completely useless unacceptable nothing working thing awful terrible
  no longer other people one two three four five months years weeks again ever extremely frustrating business plan
  money hungry customer service contact form ublock origin pro ads reviews firefox addons browser
  having before after next also doesnt nothing something anything
  since back because good bad them seem makes seems getting gets tried
  sure lot first same example release update very windows macos download links login read more
  你 我 他 它 我们 他们 我想 这个 那个 有些 有没有 一个 这样 什么 如何 怎么 可以 可否 需要 希望 想要
  每天 每次 每月 小时 分钟 时间 现在 手动 手工 批量 自动 自动化 多个 工具 软件 问题 功能 支持 版本
  浪费 花费 很多 大量 一直 经常 每周 困难 特别 麻烦 不得不
  请问 无法 不能 还要 都要 谢谢 有 没有 还 都 总 是 了 的 和 或 也 要 很 太 就 在 把 用
  真的 很棒 分享 感谢 试用 付费 付款 购买 预算 价格 愿意 免费 最新 发布 下载 给 一个 使用 操作
`
    .trim()
    .split(/\s+/),
);

// 区分具体任务和仅重复出现的品牌、语气词；不回写或覆盖用户分组。
const workflows = [
  {
    title: "自动化工作流漏发与重发检查",
    matches: (s: string) =>
      /\b(?:workflows?|n8n|webhooks?|automation|scenarios?)\b|工作流|自动化流程/.test(s) &&
      /\b(?:silent(?:ly)? fail\w*|fail\w* (?:silently|loudly)|stopped reaching|nothing delivered|no ping arrived|sent .{0,32}twice|goes out twice|duplicate (?:emails?|sends?)|missed (?:a )?(?:run|delivery))\b|漏发|重发|重复发送|静默失败/.test(
        s,
      ),
    problem: "流程显示成功，邮件真的送到了吗？",
    nextStep: "先比对执行记录和实际送达结果，区分一次性排错与需要持续监测的漏发、重发。",
    stopRule: "如果平台已有的重试和通知足够，或只需要一次性修复，就不做订阅产品。",
  },
  {
    title: "CSV 导入前核对列类型",
    matches: (s: string) =>
      /\bcsvs?\b/.test(s) &&
      /\bimport\w*\b|导入/.test(s) &&
      /\b(?:column.{0,30}types?|leading zero(?:es|s)?|inferred (?:data )?types?)\b|前导零|列类型|自动转成日期/.test(s),
    problem: "导入 CSV 时，怎样避免料号丢掉开头的零？",
    nextStep: "用带前导零的料号和日期做一次导入，检查哪些列被改写，以及格式设置能否复用。",
    stopRule: "现有导入模板如果能固定每列类型、避免反复手工修正，就先停下。",
  },
  {
    title: "导出前核对收费项",
    matches: (s: string) =>
      /\bexport(?:s|ation|ing|ed)?\b|导出/.test(s) &&
      /\b(?:paywall|premium|pro|paid|pay|subscription|charges?)\b|付费|收费|会员/.test(s) &&
      /\b(?:video|audio|music|clips?|editing|capcut|premiere|footage|soundtracks?)\b|视频|音频|字幕|剪辑|素材/.test(s),
    problem: "剪辑完成前，能看出哪些功能要收费吗？",
    nextStep: "先分清用户是觉得价格贵，还是导出时才发现收费、找不到要改哪里。",
    stopRule: "如果软件已经能在导出前定位收费项，或用户只想免费使用付费功能，就不做。",
  },
  {
    title: "插件更新前检查 PHP 兼容性",
    matches: (s: string) =>
      /\bphp\b/.test(s) &&
      /\b(?:plugin|wordpress|website|sites?|hosting)\b|插件|站点/.test(s) &&
      /\b(?:compatib\w*|requirements?|requires?|support|upgrade|update|broke|version)\b|兼容|更新/.test(s),
    problem: "插件升级前，能提前发现 PHP 版本不兼容吗？",
    nextStep: "核对更新前的版本提示，看看维护多个网站的人还需要手动检查哪一步。",
    stopRule: "如果站点后台或现有托管服务已经阻止不兼容的升级，就不再跟进。",
  },
  {
    title: "笔记丢失与恢复",
    matches: (s: string) => noteLoss.test(s),
    problem: "笔记突然消失后，怎样确认内容还能找回？",
    nextStep: "区分同步延迟、误删和实际丢失，再检查版本历史是否足以恢复。",
    stopRule: "如果只需等待同步，或已有历史记录可以直接恢复，就不开发。",
  },
  {
    title: "字幕字体渲染不一致",
    matches: (s: string) =>
      /\b(?:subtitles?|ffmpeg|captions?)\b|字幕/.test(s) &&
      /\bfonts?\b|字体/.test(s) &&
      /\b(?:mismatch|size|smaller|larger|different|wrong|fallback|missing)\b|大小|不一致|缺失/.test(s),
    problem: "烧录字幕后，字体和字号为什么会变？",
    nextStep: "对照源字幕、字体和导出设置，核实是否有可在交付前自动发现的差异。",
    stopRule: "如果差异只来自不同的手动设置，或有现成的检查手段，就先停止。",
  },
] as const;

// 不取评论的父帖标题；只在同一短句内找重复的二、三词组合。
function phrases(item: Evidence) {
  const text = [item.type === "post" ? item.title : "", item.text.slice(0, 320)]
    .join("\n")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/https?:\/\/\S+|@\S+/g, ".");
  const result = new Set<string>();
  const run: string[] = [];
  for (const { segment, isWordLike } of words.segment(text)) {
    if (/^[ \t-]+$/.test(segment)) continue;
    if (!isWordLike || stop.has(segment) || !/^(?:[a-z]{2,24}|\p{Script=Han}+)$/u.test(segment)) {
      run.length = 0;
      continue;
    }
    run.push(segment);
    for (const size of [2, 3]) {
      if (run.length < size) continue;
      const phrase = run
        .slice(-size)
        .join(" ")
        .replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, "");
      if (phrase.length >= 4) result.add(phrase);
    }
    if (result.size >= 24) break;
  }
  return result;
}

const thread = (e: Evidence) => `${e.platform}:${e.threadId}`;
const phraseWindow = 2000;

function draft(title: string, threads: number, counters: number): Topic["draft"] {
  return {
    buyer: "",
    channel: "",
    alternative: "",
    gap: "",
    problem: `${threads} 个讨论都提及“${title}”。需要核实：是否在同一步骤反复耗时或返工？`,
    nextStep: counters
      ? `先核对关联的 ${counters} 条反例或替代线索，再对照一次“${title}”的实际操作，记录仍要手动完成的步骤和分钟数。`
      : `复盘最近一次“${title}”的操作，记录耗时和返工次数，再查一种免费方案能否省去这一步。`,
    stopRule: "如果讨论指向不同任务，或现有办法已能消除重复操作，就停止跟进。",
  };
}

export function discover(items: Evidence[]): Topic[] {
  type Bucket = { title: string; explicit: boolean; demand: Evidence[]; counters: Evidence[] };
  const buckets = new Map<string, Bucket>();
  const seen = new Set<number>();
  let ungrouped = 0;
  for (const item of items) {
    if (item.withdrawn || item.kind === "noise" || !item.url.trim() || !item.threadId.trim()) continue;
    if (seen.has(item.id)) continue;
    const explicit = item.group?.trim();
    const group =
      explicit ||
      workflows.find((w) => w.matches((item.type === "post" ? item.title + " " + item.text : item.text).toLowerCase()))
        ?.title;
    // 输入按发现时间倒序；只限制自动分词，明确分组不受窗口影响。
    if (!group && ++ungrouped > phraseWindow) continue;
    seen.add(item.id);
    for (const title of group ? [group] : phrases(item)) {
      const key = title.normalize("NFKC").replace(/\s+/g, " ").toLowerCase();
      if (/^(?:other|unknown|general|uncategorized|其他|其它|未知|未分类|未分组|综合)$/.test(key)) continue;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { title, explicit: false, demand: [], counters: [] };
        buckets.set(key, bucket);
      }
      if (item.resolved || item.kind === "counter" || item.kind === "supply") {
        bucket.counters.push(item);
      } else {
        if (group && !bucket.explicit) {
          bucket.explicit = true;
          bucket.title = group;
        }
        bucket.demand.push(item);
      }
    }
  }

  const topics: { explicit: boolean; payment: boolean; latest: number; topic: Topic }[] = [];
  for (const { title, explicit, demand, counters } of buckets.values()) {
    if (demand.length < 2) continue;
    const best = demand.reduce((a, b) => (b.kind === "pain" && (a.kind !== "pain" || b.level > a.level) ? b : a));
    if (best.kind !== "pain") continue;
    // 先选痛点和各讨论的代表；同一作者在同帖反复追问只展示一次。
    const sample: Evidence[] = [];
    const conversations = new Set<string>();
    const replies = new Set<string>();
    function add(item: Evidence) {
      const key = `${thread(item)}:${item.authorKey || "anonymous"}`;
      if (sample.length >= 30 || replies.has(key)) return;
      replies.add(key);
      conversations.add(thread(item));
      sample.push(item);
    }
    add(best);
    for (const e of demand) if (!conversations.has(thread(e))) add(e);
    if (conversations.size < 2) continue;
    for (const e of demand) add(e);
    const people = new Set(sample.map((e) => e.authorKey?.trim()).filter(Boolean)).size;
    const unknown = sample.some((e) => !e.authorKey?.trim());
    if (!unknown && people < 2) continue;
    const threads = conversations.size;
    const counterIds = counters
      .sort(
        (a, b) =>
          Number(b.confirmed) - Number(a.confirmed) || Number(a.kind === "supply") - Number(b.kind === "supply"),
      )
      .slice(0, 5)
      .map((e) => e.id);
    const workflow = workflows.find((w) => w.title === title);
    const why = [
      explicit ? "同一任务分组" : `重复短语（最近 ${phraseWindow} 条未分组线索内）`,
      `${threads} 个讨论，${sample.filter((e) => e.kind === "pain").length} 条亲历痛点候选`,
      unknown ? "有匿名记录，独立人数未知" : "不同作者标识不等于独立买家",
      sample.length === 30 ? "仅列 30 条待核" : "待人工核对是否同一任务",
    ].join("；");
    topics.push({
      explicit,
      payment: best.level >= 2,
      latest: Math.max(...sample.map((e) => Date.parse(e.publishedAt ?? e.updatedAt ?? "") || 0)),
      topic: {
        actionable: explicit,
        title,
        ids: sample.map((e) => e.id),
        people,
        threads,
        why,
        counterIds,
        draft: {
          ...draft(title, threads, counterIds.length),
          ...(workflow && { problem: workflow.problem, nextStep: workflow.nextStep, stopRule: workflow.stopRule }),
        },
      },
    });
  }
  topics.sort(
    (a, b) =>
      Number(b.explicit) - Number(a.explicit) ||
      Number(b.payment) - Number(a.payment) ||
      (a.explicit ? b.latest - a.latest : 0) ||
      b.topic.threads - a.topic.threads ||
      b.topic.people - a.topic.people ||
      b.topic.title.length - a.topic.title.length,
  );
  const shown = new Set<number>();
  const result: Topic[] = [];
  for (const { topic } of topics) {
    if (topic.ids.every((id) => shown.has(id))) continue;
    result.push(topic);
    for (const id of topic.ids) shown.add(id);
    if (result.length === 10) break;
  }
  return result;
}
