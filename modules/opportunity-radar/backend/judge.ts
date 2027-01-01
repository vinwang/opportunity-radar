import type { Assessment, Evidence, EvidenceKind, Factors, Opportunity } from "../types.ts";

export const WEIGHTS = {
  pain: 15,
  payment: 20,
  persistence: 10,
  reach: 15,
  gap: 10,
  delivery: 10,
  upkeep: 10,
  fit: 10,
} as const satisfies Record<keyof Factors, number>;

export const LABELS = {
  pain: "痛点真实性",
  payment: "付费证据",
  persistence: "持续性",
  reach: "获客可行性",
  gap: "竞争缺口",
  delivery: "自动交付",
  upkeep: "维护负担",
  fit: "个人匹配",
} as const satisfies Record<keyof Factors, string>;

// 标题标签和发布正文须同时匹配；评论不继承父帖标签。
export function releaseNotice(title: string, text: string) {
  if (!/^\[(?:new (?:plugin|extension|tool)|(?:plugin|extension|product) (?:release|update))\]/i.test(title.trim()))
    return;
  if (
    !/^(?:plugin|extension|tool) details\b|\bdemo page.{0,80}\bplugin page\b|\bv?\d+\.\d+(?:\.\d+)? is live\b.{0,180}\bwhat['’]s new\b/i.test(
      text.trim(),
    )
  )
    return;
  return { kind: "supply", level: 0, cost: false, reason: "发布帖介绍自己的产品或版本，仅用于核对市场供给" } as const;
}

