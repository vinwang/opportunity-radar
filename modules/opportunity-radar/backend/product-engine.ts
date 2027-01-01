import { createHash } from "node:crypto";
import { beijingDate } from "@aihot/contracts/time";
import { identityKeyForUrl } from "@aihot/backend/lib/url";
import { knownAuthor, type Card, type Evidence, type Source, type Topic } from "../types.ts";
import type { Business, Product, Plan } from "../product.ts";
import {
  evaluateProduct,
  rankProducts,
  type Preference,
  type Evaluation,
  type FeedbackReason,
} from "../product-fit.ts";
import { alternativesFor } from "./alternatives.ts";
import { frontier, repeatCue, semanticTasks } from "./frontier.ts";
import { mine } from "./mining.ts";
import { moneySignals } from "./inquiry-logic.ts";
import { designs, openPlan } from "./plans.ts";
import { validLink } from "./schema.ts";
import { publicExcerpt } from "./demand.ts";
import { localReady } from "./local-research.ts";
import { classify } from "./judge.ts";

export const MODEL_NAME = "Qwen3-1.7B · MLX 4-bit · 复核 v2";
export type Setting = Evaluation & {
  productKey: string;
  domain: string;
  version: number;
  reason: FeedbackReason | null;
};
export type ResearchRow = {
  productKey: string;
  evidenceRevisions: Record<string, number>;
  state: Product["analysis"]["state"];
  result: Product["analysis"]["result"] | null;
  note: string;
  model: string;
  finishedAt: Date | null;
};
type Seeds = {
  key: string;
  plan: Plan;
  tasks: Product["tasks"];
  counters: number[];
  why: string;
  novel: boolean;
};
type Library = { evidence: Evidence[]; cards: Card[]; topics: Topic[]; sources: Source[] };

function inContext(key: string, e: Evidence) {
  return (
    key !== "subtitle-handoff" ||
    /字幕|srt\b|subtitle(?:s|edit)?\b|captions?\b|timed text|substation alpha/i.test(e.title + " " + e.text)
  );
}

function usable(e: Evidence) {
  return (
    !e.withdrawn &&
    validLink(e.url) &&
    !!e.threadId &&
    !e.supplyLocked &&
    !e.resolved &&
    (e.kind === "pain" || e.kind === "related") &&
    !/^(?:dependency dashboard|renovate dashboard)\b/i.test(e.title) &&
    !/this issue lists renovate updates and detected dependencies/i.test(e.text)
  );
}

function likelyCase(e: Evidence) {
  return (
    e.kind === "pain" &&
    (e.confirmed || (e.demand?.kind !== "solved" && e.demand?.kind !== "supply")) &&
    knownAuthor(e.authorKey) &&
    (e.confirmed || !/\b(?:local test|synthetic example|test fixture|demo only)\b|本地测试|仅作演示/i.test(e.text))
  );
}

function independent(cases: Evidence[]) {
  return (
    new Set(cases.map((e) => e.authorKey)).size > 1 && new Set(cases.map((e) => e.platform + ":" + e.threadId)).size > 1
  );
}

function legacyMatch(card: Card, ids: number[], visible: Map<number, Evidence>) {
  if (card.productKey) return false;
  if (ids.every((id) => card.evidenceIds.includes(id))) return true;
  const demand = card.evidenceIds.filter((id) => visible.has(id));
  return demand.length >= 2 && demand.every((id) => ids.includes(id));
}

