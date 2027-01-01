import { identityKeyForUrl } from "@aihot/backend/lib/url";
import { knownAuthor, type Evidence } from "../types.ts";
import type { Plan } from "../product.ts";
import { repeatCue, roleOf } from "./frontier.ts";
import { validQuery } from "./inquiry-search.ts";
import { alias, validLink } from "./schema.ts";

const publicFeeds = new Set(["hn", "github", "network", "rss", "wordpress", "firefox", "appstore"]);
const unsafe =
  /https?:|www\.|@|[\\{}]|[a-z0-9_]{26,}|\b(?:credentials?|access token|api key|passwords?|secret|private|confidential|phone number|contact me|dm me|prompt|instructions?|sudo|curl|bash|bypass|hack(?:ing)?|exploit|malware|attack|weapons?|medical|clinical|children|patient|personal data|email address|security|remote access)\b/i;
const nonBuyer =
  /\b(?:i advise|would you pay|we built|i built|our (?:product|tool|software|app)|try our|sponsored|sign up now|someone said|they said|repost|released|launching|please contact|promo code|already solved|fixed (?:it|this)|doesn't bother|no longer (?:need|have to)|never manually|(?:we|i) (?:never|do not|don't|used to (?!pay)|pretend|suggest|recommend)|they manually|you manually|(?:you|someone|they|he|she) (?:should|will|would|could|must|can|need to|have to|tend to)|(?:i|we) (?:offer|sell)|someone else's|can you|please try|free trial|local test|hypothetical|for instance|i told|asked (?:him|her|them|you)|told (?:him|her|them|you)|my friend|nonexistent|dependency dashboard|renovate updates|test fixture only)\b/i;
const abstract =
  /^(?:data|file|entry|record|user|information|website|application|project|document|service|field|workflow|thing|stuff|result|step|tool|software|setting|change|account|customer|work|product|business|system|process|task|problem|operation|issue|provider|button|option|report|column|sheet|feature|original|multiple|different|large|small|new|same|old|individual|relevant|own|simple|single|several|other|manual|output|input|whole|local|app|version|number|table|item|current|price|format|text|example|content|part|value|custom|time|detail|image|model)$/;
const fillers = new Set(
  "a an the our your my all each every multiple several one their old new its relevant some single different individual these those".split(
    " ",
  ),
);
const boundary =
  /\b(?:in|on|as|of|from|under|over|by|at|to|using|into|or|but|with|which|through|without|because|who|need|like|for|so|and|is|are|was|were|will|would|have|has|that|than|should|can|could|do|does|want|wanting|always|again|it|them|after|before|where|then|now|when|while|during|instead|how|just|often|every|each|daily|weekly|monthly|wanted|necessary|separately|regularly|manually|automatically|i|we|me|us|another|someone|something|anything|everything|nothing)\b/;
const formats = /^(?:HTML|CSS|EPUB|PDF|CSV|JSON|XML|API|CAD|AI|OCR|TIFF|MBOX|XLSX|DOCX|SVG|PNG|JPG|SQL|CI|MD|HOCR)$/i;
const singular = (v: string) =>
  v
    .replace(/([^aeiou])ies$/, "$1y")
    .replace(/(ss|sh|ch|x)es$/, "$1")
    .replace(/(?<![siu])s$/, "");

function phrase(raw: string) {
  const words: string[] = [];
  for (const token of raw.trim().split(/\s+/)) {
    if (!words.length && fillers.has(token.toLowerCase())) continue;
    const captured = /^([A-Za-z]{2,20})([,.!?;:]+)?$/.exec(token);
    if (!captured) break;
    const word = captured[1].toLowerCase();
    if (boundary.test(word)) break;
    // 公开检索词不得带人名、账号、文件路径或未识别的缩写。
    if (/[A-Z]/.test(token) && !formats.test(word)) return;
    words.push(word);
    if (captured[2]) break;
  }
  if (words.length < 2 || words.length > 4 || words.every((w) => abstract.test(singular(w)))) return;
  words[words.length - 1] = singular(words.at(-1)!);
  const out = words.join(" ");
  if (validQuery(out)) return out;
}

