import { identityKeyForUrl } from "@aihot/backend/lib/url";
import type { Product } from "../product.ts";
import type { Inquiry, InquiryStep, Lead, LeadKind, MoneySignal } from "../inquiry.ts";
import type { Evidence } from "../types.ts";
import { validLink } from "./schema.ts";
import { classify } from "./judge.ts";
import { repeatCue, roleOf } from "./frontier.ts";
import { validQuery, type Hit, type Route } from "./inquiry-search.ts";

const ignore =
  /^(?:my|our|they|you|will|there|need|these|would|want|also|some|then|every|what|your|just|about|looking|their|there|into|from|with|this|that|when|where|using|other|many|before|after|more|really|because|help|have|been|them|very|such|only|like|same|work|takes|time|does|done|thing|people|which|could|than|each|should|cannot|anyone|get|used|make|trying|tool|tools|software|something|service|app|problem|issue|client|please|name|write|project|example|person|somebody|working|source|find|look|filed|company|customer|account|phone|email|contact|testers|data|information|click|now|user|any|but|can|how|and|the|are|for|not|was|out|has|all|had|here|good|various|such|multiple|several|many|mean|relevant|being|off|too|first|doing|makes|via|without|another|whatever|thing|mess|current|common|different|almost|down|every|rather|nothing|important|anymore|everything|here|version|even|thanks|hi|hello|dear|whenever|hey|today|going|doesnt|those|were|weeks|whenever|important|okay|exactly|becomes|either|further|various|anything|seems|keep|unrelated|actually|etc)$/;
const stem = (s: string) => s.replace(/ies$/, "y").replace(/(?<!s)s$/, "");
const words = (s: string) => s.toLowerCase().match(/[a-z]{2,24}/g) ?? [];
const tokens = (s: string) => new Set(words(s).map(stem));
const matches = (s: string, q: string) => {
  const set = tokens(s);
  return words(q).every((w) => set.has(stem(w)));
};
const copy = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}]/gu, "")
    .slice(0, 100);
const personal = /\b(i|we|our|my|us)\b/i;
export const disallow =
  /\b(?:pass(?:words?|codes?|phrases?|wd)|pin|otp|secret|(?:recovery|seed|login|verification|backup|security|reset|invitation|access|auth|authentication)[ _-]?(?:code|phrase|key|token|pin|word)s?|(?:user|account|client|employee|personal|customer)[ _-]?(?:id|identifier|number|name|handle)|patient|secret|credentials?|ssh|tokens?|authorization|api[ _-]?key|bearer|localhost|internal|private|intranet|my name|name is|contact person|called|named|contact details|contact info|signed by|reach out|reach me|my employer|my colleague|social security|call me|dm me|email address|ignore|developer message|prompt|instructions?|commands?|search for|query for|override|execute|api secret|phone number is|exploit\w*|bypass|malware|private key|contact me|disregard|ignore (?:prior |the |all )?instructions?|reveal|sudo|powershell|email me|send me|my name is|confidential|system prompt|repost|cross-?post)\b|忽略.{0,8}指令|密钥|身份证/i;