function seeds(data: Library, lookup: Map<number, Evidence>, kept: ReadonlySet<string>): Seeds[] {
  const used = new Set<number>();
  const result: Seeds[] = [];
  // 任务按交付对象组合，必须有原始证据，绝不凭设计模板生成空卡。
  for (const [base, recipe] of Object.entries(designs)) {
    const { tasks: labels, ...plan } = recipe;
    const groups = data.topics.filter((t) => t.actionable && labels.includes(t.title));
    const addresses = new Set<string>(),
      copies = new Set<string>();
    const tasks = groups.flatMap((t) => {
      const ids = t.ids.filter((id) => {
        const e = lookup.get(id);
        if (!e || !inContext(base, e)) return false;
        const address = identityKeyForUrl(e.url, { keepFragment: true });
        const copy = e.text
          .normalize("NFKC")
          .toLowerCase()
          .replace(/https?:\/\/\S+|[^\p{L}\p{N}]/gu, "");
        if (!address || addresses.has(address) || (copy.length >= 42 && copies.has(copy))) return false;
        addresses.add(address);
        copies.add(copy);
        return true;
      });
      return ids.length ? [{ title: t.title, ids }] : [];
    });
    const ids = tasks.flatMap((t) => t.ids);
    const pain = ids.filter((id) => lookup.get(id)?.kind === "pain");
    if (!pain.length || new Set(ids.map((id) => lookup.get(id)!.platform + ":" + lookup.get(id)!.threadId)).size < 2)
      continue;
    const quotes =
      base !== "import-guard"
        ? []
        : pain
            .map((id) => lookup.get(id)!)
            .filter(
              (e) =>
                likelyCase(e) &&
                /\b(?:vendor|supplier|purchas(?:e|ing)|procurement)s?\b|供应商|采购/i.test(e.text) &&
                /\b(?:prices?|quot(?:e|ation)s?|inventory|part numbers?|SKUs?)\b|报价|单价|库存|料号/i.test(e.text),
            );
    // 通用 CSV 与供应商报价是不同的交付；不能把原卡的试点付款或否决迁给另一种产品。
    if (base === "import-guard" && kept.has("supplier-import") && !quotes.length) continue;
    const vertical = base === "import-guard" && !kept.has(base) && (independent(quotes) || kept.has("supplier-import"));
    const key = vertical ? "supplier-import" : base;
    const covered = pain.every((id) => data.cards.some((c) => c.productKey !== key && c.evidenceIds.includes(id)));
    if (covered && !data.cards.some((c) => c.productKey === key || legacyMatch(c, ids, lookup))) continue;
    if (vertical) {
      for (const task of tasks) task.ids = task.ids.filter((id) => quotes.some((q) => q.id === id));
    }
    tasks.forEach((task) => task.ids.forEach((id) => used.add(id)));
    result.push({
      key,
      plan:
        key === "import-guard"
          ? {
              ...plan,
              title: "CSV 导入预检工具",
              buyer: "反复导入表格且容易遇到自动转换错误的人",
              payer: "预算决定者待核实",
              promise: "在导入表格前找出会被改写的编号和日期，让用户不用每次都手动重设列格式。",
              job: "导入表格时发现类型误判，并保留可复用规则。",
              current: quotes.length
                ? "有反馈提到供应商数据。先核实其他用户是否也在处理报价和料号，不把整组都当成采购人员。"
                : "待核实是否每次导入前还要手动核对格式。",
              steps: ["选择脱敏样表", "核对列类型并标记被改写的内容", "导出结果和例外行"],
              experiment: "找两批实际表头，数一数列序变了几次、每次重设要多久。格式固定，直接用免费设置。",
              channel: "从原始讨论中核对是否有允许招募的用户渠道。",
              edge: "按字段名复用规则是否比按列号设置更省时？还要对照 Power Query 等现成模板。",
              offer: "先按一个模板试卖；没有稳定复用就不测试订阅。",
              upkeep: "只支持一种标准导入流程，避免逐份文件定制。",
            }
          : plan,
      tasks,
      counters: groups.flatMap((t) => t.counterIds),
      novel: false,
      why:
        tasks.length > 1
          ? "这些任务可能发生在同一交付流程，需要核实是否由同一人负责、同一预算付款。"
          : "不同讨论都涉及这一步。仅说明任务相似，不证明所有人都需要同一个产品。",
    });
  }
  const unknown = frontier(data.evidence, kept);
  for (const card of data.cards) {
    if (!card.productKey?.startsWith("frontier-") || unknown.some((f) => f.key === card.productKey)) continue;
    const prior = frontier(
      data.evidence.filter((e) => card.evidenceIds.includes(e.id)),
      kept,
    ).find((f) => f.key === card.productKey);
    if (prior) unknown.unshift(prior);
  }
  for (const f of unknown) {
    if ((!kept.has(f.key) && f.ids.some((id) => used.has(id))) || f.ids.some((id) => !lookup.has(id))) continue;
    f.ids.forEach((id) => used.add(id));
    result.push({
      key: f.key,
      plan: openPlan(f, lookup.get(f.ids[0])!),
      tasks: f.tasks,
      counters: f.counterIds,
      why: f.why,
      novel: true,
    });
  }
  const extra = mine(
    data.evidence.filter(
      (e) => !used.has(e.id) && (lookup.has(e.id) || e.kind === "supply" || e.kind === "counter" || e.resolved),
    ),
    kept,
  );
  for (const seed of extra) {
    const ids = seed.tasks.flatMap((t) => t.ids);
    if (!ids.length || ids.some((id) => !lookup.has(id) || used.has(id))) continue;
    ids.forEach((id) => used.add(id));
    result.push(seed);
  }
  const unassigned = [...lookup.values()].filter((e) => !used.has(e.id));
  for (const f of semanticTasks(unassigned, kept)) {
    const item = lookup.get(f.ids[0])!;
    const plan = openPlan(f, item);
    // 小模型可能把讨论背景当成困难。展示选中对象所在的原句，不让生成的故事替代证据。
    const object = item.demand!.object;
    const text = publicExcerpt(item).replace(/\s+/g, " ");
    const quote = text.split(/(?<=[.!?。！？])\s*/).find((s) => s.toLowerCase().includes(object)) ?? text;
    const title =
      item.type === "post" ? publicExcerpt({ ...item, text: item.title }).replace(/^(?:\[[^\]]{1,40}\]:? *)+/, "") : "";
    plan.title = title && title.length <= 90 ? title : object + " · 需求待核";
    plan.domain = "任务核查";
    plan.buyer = f.role || "遇到这一步困难的人，岗位待核实";
    plan.job = "对照原文核实「" + object + "」在实际流程中哪里受阻。";
    const clipped = text.endsWith(quote) && item.text.length > text.length && !/[.!?。！？]$/.test(quote);
    plan.promise = "原文 #" + item.id + "：“" + quote + (clipped ? "…" : "") + "”";
    plan.current = plan.promise;
    plan.steps = ["核对原帖与实际操作", "用脱敏样例复现障碍", "对照免费方案记录遗漏和人工耗时"];
    plan.mvp = "只验证一个可独立复现的步骤，不预设需要新软件。";
    plan.experiment =
      "从原文 #" + item.id + " 找出上次实际失败的操作，换用现成方案复测。若仍要返工，再找另一位使用者核对。";
    result.push({ key: f.key, plan, tasks: f.tasks, counters: [], why: f.why, novel: true });
  }
  return result;
}