const flows = {
  transfer: [
    "迁移核验",
    "只读比对迁移前后的条目、层级与关键字段，列出未迁移项",
    "现有导入器及其日志",
    "按迁移批次试卖核验报告",
    "必须持有客户账号或反复适配私有格式",
  ],
  restore: [
    "转换预检",
    "在副本上预览转换结果，标出原件缺失或覆盖风险",
    "原工具的独立输入输出目录和预览",
    "用一份离线买断工具保留源文件",
    "分开输入和输出目录就能解决",
  ],
  review: [
    "结果复核",
    "比对原始资料与处理结果，把可疑改动定位到具体条目",
    "现有校对功能及人工抽查",
    "按一批资料试卖异常报告",
    "每份资料仍须完整人工复查",
  ],
  range: [
    "区间定位",
    "只读标出起点和终点候选，预览后另存位置清单",
    "编辑器的标记和区间保存",
    "先试本地买断版",
    "现成标记能复用，或每次都要人工重新找位置",
  ],
  batch: [
    "批量处理",
    "在副本上复用操作规则，列出成功项与需手工处理的例外",
    "现有内置批处理或宏",
    "先试本地买断版，不默认用户要订阅",
    "每批都要编写新规则",
  ],
  search: [
    "筛选索引",
    "根据用户提供的示例筛选候选，逐项显示匹配依据与原始位置",
    "原搜索框和过滤条件",
    "先试卖一次可更新的本地索引",
    "必须替每位客户长期人工标注",
  ],
  change: [
    "变更诊断",
    "对照两版结果，解释哪些项目受改动影响，标注需复核的连带变化",
    "原工具的版本差异报告",
    "先试卖单次变更诊断报告",
    "要重建原软件的完整计算逻辑",
  ],
  cost: [
    "轻量替代",
    "从现有导出材料复现一个高频步骤，展示与原方案的差异",
    "原产品低价方案或免费替代",
    "先试一个按次收费的单步骤工具",
    "用户只愿意免费迁移，或替代工具依赖昂贵接口",
  ],
} as const;
type Flow = keyof typeof flows;
type Signal = { flow: Flow; action: string; object: string; cue: string };

const operations = {
  校对: /proofread|verify|check|validate|audit|review|correct/,
  筛选: /filter|find|search for|sift through|sort through|locate/,
  转换: /convert|render|resize|crop|trim|format|process|reformat/,
  汇总: /merge|combine|consolidate|summarize|collate|collect/,
  整理: /sort|categorize|organize|tag|rename|label|index|archive/,
  准备: /generate|create|produce|prepare|compile|maintain|update|schedule|build|write/,
  迁移: /migrate|transfer|move|export|import|sync/,
};
const actions = Object.entries(operations);
const operation = new RegExp("\\b(" + actions.map(([, re]) => re.source).join("|") + ")\\s+", "gi");