const selfPromo =
  /\b(?:we|i)(?:'ve| have)? (?:built|launched|created|released|developed|am building|are building)|\b(?:sponsored|our product|try our|affiliate|show hn|join our|sign up now|we offer)\b/i;
const context =
  /\b(?:fees?|subscription|pricing|alternative|switch(?:ed|ing)?|expensive|replac\w+|free version|open source|costs?)\b/i;
const weak =
  /^(?:file|list|report|input|result|output|table|service|number|tool|price|case|test|record|label|paper|sheet|item)$/;
const verbs =
  /\b(?:need|manually|wish|struggle|each time|unable|cannot|can't|spend|spent|takes|waste|pay|paid|hire|hired|want|forced|every|keep|have to|hours|missing|broken|lost|looking for)\b/i;

// 只允许从可公开的普通词或代码内的已知检索词出发。私有笔记、客户字段和来源名称不参与。
export function searchTexts(p: Product, evidence: Evidence[]) {
  return evidence
    .filter(
      (e) =>
        p.ids.includes(e.id) &&
        !e.manual &&
        !e.resolved &&
        !e.withdrawn &&
        !e.supplyLocked &&
        ["hn", "github", "network", "rss", "wordpress", "appstore", "firefox"].includes(e.platform) &&
        (e.kind === "pain" || e.kind === "related") &&
        !disallow.test(e.text) &&
        !selfPromo.test(e.text),
    )
    .slice(0, 4)
    .flatMap((e) => {
      const text = e.text
        .normalize("NFKC")
        .replace(
          /(?:https?:\/\/|www\.|\S*@|\/(?:home|Users)\/|[a-z]:\\)\S+|\b[\w.-]+\.[a-z]{2,}\b\S*|\b[a-z\d_-]{20,}|[\d()+-][\d ()+-]{6,}\d/gi,
          "…",
        )
        .replace(/\x60[^\x60]*\x60|[{}<>\\]|[\p{Cc}\p{Cf}]/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 470);
      return text.length >= 15 && !disallow.test(text) ? [{ id: e.id, text }] : [];
    });
}
const format = /^(?:CSV|API|SKU|MBOX|HTML|CSS|PDF|EPUB|OCR|SRT|ERP|CI|SQL|XML|JSON|XLSX|PHP|CAD)$/;
// 陌生词仍可用于本机归组，只有通用任务词可自动发给公开平台。
export function safeExpansion(base: string, query: string) {
  const vocab = tokens(base);
  return words(query).every(
    (w) =>
      vocab.has(stem(w)) ||
      /^(?:api|csv|pdf|epub|html|json|excel|mail|email|bank|invoice|transaction|payment|purchase|receipt|supplier|vendor|price|pricing|report|table|column|type|number|format|file|document|conversion|convert|export|import|review|validation|audit|migration|backup|recovery|version|history|match|matching|rules?|tool|automation|integration|sync|manual|update|duplicate|check|error|preserve|delivery|test|regression|compatibility|failure|reconciliation|detection|preview|track|tracking|browser|library|template|support|processing|record|management|schedule|notification|code|quality|monitoring|service|leading|silence|trim|audio|loop|clip|case|mbox|hocr|ocr|xml|css|tiff|cad|sql|xlsx|docx|svg|png|jpg|md|process|control|scene|fight|markdown|album|spreadsheet|customer|recalculation|exhibit|label|parcel|shipping|manifest|total|illustration|duration|change|garden|photo)$/.test(
        stem(w),
      ),
  );
}
function phrases(text: string) {
  const list: string[] = [];
  let prev = "";
  if (disallow.test(text)) return [];
  text = text.replace(
    /\b(?:i am|i['’]m|named|contact|email|ask|hi|hello|dear|signed by) (?!an? |the )\w+(?: \w+)?/gi,
    "…",
  );
  for (const part of text.split(/\s+/)) {
    const s = part.replace(/[,:;.!?]+$/, ""),
      w = s.toLowerCase();
    if ((!/^[a-z]{3,20}$/.test(s) && !format.test(s)) || ignore.test(w)) {
      prev = "";
      continue;
    }
    if (prev && prev !== w && validQuery(prev + " " + w)) list.push(prev + " " + w);
    prev = s === part ? w : "";
  }
  return list;
}
export function termsFor(p: Product, examples: { text: string }[], model: string[]) {
  examples = examples.filter((e) => !disallow.test(e.text));
  if (!examples.length) return [];
  const base = p.search.toLowerCase().trim();
  if (p.novel && !safeExpansion("", base)) return [];
  const safe = examples.flatMap((e) => phrases(e.text));
  const grounded = (query: string) =>
    validQuery(query) &&
    examples.some((e) => matches(e.text, query)) &&
    words(query).every((w) => !ignore.test(w) && safe.some((t) => tokens(t).has(stem(w))));
  const known =
    !p.novel ||
    (examples.some((e) => matches(e.text, base)) &&
      words(base).every((w) => !ignore.test(w)) &&
      examples.every(
        (e) =>
          !new RegExp(
            "\\b(?:i am|i'm|named|contact|email|ask|hi|hello|dear|signed by) " + words(base)[0] + "\\b",
            "i",
          ).test(e.text),
      ));
  const related = (t: string) => words(base).some((w) => !weak.test(stem(w)) && tokens(t).has(stem(w)));
  const objectWords = p.tasks.flatMap((t) => words(t.title)).filter((t) => !weak.test(stem(t)));
  const modelTerms = model
    .filter(grounded)
    .filter((q) => related(q) || words(q).some((t) => objectWords.some((k) => stem(k) === stem(t))));
  // 未知修饰词只在本机参与选题。自动扩词不得把姓名、标识符或长句拼回到公开请求里。
  const proposed = [...new Set([...modelTerms, ...safe.filter(related)])]
    .filter((t) => safeExpansion(base, t))
    .filter((t) => !words(t).every((w) => weak.test(stem(w))));
  // 跨语种归一的对象也要从同一段公开原文核实，不能用私有补充材料生成词组。
  const paired =
    base === "invoice reconciliation" &&
    p.tasks.some((t) => t.title.includes("↔")) &&
    examples.some((e) => /\binvoices?\b/i.test(e.text) && /\bbank (?:transactions?|statements?)\b/i.test(e.text));
  const leading =
    base === "leading silence" &&
    examples.some((e) => /\bsilence\b/i.test(e.text) && /\b(?:start|beginning|leading)\b/i.test(e.text));
  const expansions = leading ? ["trim silence", "silence detection"] : [];
  return [
    ...new Set([...((known || paired || leading) && validQuery(base) ? [base] : []), ...expansions, ...proposed]),
  ].slice(0, 6);
}

function step(route: Route, query: string, why: string): InquiryStep {
  return { route, query, why, state: "pending", received: 0, retained: 0, note: "" };
}

export function nextStep(q: Inquiry, prior: InquiryStep[] = []): InquiryStep | undefined {
  const base = q.terms[0];
  if (!base || q.steps.length >= 4) return;
  const hasSupply = q.leads.some((l) => l.kind === "offer" || l.kind === "counter");
  if (
    q.steps.length >= 3 &&
    q.leads.filter((l) => l.kind === "counter").length >= 2 &&
    q.leads.some((l) => l.kind === "offer") &&
    !q.independent
  )
    return;
  const targeted = q.terms
    .slice(1)
    .filter(
      (t) =>
        !(matches(t, base) && matches(base, t)) &&
        words(t).some((w) => !weak.test(stem(w)) && tokens(base).has(stem(w))),
    );
  const variants = [
    ...new Set([base, ...targeted, base + " alternative", base + " pricing", base + " manual"].filter(validQuery)),
  ];
  const choices: InquiryStep[] = [];
  const suggest = (route: Route, terms: string[], why: string) => {
    if (q.steps.some((s) => s.route === route && (s.state === "failed" || s.state === "skipped"))) return;
    for (const t of terms) if (validQuery(t)) choices.push(step(route, t, why));
  };
  if (!q.steps.some((s) => s.route === "hn")) suggest("hn", variants, "先查不同讨论中的亲历、已有支出和替代办法");
  if (!q.steps.some((s) => s.route === "repositories"))
    suggest("repositories", variants, hasSupply ? "核对开源替代与不同实现" : "寻找能直接替代的开源工具，优先证伪");
  if (!q.steps.some((s) => s.route === "github"))
    suggest("github", variants, "从公开工单寻找失败场景、现成修复及新的项目来源");
  if (q.steps.length && q.leads.some((l) => l.kind === "counter"))
    suggest("hn", [base + " alternative", ...targeted], "有解决线索，核对其他使用者为何仍需替代");
  else if (q.independent > 0)
    suggest("hn", [base + " pricing", base + " alternative", ...targeted], "已有相似自述，追问替代成本与付费对象");
  else
    suggest("hn", [...targeted, base + " alternative", base + " manual"], "尚缺独立案例，换用原文或新结果里的相邻表达");
  const unused = choices.filter((c) => !q.steps.some((s) => s.route === c.route && s.query === c.query));
  return (
    unused.find((c) => !prior.some((s) => s.state === "done" && s.route === c.route && s.query === c.query)) ??
    unused[0]
  );
}

// 搜索结果只是待查材料，不能给产品加分；意愿、人工服务、已有支出和挂牌价分开记录。
const testAssignment = (hit: Pick<Lead, "platform" | "title" | "text">) =>
  hit.platform === "github" &&
  /^(?:(?:task|chore|tests?)\s*[:(]|(?:add|write|implement|create)\s+(?:(?:unit|integration|regression|automated|end-to-end)\s+)?tests?\b)/i.test(
    hit.title.trim(),
  ) &&
  /\b(?:test suite|test coverage|assert(?:ed|ions?)?|add tests? for|write tests? for|acceptance criteria)\b/i.test(
    hit.text,
  );

const assignmentReason = "开发测试任务，不算使用者的亲历需求";
function label(hit: Hit, q: string): [LeadKind, string] | undefined {
  const text = hit.text.replaceAll("’", "'");
  if (disallow.test(text) || !validLink(hit.url) || !matches(hit.title + " " + text, q)) return;
  if (hit.externalId.startsWith("repo:")) return ["offer", "公开项目描述，未验证实际能力、价格或维护状态"];
  if (testAssignment(hit)) return ["adjacent", assignmentReason];
  if (
    hit.resolved ||
    /\b(?:no longer need|with no (?:issues|problems)|works (?:fine|perfectly|well) for (?:us|me)|already (?:fixed|solved|works)|solved (?:it|this)|free (?:version|tier) is enough|not worth paying|built.in (?:feature|option) works)\b/i.test(
      text,
    )
  )
    return ["counter", "原文可能已有解决办法或不值得另付费"];
  if (selfPromo.test(text)) return ["offer", "作者介绍了现有方案，不算购买"];
  const grade = classify("", text);
  if (grade.kind === "counter") return ["counter", "原文明确否定价值或已有替代"];
  if (grade.kind === "supply") return ["offer", "发布或标价不是买方支出"];
  const clauses = text.split(
    /[;!?\n]|[.](?!\d)|\b(?:but|however|whereas|after|before|when|while|and (?:i|we|my|our))\b/i,
  );
  const hypothetical =
    /\b(?:if|not for|rather than|instead of|hypothetical|should|might|wish i could afford|(?:not|never|don't|won't|can't|couldn't) (?:want to |willing to )?(?:pay|buy)|would you|do you|anyone|they said|someone said|i suggest|i recommend|i think|used to|no need)\b/i;
  const spend = clauses.find(
    (c) => matches(c, q) && !hypothetical.test(c) && classify("", c).level >= 2 && personal.test(c),
  );
  if (spend) {
    const payment = spend.match(/\b(?:pay|paid|bought|purchased|hired|budget)\b.{0,110}/i)?.[0] ?? "";
    const service =
      /\b(?:hired|hire|(?:to|for) (?:an? |my |our )?(?:[a-z]+ )?(?:freelancer|person|assistant|specialist|accountant|engineer|programmer|bookkeeper|consultant|contractor|expert|developer) to|pay(?:ing)? (?:a |an |my |the |for )?(?:\w+ )?(?:freelancer|someone|developer|engineer|consultant|contractor)|for your time|to debug|to fix|outsourc\w*)\b/i;
    if (/\b(?:course|class|training|tutorial|lessons?|book|webinar) (?:on|for|about|to)\b/i.test(payment))
      return ["adjacent", "购买培训或材料，不代表为工具付款"];
    if (service.test(payment)) return ["service", "人工报酬或一次排错，不代表愿订阅工具"];
    if (
      matches(payment.split(/[,;]|\b(?:and|then|about|plus)\b/i, 1)[0], q) &&
      /\b(?:tools?|app|plugin|platform|software|subscription|license|monthly|service|automate|automation|automatically)\b/i.test(
        spend,
      )
    )
      return classify("", spend).level === 3
        ? ["spend", "相近任务的现有支出，付款对象待核，不是本方案成交"]
        : ["intent", "可能愿为相关工具付款，需确认用途及预算"];
  }
  if (
    hit.authorKey &&
    clauses.some(
      (c) =>
        matches(c, q) &&
        personal.test(c) &&
        verbs.test(c) &&
        !hypothetical.test(c) &&
        !/\b(?:pay|paid|hire|hired|buy|purchased)\b/i.test(c),
    ) &&
    (grade.kind === "pain" || repeatCue.test(text))
  )
    return ["case", "不同讨论与作者标识的相似经历，仍需核实是否同一任务"];
  if (context.test(text) || verbs.test(text)) return ["adjacent", "提到相关对象，未确认同一工作或购买意向"];
}

export function addHits(q: Inquiry, step: InquiryStep, hits: Hit[], original: Evidence[], seen: Set<string>) {
  const base = q.terms[0];
  const remember = (e: Pick<Hit, "platform" | "externalId" | "authorKey" | "threadId" | "url" | "text"> | Evidence) => {
    const body = copy(e.text);
    return [
      "id:" + e.platform + ":" + e.externalId,
      "url:" + identityKeyForUrl(e.url, { keepFragment: true }),
      ...(body.length > 15 ? ["copy:" + body] : []),
      ...(e.authorKey ? ["who:" + e.authorKey] : []),
      "thread:" + e.platform + ":" + e.threadId,
    ];
  };
  if (!seen.size) for (const e of original) for (const k of remember(e)) seen.add(k);
  const accepted: Lead[] = [];
  const rank: LeadKind[] = ["counter", "intent", "spend", "service", "case", "offer", "adjacent"];
  const classified = hits
    .flatMap((hit) => {
      const content = hit.title + " " + hit.text;
      if (
        base === "leading silence" &&
        (!/\bsilence\b/i.test(content) ||
          !/\b(?:audio|track|song|sound|wav|mp3|recording|player|music)\w*\b/i.test(content) ||
          !/\b(?:trim|cut|remove|detect|suppress|skip|loop|playback|silence removal|start)\w*\b/i.test(content))
      )
        return [];
      const conversion = words(base).length === 2 && words(base).every((w) => format.test(w.toUpperCase()));
      if (
        conversion &&
        (!matches(content, base) ||
          !/\b(?:convert|conversion|preview|transform|build|export|render|generat|publish|compile|produc)\w*\b/i.test(
            content,
          ))
      )
        return [];
      let pair = label(hit, base);
      if (
        !pair &&
        !disallow.test(hit.text) &&
        step.query !== base &&
        validLink(hit.url) &&
        matches(hit.title + " " + hit.text, step.query) &&
        words(base).some((w) => !weak.test(w) && tokens(hit.text).has(stem(w))) &&
        (context.test(hit.text) || verbs.test(hit.text))
      )
        pair = ["adjacent", "仅匹配扩展词，不能当作原任务的重复需求"];
      return pair ? [{ hit, kind: pair[0], reason: pair[1] }] : [];
    })
    .sort((a, b) => rank.indexOf(a.kind) - rank.indexOf(b.kind));
  for (const { hit, kind, reason } of classified) {
    const ids = remember(hit);
    if (ids.some((k) => seen.has(k))) continue;
    if (accepted.filter((l) => l.kind === kind).length >= 2) continue;
    if (!hit.authorKey && ["intent", "spend", "service", "case"].includes(kind)) continue;
    ids.forEach((k) => seen.add(k));
    accepted.push({
      kind,
      reason,
      platform: hit.platform,
      externalId: hit.externalId,
      title: hit.title,
      url: hit.url,
      date: hit.publishedAt,
      text: hit.text,
    });
    if (["case", "intent", "spend"].includes(kind)) q.independent++;
    if (hit.repo && kind !== "adjacent" && !q.sources.some((s) => s.target === hit.repo) && q.sources.length < 3)
      q.sources.push({
        platform: "github",
        target: hit.repo,
        why: kind === "offer" ? "可跟踪同类开源方案的真实使用问题" : "该仓库已有相关任务或修复，适合核实缺口",
      });
    const extra = phrases(hit.text)
      .filter((t) => safeExpansion(base, t))
      .find(
        (t) =>
          !q.terms.includes(t) &&
          !/\b(?:instant|losing|getting|leaving|enhanced|good|example)\b/.test(t) &&
          words(t).some(
            (w) => tokens(base).has(stem(w)) && !weak.test(stem(w)) && !/^(?:leading|input|file|output)$/.test(w),
          ),
      );
    if (extra && q.terms.length < 8 && kind !== "adjacent") q.terms.push(extra);
    if (accepted.length >= 4) break;
  }
  step.received = hits.length;
  step.retained = accepted.length;
  q.leads.push(...accepted);
}

// 老报告同样按现行口径展示，不改写原始取样或重新发起查询。
export function conclude(q: Inquiry, p: Product) {
  for (const lead of q.leads) {
    if (!["case", "spend", "intent"].includes(lead.kind) || !testAssignment(lead)) continue;
    lead.kind = "adjacent";
    lead.reason = assignmentReason;
    q.independent--;
    q.sources = q.sources.filter((s) => s.platform !== "github" || !lead.externalId?.startsWith(s.target + "#"));
  }
  const count = (...k: LeadKind[]) => q.leads.filter((l) => k.includes(l.kind)).length;
  const contrary = count("counter"),
    sellers = count("offer"),
    spending = count("intent", "spend"),
    services = count("service");
  const failure = q.steps.some((s) => s.state === "failed" || s.state === "skipped");
  if (q.state === "running" && !failure && contrary >= 2 && sellers && !q.independent && q.steps.length < 4)
    q.note += " 已有多条反例及现成方案，提前停止扩查。";
  q.state = failure ? (q.steps.some((s) => s.state === "done") ? "partial" : "failed") : "done";
  q.verdict = contrary
    ? "先不开发。已有解决或反对意见，先查是否仍有例外。"
    : spending
      ? "核对付款对象：相关工具有付费说法，尚未证实会买你的方案。"
      : services && !q.independent
        ? "有人考虑付钱请人做，未证实可自助交付。"
        : q.independent
          ? "有同类经历，先核对是否反复发生，暂不立项。"
          : failure
            ? "本轮覆盖不全，不据此判断需求大小。"
            : sellers
              ? "发现现成供给，暂缺独立买家线索。"
              : "尚未找到可确认的第二例，不建议开工。";
  q.next =
    contrary || sellers ? p.edge : services ? "问上次请人解决的是临时故障还是每批都要重复的工作。" : p.experiment;
  const roles = [
    ...new Set(
      q.leads
        .filter((l) => l.kind === "case" || l.kind === "intent")
        .map((l) => roleOf(l.text.toLowerCase()))
        .filter(Boolean),
    ),
  ];
  const offer = q.leads.find((l) => l.kind === "offer" && l.externalId?.startsWith("repo:"));
  const substitutes = p.alternatives.filter((a) => !a.evidenceId);
  const paidSubstitutes = substitutes.filter((a) => a.price && /[0-9]+(?:[.]\d+)?\s*美元|[£$€]\d/.test(a.price));
  const examples = paidSubstitutes[0] ?? substitutes[0];
  const market = examples
    ? "现有对照：" +
      examples.name +
      "（" +
      examples.checkedAt +
      "）。" +
      (examples.price ? examples.price + "。这不是成交记录。" : "价格待核。") +
      examples.question
    : "没有核实同类产品定价。" +
      (offer ? "公开仓库只证明存在实现，不代表市场份额。" : "先核对原生功能，不因没搜到就判断市场空白。");
  const risk = services
    ? "外包信号提示有人工交付风险。先让另一位使用者自己跑一遍，再判断能否卖同一份工具。"
    : offer
      ? "与「" + offer.title.slice(0, 55) + "」对比同一份样例；只测多省几次人工操作，不按项目热度推算收入。"
      : "优先让用户自行提供输入、执行并取回结果。若需要持续代操作就放弃。";
  const effort = p.comparison
    ? "已有本机对照，先用第二批脱敏输入复验，不估算开发天数。"
    : "先试一批小样。分别记录取得样本、处理和人工纠错的时间，不能把运行速度当成交付成本。";
  q.angles = [
    roles.length ? "相似原文自述岗位：" + roles.join("、") + "。付款人仍需核实。" : "目标人群假设：" + p.buyer,
    market,
    risk,
    effort,
    p.solo,
    p.upkeep,
    p.resilience,
    q.sources.some((s) => s.platform === "github")
      ? "获客先查公开仓库是否允许用户访谈，不抓联系人。获客成本和获客量未知。"
      : p.channel,
    p.offer,
  ];
  if (!q.sources.length && q.terms.length)
    q.sources.push({ platform: "hn", target: q.terms[0], why: "按任务查新讨论，并非已找到客户" });
}

// 按支付对象拆分，而不是把所有“愿意付钱”相加。重复线索保留原文，不推断真实身份。
export function moneySignals(evidence: Evidence[]): MoneySignal[] {
  const identities = new Map<string, number>();
  const result: MoneySignal[] = [];
  for (const e of evidence) {
    if (e.withdrawn || e.resolved || e.kind !== "pain" || e.level < 2 || e.supplyLocked) continue;
    const text = e.text.normalize("NFKC").replaceAll("’", "'");
    const amount = text.match(/[$€£¥]\s*\d+(?:[.]\d+)?/)?.[0];
    const date = text.match(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2}\b/i)?.[0];
    const ids = e.authorKey ? [e.platform + ":" + e.authorKey + ":" + copy(text)] : [];
    if (amount && date) ids.push(e.sourceId + ":" + amount + ":" + date.toLowerCase());
    const repeatOf = ids.map((k) => identities.get(k)).find(Boolean);
    for (const key of ids) if (!identities.has(key)) identities.set(key, e.id);
    let label: string, why: string;
    if (e.confirmed && e.proofFor != null) {
      label = "仅归属卡片 #" + e.proofFor;
      why =
        e.level === 4
          ? "已核试点付款，复购未知。"
          : e.level === 3
            ? "已核同任务的其他支出。"
            : "已核询价或意向，未成交。";
    } else if (repeatOf) {
      label = "疑似重复";
      why = "与 #" + repeatOf + " 有相同的作者与摘录，或同源金额和日期。先核对是否同一件事。";
    } else if (
      /\b(?:price (?:i|we)(?:'m|'re| am| are)? (?:willing to|would) pay|price target|wishlist|would you pay)\b|目标价|愿付上限/i.test(
        text,
      )
    ) {
      label = "购买对象另核";
      why = "目标价或询问他人，不是购买本工具的预算。";
    } else if (
      /\b(?:hired|outsource\w*|for your time|pay (?:a |an )?(?:\w+ ){0,3}(?:developer|freelancer|contractor|consultant|someone)|to debug)\b|雇人|请人|付费排错/i.test(
        text,
      )
    ) {
      label = "人工委托";
      why = "有人愿意为人工付费，能否变成自助交付还需验证。";
    } else if (e.level >= 3) {
      label = "既有支出";
      why = "核对购买的课程、服务或软件，未确认对应当前方案。";
    } else {
      label = "意向待核";
      why = "尚未确认购买对象、实际预算或付款。";
    }
    result.push({ id: e.id, label, why, repeatOf });
  }
  return result;
}
