import type { Card, Dashboard, Evidence } from "../types.ts";
import { leadLabels } from "../inquiry.ts";
import { DAILY_LIMIT, dailySelection } from "../topic-routing.ts";
import { trialStats } from "../trial.ts";
import { assess } from "./judge.ts";
import { validLink } from "./schema.ts";
import { beijingDate, beijingTime, beijingMidnight, addDays } from "@aihot/contracts/time";

const actions = { verify: "继续验证", observe: "观察", pause: "暂停" };
const decisions = { watch: "观察", ready: "准备验证", testing: "验证中", paused: "暂停", dropped: "放弃" };
const states = {
  idle: "空闲",
  queued: "排队中",
  running: "采集中",
  ok: "成功",
  partial: "覆盖不完整",
  error: "失败",
  blocked: "受阻",
  limited: "限额暂停",
};
const levels = ["暂无已确认需求", "亲历痛点", "愿付或询价，未成交", "同任务已有支出", "本方案试点已付款，非复购证明"];

// 把输入限制为单行纯文本；只有报告自己能生成 Markdown 链接。
function plain(value: string, limit = 140) {
  const text = value
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, " ")
    .trim()
    .replace(/www\./gi, "www．")
    .replace(/[\\`*_{}[\]()<>#!~|&:@]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));
  const chars = [...text];
  return chars.length > limit ? chars.slice(0, limit).join("") + "…" : text || "待补";
}

function link(e: Evidence) {
  const href = new URL(e.url).href.replaceAll("&", "&amp;").replaceAll("(", "%28").replaceAll(")", "%29");
  const label = e.resolved || e.kind === "counter" ? "反例" : e.kind === "supply" ? "供给" : "原文";
  return `[${label}${e.confirmed ? "" : "·待核"}](${href})`;
}

const beijing = (time: number) => beijingDate(time) + " " + beijingTime(time);

export function renderReport(
  data: Pick<
    Dashboard,
    | "cards"
    | "evidence"
    | "sources"
    | "logs"
    | "generatedAt"
    | "changes"
    | "topics"
    | "coverage"
    | "sourceQuality"
    | "reviews"
    | "business"
  >,
  days: 1 | 7 = 1,
): string {
  const now = Date.parse(data.generatedAt);
  const today = beijing(now).slice(0, 10);
  const start = beijingMidnight(addDays(today, 1 - days)).getTime();
  const within = (date: string | null) => {
    const t = Date.parse(date ?? "");
    return t >= start && t <= now;
  };
  const isolated = new Set(data.sources.filter((s) => s.quarantined).map((s) => s.id));
  const evidence = new Map(
    data.evidence.filter((e) => !e.withdrawn && !isolated.has(e.sourceId)).map((e) => [e.id, e]),
  );
  const found = [...evidence.values()].filter((e) => within(e.discoveredAt));
  const history = found.filter((e) => e.historical).length;
  const fresh = found.filter((e) => !e.historical && e.publishedAt && Date.parse(e.publishedAt) <= now).length;
  const trial = trialStats(data);
  const { selected, due, picks } = dailySelection({ ...data, evidence: [...evidence.values()] }, trial?.followups);
  const sources = data.sources.filter((s) => s.kind !== "manual" && !s.archived && !s.marketContext);
  const contextSources=data.sources.filter(s=>s.marketContext&&!s.archived);
  const success = sources.filter(
    (s) => s.enabled && !s.quarantined && s.state === "ok" && within(s.lastSuccess) && !s.checkpoint,
  ).length;
  const lines = [
    `# 机会雷达 · ${days === 1 ? "日报" : "周报"}`,
    "",
    `北京时间 ${beijing(start)} 至 ${beijing(now)} · 私人复盘`,
    "",
    `本期净新发现 ${fresh} 条，历史回灌 ${history} 条，时间待核 ${found.length - history - fresh} 条。按首次发现统计，不代表新增买家。`,
    "",
  ];
  if (data.business) {
    const products = data.business.picks.flatMap((k) => data.business!.products.find((p) => p.key === k) ?? []);
    const ai = data.business.demand;
    if (ai)
      lines.push(
        `AI 初筛（含历史结果）：${ai.analyzed}/${ai.eligible} 条，${ai.found} 条可能描述本人困难。未核实，不计入付款。已失败 ${ai.failed} 条。`,
        "",
      );
    lines.push("## 今日产品假设 · " + products.length + " 项", "");
    if (!products.length) lines.push("今天没有足够的独立反馈，或候选已被排除。");
    for (const p of products) {
      lines.push(
        "### " + plain(p.title),
        "- 假设买家：" + plain(p.buyer) + "。可能付款者：" + plain(p.payer),
        "- 交付：" + plain(p.promise),
        "- 证据：" +
          p.threads +
          " 个讨论，" +
          p.people +
          " 个作者标识，已核实 " +
          p.assessment.people +
          " 位需求方；" +
          p.paymentHints.length +
          " 条付费线索待核。",
        ...(p.demand
          ? [`- AI 初判：${p.demand.support} 条疑似困难，${p.demand.contrary} 条可能是供给或已有解法。`]
          : []),
        "- 判断：" + plain(p.finding),
        "- 一个人做：" + plain(p.solo),
        "- 原文：" +
          [...new Set([...p.objections, ...p.recurring, ...p.paymentHints, ...p.ids])]
            .flatMap((id) => {
              const item = evidence.get(id);
              return item && validLink(item.url) ? ["#" + id + " " + link(item)] : [];
            })
            .slice(0, 3)
            .join(" · "),
        "- 现成方案：" +
          (p.alternatives
            .flatMap((o) => {
              if (o.evidenceId == null) return [plain(o.name, 70)];
              const source = evidence.get(o.evidenceId);
              return source && validLink(source.url) ? [plain(o.name, 70) + " " + link(source)] : [];
            })
            .join("、") || "待查"),
        ...(p.comparison ? ["- 免费替代实测：" + plain(p.comparison, 220)] : []),
        "- 收费设想：" + plain(p.offer),
        "- 先验证：" + plain(p.experiment),
        "- 何时停止：" + plain(p.stop),
        "",
      );
    }
    const inquiries = data.business.products.filter(
      (p) => p.inquiry && !p.assessment.blocked && p.feedback !== "dismiss",
    );
    if (inquiries.length) lines.push("## 自主调查 · 不计入已核付款", "");
    for (const p of inquiries) {
      const q = p.inquiry!;
      const progress = {
        done: "已完成",
        partial: "部分覆盖",
        failed: "未完成",
        queued: "排队中",
        running: "进行中",
        stopped: "已停止",
      }[q.state];
      lines.push(
        "### " + plain(p.title) + " · " + progress,
        "- " + plain(q.verdict || q.note),
        "- " +
          q.requests +
          " 次公开搜索，" +
          q.independent +
          " 条相似自述待核；检索词：" +
          (q.terms.map((t) => plain(t, 90)).join("、") || "暂无"),
        ...q.leads
          .filter((l) => validLink(l.url))
          .slice(0, 5)
          .map(
            (l) =>
              "- " +
              leadLabels[l.kind] +
              " · " +
              plain(l.title, 80) +
              " [原文](" +
              new URL(l.url).href.replaceAll("(", "%28").replaceAll(")", "%29") +
              ")",
          ),
        "- 核查：" + plain(q.next || p.experiment),
        "- 停止：" + plain(p.stop),
        "",
      );
    }
    const pending = data.business.products.filter(
      (p) => p.single && !p.cardId && !p.assessment.blocked && p.feedback !== "dismiss",
    );
    if (pending.length)
      lines.push(
        "## 待补证 · 不计入推荐",
        "",
        ...pending.map((p) => {
          const primary = evidence.get(p.ids[0]);
          return (
            "- " +
            plain(p.title) +
            (p.oldPost ? "（最近原文 " + p.oldPost + "，需重新核实）" : "") +
            "：" +
            plain(p.experiment) +
            (primary && validLink(primary.url) ? " " + link(primary) : "")
          );
        }),
        "",
      );
  } else if (picks.length) {
    lines.push("## 今日雷达 · " + picks.length + " 项", "");
    for (const { card, topic } of picks) {
      if (card)
        lines.push(
          `- ${card.recommended ? "推荐验证" : "到期复查"}｜${plain(card.title)}：${plain(card.nextStep || card.problem || card.rationale)}`,
        );
      else
        lines.push(
          `- 待核线索｜${plain(topic.title, 72)}：${topic.threads} 个讨论，${topic.ids.length} 条反馈。${plain(topic.draft.nextStep)}`,
        );
    }
  }
  lines.push("", "## 采集覆盖");
  if (trial)
    lines.push(
      "",
      `48 小时试跑（${trial.ended ? "已结束" : "进行中"}）：${beijing(Date.parse(trial.start))} 至 ${beijing(Date.parse(trial.end))}。完成至少一轮 ${trial.completed}/${trial.count} 个订阅，完成复采 ${trial.repeated} 个。期间去重收录 ${trial.seen} 条，首轮以后首次收到 ${trial.followups.size} 条。按原文时间核对：历史及日期不详 ${trial.history} 条，净新 ${trial.fresh} 条。`,
    );
  if (!sources.length) lines.push("", "覆盖不足：仅有手动导入或尚未添加采集源，不能判断新增需求。");
  else {
    if (success < sources.length) lines.push("", "覆盖不足：未完整采集不等于没有需求。");
    lines.push(
      "",
      `本期成功且当前完整：${success}/${sources.length} 个采集源。手动导入不算覆盖；今日请求预留不是费用或周累计。`,
      "",
    );
  }
  for (const s of sources) {
    const state = [
      !s.enabled && "已停用",
      s.quarantined && "已隔离",
      states[s.state],
      s.checkpoint && "有未完进度",
      s.state === "partial" && !s.checkpoint && plain(s.message),
      !within(s.lastSuccess) && "本期未成功",
    ]
      .filter(Boolean)
      .join(" · ");
    lines.push(
      `- ${plain(s.name)}：${state}；上次成功 ${s.lastSuccess ? beijing(Date.parse(s.lastSuccess)) : "无"}；请求预留 ${s.requests}/${s.requestLimit}`,
    );
  }

  if(contextSources.length){
    const permitted=contextSources.filter(s=>!s.quarantined&&!s.needsApproval&&s.state!=="blocked");
    const completed=permitted.filter(s=>within(s.lastSuccess)&&!s.checkpoint&&s.state==="ok");
    lines.push("","## 市场背景覆盖（非买家证据）","",
      `已配置 ${contextSources.length}，当前允许 ${permitted.length}，本期成功且当前完整 ${completed.length}；背景条目不计入净新需求、付款、机会评分或上述需求覆盖。完整背景与不完整批次见发现中心。`);
  }

  const quality = data.sourceQuality?.periods.find((p) => p.days === 7);
  if (quality) {
    const tracked = quality.sources.filter((s) => s.loggedRuns > 0).length;
    const completed = quality.sources.reduce((n, s) => n + s.complete, 0);
    const finished = quality.sources.reduce((n, s) => n + s.finishedRuns, 0);
    lines.push("", "近 7 天信源质量（私有）：",
      `新日志已结束批次完整 ${completed}/${finished}${finished ? "" : "（未知）"}，${tracked}/${quality.sources.length} 个来源有新批次记录。旧总批次与失败率未知；未覆盖不代表需求少。`,
      `本期已知日期的首关联证据跨源去重 ${quality.uniqueEvidence} 条，可归属首收录 ${quality.uniqueFirstCollected} 条（含回灌）；关联不代表新增买家。逐来源已核证据、重叠与请求预留见信源质量页。`);
  }

  const changes = (data.changes ?? []).filter((v) => within(v.changedAt) && evidence.has(v.evidenceId)).slice(0, 5);
  if (changes.length) {
    lines.push("", "## 供给变化（不是买家付款）", "");
    for (const change of changes) {
      const e = evidence.get(change.evidenceId)!;
      lines.push(`- ${plain(change.previous, 70)} → ${plain(change.current, 70)} ${validLink(e.url) ? link(e) : ""}`);
    }
  }
  if (days === 7 && data.coverage?.length) {
    const rows = data.coverage.slice(-7);
    lines.push(
      "",
      "## 过去七天的实际进度",
      "",
      `有成功采集的日期：${rows.filter((r) => r.sources > 0).length}/7；未覆盖的日期不代表零需求。`,
    );
    for (const r of rows)
      lines.push(
        `- ${r.date}：成功来源 ${r.sources}，净新增 ${r.arrived}，修订 ${r.revised}，复核 ${r.verified}，决定 ${r.actions}。`,
      );
  }
  function describe(card: Card) {
    const linked = card.evidenceIds
      .map((id) => evidence.get(id))
      .filter(
        (e): e is Evidence =>
          !!e &&
          (e.level < 2 || (e.proofFor === card.id && e.confirmed)) &&
          validLink(e.url) &&
          !/[\s<>\[\]\\]/.test(e.url),
      );
    const a = assess(card, linked, new Date(now));
    const primary =
      linked.find((e) => e.confirmed && e.authorKey && !e.resolved && e.kind === "pain" && e.level === a.level) ??
      linked.find((e) => e.kind === "pain") ??
      linked[0];
    const counter = linked.find((e) => e !== primary && (e.kind === "counter" || e.kind === "supply" || e.resolved));
    const refs = [primary, counter]
      .filter((e): e is Evidence => !!e)
      .map(link)
      .join(" · ");
    lines.push(
      "",
      `### ${plain(card.title)}`,
      "",
      `- 潜在买家：${plain(card.buyer)}`,
      `- 问题：${plain(card.problem)}`,
      `- 已核实 ${a.people} 人 / ${a.threads} 个讨论；E${a.level}（${levels[a.level]}）。${refs || "暂无可回查原文"}`,
      `- 现有方案：${plain(card.alternative)}`,
      `- 待核缺口：${plain(card.gap)}`,
      `- 下一步：${plain(card.nextStep)}`,
      `- 停止条件：${plain(card.stopRule, 800)}`,
    );
  }
  lines.push("", `## 当前推荐验证 · ${selected.length} 项`);
  if (!selected.length) lines.push("", "今天没有同时满足验证条件和当日新增已核证据要求的机会。");
  selected.forEach(describe);
  const watch = data.cards
    .filter((c) => !c.recommended && c.decision === "watch")
    .slice(0, DAILY_LIMIT - selected.length);
  if (watch.length) lines.push("", "## 观察中（不是推荐）");
  watch.forEach(describe);

  lines.push("", `## 到期复查 · ${due.length} 项`, "");
  for (const c of due)
    lines.push(
      `- ${plain(c.reviewOn!)} · ${plain(c.title)}（${decisions[c.decision]}）｜停止条件：${plain(c.stopRule, 800)}`,
    );
  if (!due.length) lines.push("暂无到期项。");

  const cards = new Map(data.cards.map((c) => [c.id, c]));
  const logs = data.logs
    .filter((l) => within(l.createdAt) && cards.has(l.cardId))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  lines.push("", `## 人工记录 · ${logs.length} 条${logs.length > 5 ? "（最近 5 条）" : ""}`, "");
  if (!logs.length) lines.push("本期未记录人工决定。");
  for (const log of logs.slice(0, 5))
    lines.push(
      `- ${beijing(Date.parse(log.createdAt))} · ${plain(cards.get(log.cardId)!.title)} · ${decisions[log.decision]}：${plain(log.note)}`,
    );
  if (data.reviews?.length) {
    lines.push("", "## 自报复盘", "");
    for (const v of data.reviews.filter((r) => r.day >= beijingDate(start) && r.day <= today)) {
      lines.push(`- ${v.day} · ${v.minutes} 分钟 · ${actions[v.action]}：${plain(v.finding, 500)}`);
    }
  }
  return lines.join("\n") + "\n";
}