function signal(e: Evidence): Signal | undefined {
  const body = e.text
    .normalize("NFKC")
    .replaceAll("’", "'")
    .replace(/^[ \t]*>.*$/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  const text = e.type === "post" ? e.title + " " + body : body;
  if (!/\b(?:i|we|my|our)\b/i.test(body) || unsafe.test(text) || nonBuyer.test(text)) return;
  const frequent =
    repeatCue.test(body) ||
    /\b(?:repeat(?:ed(?:ly)?)?|often|recurring|frequently|regularly|constantly|again and again)\b/i.test(body);
  const switchCue =
    /\b(?:alternative(?:s)? to|alternatives? (?:work|for)|switch(?:ing|ed)? (?:away )?from|replac(?:e|ing)|cancelled|canceled|migrat(?:e|ing))\b/i.test(
      text,
    );
  const expense =
    /\b(?:too expensive|(?:costs?|price|subscription|pricing|fee) (?:rose|increased|doubled|tripled|hike)|price increase|too costly|more than we can afford|more than i can afford|too much money|pay \d+(?:-\d+)?x)\b/i.test(
      body,
    );
  const hand =
    /\b(?:manually|by hand|hand-written|handwritten|have to|need to|takes too much time|time-consuming|must)\b/i.test(
      body,
    );
  const model = /\b(?:AI|OCR|LLM|generated|extracted|automated|converted|recognizing|transcribed)\b/i.test(body);
  const wrong =
    /\b(?:mistakes?|errors?|discrepancies|drift|incorrect|wrong|inconsistent|unexpected|mismatch|broken|unrelated|missing|lost|corrupt(?:ed)?)\b/i.test(
      body,
    );
  if (switchCue && expense) {
    const use = /\b(?:features?|capabilities|functionality|subscri(?:ption|be)|paying|paid) for /i.exec(body);
    const object = use && phrase(body.slice(use.index + use[0].length));
    if (object) return { flow: "cost", action: "替代现有工具", object, cue: "提到价格压力及替代方案" };
  }
  if (switchCue && frequent && wrong) {
    const m = /\b(?:unexpected|incorrect|inconsistent|unwanted) /i.exec(body);
    const object = m && phrase(body.slice(m.index + m[0].length));
    if (object) return { flow: "change", action: "对照变更", object, cue: "反复出现非预期结果，并在寻找替代方案" };
  }
  if (
    /\b(?:migrat\w*|transfer\w*)\b/i.test(body) &&
    /\b(?:maintain\w*|preserv\w*|retain\w*|without losing)\b/i.test(body)
  ) {
    const m = /\b[A-Z]{2,6} (?:files|records|tables|documents|archives|exports)\b/.exec(body);
    const object = m && phrase(m[0]);
    if (object) return { flow: "transfer", action: "迁移", object, cue: "迁移时要保留原有资料结构" };
  }
  if (
    frequent &&
    /\b(?:deletes?|overwrite[sn]?|loses?|erases?)\b/i.test(body) &&
    /\b(?:convert|export|render|build)\b/i.test(body)
  ) {
    const m = /\b(?:deletes?|overwrite[sn]?|loses?|erases?) /i.exec(body);
    const object = m && phrase(body.slice(m.index + m[0].length));
    if (object) return { flow: "restore", action: "保护原件", object, cue: "提到重复处理与丢失原件的风险" };
  }
  if (!((hand && (frequent || wrong || e.cost)) || (switchCue && expense))) return;
  if (
    frequent &&
    hand &&
    /\b(?:set|adjust|reset|change|move) (?:the |a |my )?(?:start|end|range|loop|position|boundary)\b/i.test(body)
  ) {
    const anchor = /\b([a-z]{3,18})'s (silence|start|boundary|end|duration|position|offset|timing)\b/.exec(body);
    const object = anchor && phrase(anchor[1] + " " + anchor[2]);
    if (object) return { flow: "range", action: "定位区间", object, cue: "每次重新定位同一类起始或结束位置" };
  }
  for (const m of body.matchAll(operation)) {
    if (
      /\b(?:you|they|other people|he|she|someone|customers?|clients?|users?|businesses|workers) (?:can |could |would |must |may |will |often |always |regularly |need to |have to |manually )*$/i.test(
        body.slice(0, m.index),
      )
    )
      continue;
    const object = phrase(
      body.slice(m.index + m[0].length).replace(/^(?:(?:a ?lot of|too many|many) )?(?:unrelated )?/i, ""),
    );
    if (!object) continue;
    const action = actions.find(([, re]) => re.test(m[1].toLowerCase()))![0];
    const flow: Flow =
      expense && switchCue
        ? "cost"
        : action === "筛选"
          ? "search"
          : action === "校对" || (model && wrong)
            ? "review"
            : "batch";
    return {
      flow,
      object,
      action,
      cue:
        flow === "cost"
          ? "价格压力下考虑替代"
          : model && wrong
            ? "提到自动化和处理错误，二者的关系待核"
            : frequent
              ? "反复执行操作"
              : "手工处理有阻碍",
    };
  }
}

type Lead = { e: Evidence; part: Signal; role: string };
type Seed = {
  key: string;
  plan: Plan;
  tasks: { title: string; ids: number[] }[];
  counters: number[];
  why: string;
  novel: true;
};

function design({ part, role, e }: Lead, work: string[]): Plan {
  const [name, deliver, alternative, billing, stop] = flows[part.flow];
  const subject = part.object;
  // 仅用于显示，不作为检索条件或归组键。
  const translations: Record<string, string> = {
    "song silence": "曲首静音",
    "schedule recalculation": "项目排期重算",
    "process control": "工业过程控制",
    "fight scene": "动作片段",
  };
  const label =
    translations[subject] ??
    subject
      .split(" ")
      .map((word) => (formats.test(word) ? word.toUpperCase() : word))
      .join(" ")
      .replace(/ input file$/, " 源文件")
      .replace(/ file$/, " 文件")
      .replace(/ test case$/, " 测试用例");
  const context = e.platform === "network" && /^([a-z]{2,24})\.stackexchange\.com$/.exec(new URL(e.url).hostname)?.[1];
  const community: Record<string, string> = {
    pm: "项目管理",
    ebooks: "电子出版",
    softwarerecs: "软件选型",
    freelancing: "自由职业",
    webapps: "网络应用",
  };
  const domain = role || (context ? (community[context] ?? context) : name);
  const channel = context
    ? context + " 问答社区"
    : e.platform === "github"
      ? "公开工单讨论"
      : e.platform === "hn"
        ? "Hacker News 同类讨论"
        : "原文所在社区";
  const action = work.join("、");
  // 转换类任务要同时描述输入和目标；只查 input file 会混进网页上传控件。
  const output =
    part.flow === "restore"
      ? /\b(?:convert|export|render|build)\b[^.!?]{0,70}\b(?:to|into|as) (?:an? )?([a-z]{2,8})\b/i.exec(e.text)?.[1]
      : undefined;
  const input = subject.split(" ")[0];
  const conversion =
    output && formats.test(input) && formats.test(output) && input !== output.toLowerCase() ? output.toLowerCase() : "";
  const leading =
    part.flow === "range" && /\bsilence\b/i.test(subject) && /\b(?:beginning|start|leading)\b/i.test(e.text);
  return {
    title: label + " · " + name,
    domain,
    search: conversion ? input + " " + conversion : leading ? "leading silence" : subject,
    buyer: role ? "原文自述：" + role + "，采购权限未知" : "需要" + action + "「" + label + "」的使用者，岗位待核",
    payer: "承担" + label + "返工成本的人；尚未核实预算或付款人。",
    job: "围绕 " + label + " 完成" + action + "，先弄清不可省略的判断。",
    current: "原文线索：" + part.cue + "。核实最近一次的输入、实际次数和代价。",
    promise: conversion
      ? "把 " + input.toUpperCase() + " 转为 " + conversion.toUpperCase() + " 前，先在副本试转，保留原稿并对照预览。"
      : leading
        ? "练习时自动定位第一个有效声音，记住循环起点，避免反复手动设置。"
        : "针对 " + label + "，" + deliver + "。",
    steps: ["选一份自有或脱敏的 " + label + " 样例", deliver, "确认结果并另存，不覆盖原始资料"],
    mvp: "只支持一种允许读取的输入格式。先做本地预览：" + deliver + "。",
    solo:
      "先把「" +
      action +
      "」做成可重放的本地脚本。" +
      (part.flow === "search" ? "只处理用户拥有或获准使用的素材。" : "不接手客户的生产系统。"),
    offer: billing + "；先验证是否有人愿意为第二次使用付费。",
    channel: "去" + channel + "查找「" + label + "」的独立案例。先确认社区规则，不自动联系。",
    edge: leading
      ? "先试播放器能否记住循环起点。裁掉静音不等于下次练习能直接从标记处开始。"
      : conversion
        ? "用副本分开输入、输出目录再试转。如果原稿不再丢失，就不必另做工具。"
        : "先试" + alternative + "。比较还剩多少例外，不能把求助帖等同于购买。",
    upkeep: "限制输入格式和例外范围。若" + stop + "，不承诺人工兜底。",
    resilience: "同一批 " + label + " 交给通用 AI 与固定规则各试一次，对照可复现性和错误。",
    experiment: "用同一份 " + label + " 样例，对照" + alternative + "，记录耗时、遗漏与人工复核次数。",
    stop: "找不到第二位独立使用者、" + stop + "，或免费办法已足够就停止。",
  };
}

export function mine(evidence: Evidence[], kept: ReadonlySet<string> = new Set()): Seed[] {
  const buckets = new Map<string, Lead[]>();
  const contrasts: Evidence[] = [];
  const seen = new Set<number>();
  for (const e of evidence) {
    if (
      seen.has(e.id) ||
      !publicFeeds.has(e.platform) ||
      e.manual ||
      e.withdrawn ||
      e.kind === "noise" ||
      !validLink(e.url) ||
      !e.threadId?.trim()
    )
      continue;
    seen.add(e.id);
    if (e.resolved || e.supplyLocked || e.kind === "counter" || e.kind === "supply") {
      contrasts.push(e);
      continue;
    }
    if (e.kind !== "pain" && (e.kind !== "related" || e.confirmed)) continue;
    const part = signal(e);
    if (!part) continue;
    const raw = roleOf(e.text.toLowerCase().replaceAll("’", "'"));
    const role =
      /^[a-z -]{0,46}(?:er|or|ist|ian|ant|architect|admin|chef|technician|clerk|staff|designer)$/.test(raw) &&
      e.text.includes(raw)
        ? raw
        : "";
    // 未自述岗位，不将同一对象上不同动作拼成同一种业务。
    const key = [part.flow, part.object, role || part.action].join(":");
    const bucket = buckets.get(key) ?? [];
    bucket.push({ e, part, role });
    buckets.set(key, bucket);
  }
  const found: Seed[] = [];
  for (const [identity, items] of buckets) {
    const people = new Set<string>(),
      posts = new Set<string>(),
      links = new Set<string>(),
      copies = new Set<string>();
    const selected: Lead[] = [];
    const keptStep = items.find((x) => x.role && kept.has("mine-" + alias(identity + ":" + x.part.action)))?.part
      .action;
    items.sort((a, b) => Number(b.e.kind === "pain") - Number(a.e.kind === "pain") || a.e.id - b.e.id);
    for (const lead of items) {
      if (keptStep && keptStep !== lead.part.action) continue;
      const { e } = lead;
      const author = e.authorKey?.trim();
      const post = e.platform + ":" + e.threadId;
      const link = identityKeyForUrl(e.url);
      const copy = e.text.toLowerCase().replace(/[^a-z]/g, "");
      if (!link || posts.has(post) || links.has(link) || copies.has(copy)) continue;
      if (!author || !knownAuthor(author) || people.has(author)) continue;
      selected.push(lead);
      people.add(author);
      posts.add(post);
      links.add(link);
      copies.add(copy);
      if (selected.length >= 8) break;
    }
    // 匿名描述只留一个待复核样本，不参加多例统计。
    if (!selected.length) selected.push(items.find((x) => x.part.action === keptStep) ?? items[0]);
    const first = selected[0],
      subject = first.part.object;
    const tasks = [...new Set(selected.map((x) => x.part.action))].map((action) => ({
      title: action + " " + subject,
      ids: selected.filter((x) => x.part.action === action).map((x) => x.e.id),
    }));
    const mention = new RegExp("\\b" + subject + "s?\\b", "i");
    const counters = contrasts
      .filter((e) => mention.test(e.text) && !unsafe.test(e.text))
      .sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || b.id - a.id)
      .slice(0, 4)
      .map((e) => e.id);
    const work = [...new Set(selected.map((x) => x.part.action))];
    const scope = first.role ? identity + ":" + work.toSorted().join(":") : identity;
    found.push({
      key: "mine-" + alias(scope),
      plan: design(first, work),
      tasks,
      counters,
      novel: true,
      why:
        selected.length === 1
          ? "仅一条自述。先找独立案例，不能推断复购。"
          : selected.length + " 个不同讨论及作者标识涉及同一对象和流程，是否有共同预算仍待核实。",
    });
  }
  return found
    .sort(
      (a, b) =>
        Number(kept.has(b.key)) - Number(kept.has(a.key)) ||
        b.tasks.flatMap((t) => t.ids).length - a.tasks.flatMap((t) => t.ids).length ||
        a.key.localeCompare(b.key),
    )
    .slice(0, 8);
}