export function classify(
  title: string,
  text: string,
  resolved = false,
): {
  kind: EvidenceKind;
  level: 0 | 1 | 2 | 3;
  cost: boolean;
  reason: string;
} {
  const s = `${title}\n${text}`
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("’", "'")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/^[ \t]*>.*$/gm, "")
    .replace(/[“"「][^”"」\n]*[”"」]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (
    resolved ||
    /已(?:经)?(?:解决|修复)|免费.{0,10}(?:就够|够用|可以解决)|\b(?:already fixed|fixed in v?\d|issue resolved|free (?:tier|version) is enough)\b/.test(
      s,
    )
  )
    return { kind: "counter", level: 0, cost: false, reason: "已关闭、修复或已有可用替代，需复查缺口" };
  const release = releaseNotice(title, text);
  if (release) return release;
  // 自制表格可能是真实绕路；附带推广动作时仍应先归为供给。
  const promotion =
    /自荐|欢迎试用|优惠码|限时优惠|点击(?:购买|下载)|佣金|返利|限时特价|\b(?:show hn|our (?:app|tool|product)|try (?:my|our)|promo code|buy now|sign up now|affiliate link|referral bonus|(?:per|for) referrals?|lifetime deal)\b/.test(
      s,
    );
  const launch =
    /我(?:们)?(?:做了(?!(?:一个|个)?(?:表格|电子表格))|(?:开发|推出|上线|发布)了)|\b(?:i|we)(?:'ve| have)? (?:built|made|launched|released|build|developed)(?! (?:a |an )?spreadsheet\b)/.test(
      s,
    );
  if (promotion || launch) return { kind: "supply", level: 0, cost: false, reason: "发布或推广产品，不算买家" };
  if (
    /转载|转发|有人说|据说|用户表示|客户表示|\b(?:repost|retweet|(?:someone|they|customers?|boss|he|she) said)\b/.test(
      s,
    )
  )
    return { kind: "noise", level: 0, cost: false, reason: "转述，需回查原始反馈" };
  if (
    /(?:不影响我|我并不介意|对我来说不是问题|对我没什么影响)|\b(?:(?:doesn't|don't|does not|do not) (?:really )?bother (?:us|me)|not (?:an issue|a problem) for (?:us|me)|i don't (?:really )?mind)\b/.test(
      s,
    )
  )
    return { kind: "counter", level: 0, cost: false, reason: "作者明确表示影响不大，不作为痛点或付款依据" };
  if (
    /不(?:愿|会|想|肯|打算|需要).{0,8}(?:付|花钱|买)|没(?:有)?(?:花钱|付钱|付款|付费|买过)|不值得|\b(?:not|never|\w+n't) (?:willing to |want to |need to |have to )?(?:pay|paid|buy|worth)\b/.test(
      s,
    )
  )
    return { kind: "counter", level: 0, cost: false, reason: "明确否定付费或价值，待复核" };

  const cost =
    /(?:花|耗|浪费|耽误|需要|手动|手工|我(?:们)?每[天周月次]).{0,14}[\d一二三四五六七八九十几半两]+\s*(?:分钟|小时|天|周)|返工|\b(?:spend|spent|waste|wasted|takes?|took|lose|lost) .{0,25}\b(?:minutes?|hours?|hrs?|days?|weeks?)\b/.test(
      s,
    );
  const paid =
    /我(?:们)?(?:公司|团队)?(?:已经|已|曾经|之前|刚|每月|一直)?(?:买了|购买了|雇了|付过|付了|付费(?:了|买|购买)|花了\s*[¥$]?\s*[1-9]\d*\s*(?:元|块|美元))/.test(
      s,
    ) ||
    /\b(?:i|we)(?:'ve| have)? (?:already |just |currently )?(?:bought|purchased|hired|paid for|(?:paid|pay) (?:[$€£]\s*)?[1-9]\d*)\b/.test(
      s,
    );
  const hypothetical = /(?:如果|假如|假设|要是)我|\bif (?:i|we)\b|(?:付了|买了|\bpaid\b)[^.!。]{0,50}\?/.test(s);
  const noSpend =
    /[$¥€£]\s*0(?:\.0+)?(?![.\d])|(?:\b0|零)\s*(?:元|美元|块|钱)|没有预算|\b(?:nothing|zero|no budget)\b/.test(s);
  const free = /免费|\bfree\b/.test(s);
  const amount = /[$¥€£]\s*[1-9]|[1-9]\d*\s*(?:元|块|美元)/.test(s);
  if (paid && !hypothetical && !noSpend && (!free || amount))
    return { kind: "pain", level: 3, cost: true, reason: "疑似买方自述已有支出，需确认是否同一任务" };
  const budget =
    /(?:我的|我们(?:的)?)预算\s*(?:为|是|:|约|有|在)?\s*[$¥￥]?\s*[1-9]/.test(s) ||
    /\b(?:(?:my|our) budget|(?:i|we) have a budget)\s*(?:is|:|of|up to)?\s*[$€£]?\s*[1-9]/.test(s);
  const asksOthers =
    /(?:你|有人|大家|谁|客户|用户).{0,8}愿(?:意)?付|愿(?:意)?.{0,16}(?:吗|么)\?|\b(?:we|i)(?:'ll| will) pay you\b/.test(
      s,
    );
  const intent =
    /(?:^|我(?:们)?|[,。!;])\s*愿(?:意)?(?:为此)?\s*(?:支付|付|花钱|出钱|[花出]\s*[\d¥$])|(?:请问|我想问).{0,8}(?:多少钱|怎么收费)/.test(
      s,
    ) ||
    /\b(?:i|we)(?:'d| would| will|'ll| am|'m| are|'re| can) (?:be )?(?:happy to |happily |willing to )?pay\b|how much (?:(?:does|would|will) (?:this|it) cost|do you charge)/.test(
      s,
    );
  if ((intent || budget) && !noSpend && !asksOthers && (!free || amount))
    return { kind: "pain", level: 2, cost, reason: "疑似愿付、询价或预算，非成交" };
  if (
    /\b(?:my|our) (?:[\w-]+ )?(?:workflow|automation|webhook)\b|我(?:们)?的(?:自动化)?工作流/.test(s) &&
    /\b(?:sent (?:the |my )?(?:same )?(?:emails?|messages?|notifications?) twice|sends? duplicate (?:emails?|messages?)|delivered twice)\b|漏发|重复发送/.test(
      s,
    )
  )
    return { kind: "pain", level: 1, cost, reason: "疑似亲历自动化漏发或重复发送，需核实实际送达记录" };
  const incident =
    /(?:失败|不可用|崩溃|卡死|丢失|闪退|无法保存|重复输入)|\b(?:crash(?:es|ed)?|broken|freezes?|hangs|disappear(?:ed|s)|lost my|cut off|no longer|does not respond|fail(?:s|ed|ure)?|corrupt(?:ed)?|skips|missed|missing|unexpected|impossible to|unable to|(?:(?:do|does|did)(?:n't| not)|can't|will not|won't) (?!know|think|want|plan|pay|need)\w+|stops working|stopped|no option)\b/.test(
      s,
    );
  if (
    incident &&
    /遇到|每次|之后|导致|操作|我的|\b(?:i|we|my|our|after|while|when|steps to reproduce|every|often|tried|using|during|expected|currently|install|following|intermittent|routinely)\b/.test(
      s,
    )
  )
    return { kind: "pain", level: 1, cost, reason: "描述了具体操作中的故障，需核对频率和代价" };
  if (
    cost ||
    /\b(?:i|we) (?:compare|match|cross-check|reconcile) [^.?!]{3,100} by hand\b/.test(s) ||
    /我(?:们)?(?:需要|希望|想要|无法|经常|不得不|做了(?:一个|个)?(?:表格|电子表格))|每次.{0,12}(?:都|手动)|手工|手动|\b(?:i|we) (?:need|wish|want|can't|cannot|have to|struggle|encountered|(?:built|made) (?:a |an )?spreadsheet to)\b|\bmanually\b/.test(
      s,
    )
  )
    return { kind: "pain", level: 1, cost, reason: "疑似亲历问题或人工绕路，待确认" };
  if (/售价|标价|涨价|定价|[$¥€£]\s*\d|\d\s*(?:美元|元|usd)|\bpricing\b/.test(s))
    return { kind: "supply", level: 0, cost: false, reason: "仅有价格线索，未见买家支出" };
  if (/建议|可否|希望|\b(?:could you|feature request|would be|how to|any way|is it possible)\b/.test(s))
    return { kind: "related", level: 0, cost: false, reason: "相关建议，未确认具体损失" };
  return { kind: "related", level: 0, cost: false, reason: "证据不足，请回查原文" };
}

export function suggestGroup(title: string, text: string): string | null {
  const s = `${title} ${text}`.normalize("NFKC").toLowerCase();
  const timing =
    /时码|时间轴|对时|强制对齐|\b(?:forced alignment|timecodes?)\b/.test(s) ||
    (/字幕|音频|\b(?:srt|subtitles?|captions?|audio)\b/.test(s) && /对齐|\b(?:sync|alignment|align|timing)\b/.test(s));
  const batch = /批量|整季|跨集|多个文件|\b(?:batch|bulk|season|multiple files)\b/.test(s);
  const groups = [];
  if (batch && timing) groups.push("批量时码处理");
  if (/术语|\b(?:glossary|terminology|consistent names)\b/.test(s)) groups.push("术语一致性");
  if (/\btokens?\b|令牌/.test(s) && /费用|成本|账单|用量|计费|\b(?:costs?|usage|billing|spend|budget)\b/.test(s))
    groups.push("Token 费用");
  if (/订单|\borders?\b/.test(s) && /对账|\breconcil(?:e|ing|iation)\b/.test(s)) groups.push("订单对账");
  if (/发票|\binvoices?\b/.test(s) && /对账|\breconcil(?:e|ing|iation)\b/.test(s)) groups.push("发票对账");
  if (/商品图|产品图|\bproduct (?:photos?|images?)\b/.test(s) && /尺寸|裁切|裁剪|\b(?:resiz\w*|crop\w*)\b/.test(s))
    groups.push("商品图片尺寸适配");
  return groups.length === 1 ? groups[0] : null;
}

function hasAnswer(value: string): boolean {
  const text = value
    .normalize("NFKC")
    .trim()
    .replace(/^(?:买家|渠道|缺口|竞品|替代|问题)\s*:\s*/, "");
  if (!/[\p{L}\p{N}]/u.test(text)) return false;
  if (/^(unknown|tbd|tbc|n\/a|none|not known|not found)\b/i.test(text)) return false;
  if (
    /^(?:目前|现在|暂时|仍然)?(?:未知|不详|不确定|暂不清楚|待(?:核|补|查|定|确认|调查|验证|填写)|暂无|(?:尚未|暂未|未|没(?:有)?)(?:触达|确认|找到|核实|验证)|找不到)/.test(
      text,
    )
  )
    return false;
  return !/(?:^无(?:明确|相关)?(?:渠道|买家|竞品|替代|资料|信息|证据)?|未知|待核(?:实|对)?|待确认|待定|待填写|尚不清楚)[.。!?…]*$/.test(
    text,
  );
}

export function assess(card: Opportunity, evidence: Evidence[], now = new Date()): Assessment {
  const people = new Set<string>();
  const threads = new Set<string>();
  const platforms = new Set<string>();
  const counters = new Set<number>();
  const latest = new Map<string, number>();
  let level: Assessment["level"] = 0;
  let hasCost = false;
  for (const e of evidence) {
    if (!e.confirmed || e.withdrawn || !e.url.trim() || (e.proofFor != null && e.proofFor !== card.id)) continue;
    if (e.resolved || e.kind === "counter" || e.kind === "supply") {
      counters.add(e.id);
      continue;
    }
    if (e.kind !== "pain" || !e.authorKey?.trim()) continue;
    people.add(e.authorKey);
    if (e.threadId.trim()) threads.add(`${e.platform}:${e.threadId}`);
    platforms.add(e.platform);
    if (e.level > level) level = e.level;
    hasCost ||= e.cost;
    const published = Date.parse(e.publishedAt ?? "");
    if (published <= now.getTime() && published > (latest.get(e.authorKey) ?? -Infinity))
      latest.set(e.authorKey, published);
  }
  // 按原文时间去重，回灌和追加评论不能虚增独立人数。
  const recent = (days: number) => [...latest.values()].filter((t) => t >= now.getTime() - days * 86_400_000).length;

  let score = 0,
    unknown = 0;
  for (const key of Object.keys(WEIGHTS) as (keyof Factors)[]) {
    const rating = card.ratings[key];
    if (rating == null) unknown += WEIGHTS[key];
    else score += rating * WEIGHTS[key];
  }
  const missing: string[] = [];
  if (card.decision === "paused" || card.decision === "dropped") missing.push("已暂停或放弃，需人工重新开启");
  if (card.decision === "testing") missing.push("已在验证中，不重复推荐");
  if (people.size < 3) missing.push("需至少 3 位可区分、有原文的已确认需求方");
  if (threads.size < 2) missing.push("需至少 2 个独立讨论");
  if (!hasCost) missing.push("缺少已确认的真实时间或金钱成本");
  if (!counters.size) missing.push("需核实至少一条反例、修复或替代供给");
  if (level < 2) missing.push("未见已确认的 E2 及以上证据，仅建议访谈或观察");
  if (!hasAnswer(card.buyer) || !hasAnswer(card.problem)) missing.push("需说明买家与具体问题");
  if (!hasAnswer(card.channel) || card.ratings.reach === 0) missing.push("需确认合法可用的触达渠道");
  if (!hasAnswer(card.alternative) || !hasAnswer(card.gap) || card.ratings.gap === 0)
    missing.push("需说明现有方案仍未解决的缺口");
  if (card.ratings.delivery === 0) missing.push("需排除持续人工定制");
  if (card.ratings.upkeep === 0) missing.push("需将维护负担降到可承受范围");
  if (!hasAnswer(card.nextStep) || !hasAnswer(card.stopRule)) missing.push("需补齐验证动作及停止条件");
  return {
    people: people.size,
    threads: threads.size,
    platforms: platforms.size,
    level,
    hasCost,
    counterCount: counters.size,
    score,
    unknown,
    eligible: !missing.length,
    missing,
    trend: { d7: recent(7), d30: recent(30), d90: recent(90) },
  };
}