// Private quick brief uses current evidence IDs and fixed verification actions,
// not original user identities, raw titles, or external executable instructions.
export function renderDiscoveryBrief(data:{start:string|null;end:string|null;raw:{status:string;completeSources:number;configured:number};context:{status:string;completeSources:number;configured:number};
  brief:{items:{type:string;id:number;reason:string;historical:boolean;publishedAt:string|null}[];readingTargetMinutes:number}}){
  const labels:Record<string,string>={observed:"有限窗口有完整批次",partial:"部分完成",incomplete:"未完整",unobserved:"尚无完整记录",unavailable:"无可读来源"};
  return ["","## 发现中心 · 今日≤5项私有核对（10分钟目标）","",
    `广域 ${labels[data.raw.status]??"未知"}（完整 ${data.raw.completeSources}/配置 ${data.raw.configured}）；背景 ${labels[data.context.status]??"未知"}（完整 ${data.context.completeSources}/配置 ${data.context.configured}）。背景不计入需求。`,
    ...(data.brief.items.length?data.brief.items.map(i=>`- ${i.type==="direction"?"人工方向":"规则线索"} #${i.id}：${plain(i.reason,120)}${i.historical?"（回灌）":i.type==="raw"&&!i.publishedAt?"（原文时间待核）":""}`):
      ["本次未选出具体核对事项，不代表没有市场需求；请检查实际来源覆盖。"]),
    "在本机发现中心按编号核对当前原文与证伪条件。未发送外部消息、未启动调查；以上不是验证结论。",""].join("\n");
}