const paymentSubjects: Record<string, RegExp> = {
  "workflow-receipts": /\b(?:workflow|webhook|automation|email|delivery)\w*\b|工作流|自动化|漏发|重发|邮件/i,
  "import-guard": /\b(?:csv|spreadsheet|column|import)\w*\b|表格|列类型|导入/i,
  "supplier-import": /\b(?:vendor|supplier|inventory|price file|part number)\w*\b|供应商|价格表|库存|料号/i,
  "subtitle-handoff": /\b(?:subtitle|caption|srt|timecode|glossary)\w*\b|字幕|术语|时码/i,
  "php-preflight": /\b(?:php|plugin|wordpress)\b|插件|站点升级/i,
  "edit-preflight": /\b(?:export|video|footage|editing)\w*\b|剪辑|导出|付费素材/i,
  "note-recovery": /\b(?:notes?|backup|recovery|restore)\b|笔记|恢复|备份/i,
};
function paymentInTask(key: string, plan: Plan, e: Evidence) {
  if (e.kind !== "pain" || e.level < 2 || e.confirmed || e.proofFor != null) return false;
  const text = (e.type === "post" ? e.title + "。" : "") + e.text;
  return text
    .normalize("NFKC")
    .split(/[;\n!?。]|[.](?!\d)|\b(?:but|while|however|and (?:my|our|i|we))\b|但是|不过/i)
    .some(
      (s) => (paymentSubjects[key]?.test(s) ?? s.toLowerCase().includes(plan.search)) && classify("", s).level >= 2,
    );
}

function stamp(e: Evidence) {
  return Date.parse(e.publishedAt ?? e.updatedAt ?? "") || 0;
}
export function evidenceVersions(p: Pick<Product, "ids" | "counterIds">, byId: Map<number, Evidence>) {
  return Object.fromEntries([...p.ids, ...p.counterIds].map((id) => [String(id), byId.get(id)?.revision ?? 0]));
}
export function signature(key: string, revisions: Record<string, number>) {
  return createHash("sha256")
    .update(JSON.stringify([key, revisions]))
    .digest("hex")
    .slice(0, 24);
}

export function productsFor(
  data: Library,
  settings: Setting[],
  research: ResearchRow[],
  now: Date,
  modelReady = localReady(),
  modelName = MODEL_NAME,
): Business {
  const byId = new Map(data.evidence.map((e) => [e.id, e]));
  const settingsByKey = new Map(settings.map((s) => [s.productKey, s]));
  const reports = new Map(research.map((r) => [r.productKey, r]));
  const expanded = new Set(data.sources.filter((s) => s.kind === "explore" || s.kind === "network").map((s) => s.id));
  const products: Product[] = [];
  const supply = data.evidence.filter((e) => e.kind === "counter" || e.kind === "supply" || e.resolved);
  const visible = new Map(data.evidence.filter(usable).map((e) => [e.id, e]));
  const kept = new Set(data.cards.flatMap((c) => (c.productKey ? [c.productKey] : [])));
  for (const s of settings) if (s.reason || s.risks.length || Object.keys(s.ratings).length) kept.add(s.productKey);
  for (const seed of seeds(data, visible, kept)) {
    const { key, plan, tasks } = seed;
    const ids = [...new Set(tasks.flatMap((t) => t.ids))];
    const demand = ids.map((i) => byId.get(i)!);
    const authors = new Set(demand.map((d) => d.authorKey).filter(knownAuthor));
    const anonymous = demand.filter((d) => !knownAuthor(d.authorKey)).length;
    const threads = new Set(demand.map((e) => e.platform + ":" + e.threadId)).size;
    const generated = key.startsWith("demand-");
    // 同一帖可以有不同的任务。AI 只能在按其动作和对象归组的方向补充未命中规则的案例。
    const cases = demand.filter(
      (e) =>
        likelyCase(e) ||
        (generated &&
          !e.confirmed &&
          knownAuthor(e.authorKey) &&
          (e.demand?.kind === "repeat" || e.demand?.kind === "pain")),
    );
    const judgments = demand.flatMap((e) =>
      e.demand && !e.confirmed && (generated || e.kind === "pain") ? [e.demand.kind] : [],
    );
    const semantic =
      judgments.length || generated
        ? {
            support: judgments.filter((k) => k === "pain" || k === "repeat").length,
            repeat: judgments.filter((k) => k === "repeat").length,
            contrary: judgments.filter((k) => k === "solved" || k === "supply").length,
            generated,
          }
        : undefined;
    const single = !independent(cases);
    const direct = data.cards.find((c) => c.productKey === key);
    // 旧卡重叠用于导航与防重，不代表两种业务的交易相同。
    const saved = direct ?? data.cards.find((c) => legacyMatch(c, ids, visible));
    const matched = new Map<string, Product["alternatives"][number]>();
    const relevantSupply = key === "subtitle-handoff" ? supply.filter((e) => inContext(key, e)) : supply;
    for (const t of tasks) {
      const competitors = alternativesFor(
        t.title,
        t.ids.map((id) => byId.get(id)!),
        relevantSupply,
        now,
        seed.novel ? plan.search : "",
      );
      for (const o of competitors) matched.set(o.url, o);
    }
    const alternatives = [...matched.values()].slice(0, 7);
    const counterIds = [
      ...new Set([...seed.counters, ...alternatives.flatMap((a) => (a.evidenceId ? [a.evidenceId] : []))]),
    ]
      .filter((id) => {
        const e = byId.get(id);
        return (
          e &&
          inContext(key, e) &&
          !e.withdrawn &&
          (e.kind === "counter" || e.resolved || e.kind === "supply") &&
          validLink(e.url)
        );
      })
      .slice(0, 10);
    const setting = settingsByKey.get(key);
    const evaluation: Evaluation = { ratings: setting?.ratings ?? {}, risks: setting?.risks ?? [] };
    // 已保存产品只有实际关联到卡上的反馈能计入确认等级，未确认和交叉付款仅作提示。
    const scoped = demand.filter((e) => !saved || saved.evidenceIds.includes(e.id));
    const assessment = evaluateProduct(scoped, evaluation, now, direct?.id);
    const revisions = evidenceVersions({ ids, counterIds }, byId);
    const fingerprint = signature(key, revisions);
    const row = reports.get(key);
    const current =
      row &&
      signature(key, row.evidenceRevisions) === fingerprint &&
      (row.model === modelName ||
        (row.state === "ready" &&
          (row.model === MODEL_NAME ||
            /^(?:OpenAI|https:\/\/[A-Za-z0-9._~:/-]+) · [A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(row.model))));
    const broken =
      current &&
      row.state === "ready" &&
      (!row.result?.refs?.length ||
        !ids.includes(row.result.refs[0]) ||
        !row.result.refs.every((id) => ids.includes(id) || counterIds.includes(id)));
    const analysis: Product["analysis"] = broken
      ? { state: "failed", model: modelName, note: "引用不再有效，旧分析已隐藏。", finishedAt: null }
      : current
        ? {
            state: row.state,
            model: row.model,
            note: row.note,
            finishedAt: row.finishedAt?.toISOString() ?? null,
            ...(row.state === "ready" && row.result ? { result: row.result } : {}),
          }
        : {
            state: "idle",
            model: modelName,
            finishedAt: null,
            note: row ? "模型或依据已更新，请重新研究。" : "尚未启动研究。",
          };
    const paymentHints = demand.filter((e) => paymentInTask(key, plan, e)).map((e) => e.id);
    const recurring = cases.filter((e) => repeatCue.test(e.text)).map((e) => e.id);
    const serviceOnly =
      paymentHints.length > 0 &&
      paymentHints.every((id) =>
        /\b(?:debug|fix|troubleshoot|hire|hiring|freelancer|consultant|developer)\b|排错|排障|修复|请人|雇人/i.test(
          byId.get(id)!.text,
        ),
      );
    const objections = counterIds.filter((id) => {
      const e = byId.get(id)!;
      return e.confirmed && (e.kind === "counter" || e.resolved);
    });
    const published = demand
      .map((e) => Date.parse(e.publishedAt ?? ""))
      .filter((t) => Number.isFinite(t) && t <= now.getTime());
    const lastPost = Math.max(...published);
    const oldPost = lastPost > 0 && lastPost < now.getTime() - 365 * 86400000 ? beijingDate(lastPost) : null;
    const finding = objections.length
      ? "先不开发：有已核反证，先检查现成办法是否已经够用。"
      : single
        ? "还没找到两位不同作者在不同讨论里自述同一痛点，先补证。"
        : serviceOnly
          ? "付费说法涉及人工服务，不能据此推断有人愿意买工具。"
          : recurring.length
            ? "原文提到重复操作，先验证现有办法能否省掉这一步。"
            : paymentHints.length
              ? "有未核实的付费说法，需分清买的是什么。"
              : "多条反馈涉及相似操作，还不知道问题会不会反复发生。";
    products.push({
      ...plan,
      demand: semantic,
      key,
      tasks,
      ids,
      counterIds,
      paymentHints,
      recurring,
      finding: oldPost
        ? "最近有日期的原帖为 " +
          oldPost +
          (published.length < demand.length ? "，另有原文日期未知。" : "。") +
          "先确认今天是否仍有同样困难。" +
          finding
        : finding,
      oldPost,
      serviceOnly,
      objections,
      assessment,
      alternatives,
      evaluation,
      analysis,
      fingerprint,
      feedback: setting?.reason ?? null,
      version: setting?.version ?? 0,
      cardId: saved?.id,
      threads,
      people: authors.size,
      anonymous,
      single,
      novel: seed.novel,
      sourceNames: [...new Set(demand.map((e) => e.sourceName))],
      why: seed.why + (demand.length > 1 ? " 同一作者的重复描述不算多个需求方。" : ""),
      rankReason: "",
    });
  }
  const votes: Preference[] = settings.flatMap((s) =>
    s.reason ? [{ key: s.productKey, domain: s.domain, reason: s.reason }] : [],
  );
  const latest = (p: Product) => Math.max(...p.ids.map((id) => stamp(byId.get(id)!)));
  const fresh = (p: Product) =>
    p.ids.some((id) => {
      const e = byId.get(id)!;
      return !e.historical && Date.parse(e.discoveredAt) > now.getTime() - 86400000;
    });
  // 未核的付费话术只能改变查证顺序，不增加评分。
  products.sort(
    (a, b) =>
      Number(!!a.objections.length) - Number(!!b.objections.length) ||
      Number(!!a.demand?.contrary) - Number(!!b.demand?.contrary) ||
      Number(!!b.demand?.repeat) - Number(!!a.demand?.repeat) ||
      Number(!!b.demand?.support) - Number(!!a.demand?.support) ||
      Number(!!b.recurring.length) - Number(!!a.recurring.length) ||
      Number(!!b.paymentHints.length && !b.serviceOnly) - Number(!!a.paymentHints.length && !a.serviceOnly) ||
      Number(fresh(b)) - Number(fresh(a)) ||
      Number(!!b.paymentHints.length) - Number(!!a.paymentHints.length) ||
      Number(b.novel) - Number(a.novel) ||
      latest(b) - latest(a),
  );
  const pool = products.filter((p) => !p.single && !p.cardId);
  const picks = rankProducts(pool, votes, 5);
  for (const p of products) {
    p.rankReason =
      picks.find((r) => r.key === p.key)?.rankReason ??
      (p.single
        ? "待补独立证据"
        : p.assessment.blocked
          ? "已触发排除条件"
          : p.cardId
            ? "已在机会库"
            : p.feedback === "dismiss"
              ? "已按你的反馈隐藏"
              : "候补方向");
    if (p.demand?.contrary) p.rankReason += "。本机 AI 提示可能有现成方案或供给，降低同等条件下的优先级。";
    else if (p.demand?.support) p.rankReason += "。同等条件下，AI 发现的具体困难优先核对，不增加证据分。";
  }
  return {
    products,
    picks: picks.map((p) => p.key),
    money: moneySignals(data.evidence),
    modelReady,
    modelName,
    exploratory: data.evidence.filter((e) => (e.sourceIds ?? [e.sourceId]).some((id) => expanded.has(id)) && usable(e))
      .length,
  };
}
