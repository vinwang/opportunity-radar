import assert from "node:assert/strict";
import test from "node:test";
import { marked } from "marked";
import { renderReport } from "../backend/report.ts";
import { summarizeSourceQuality } from "../backend/source-quality.ts";
import { baselineFacts, demandComparisons, importantChanges, visibleEvents } from "../backend/card-followup.ts";
import type { Card, DecisionLog, Evidence, Source } from "../types.ts";

const generatedAt = "2026-12-26T16:05:00Z";
const empty = { generatedAt, cards: [], sources: [], evidence: [], logs: [] };
const source: Source = {
  id: 1,
  name: "工单",
  kind: "github",
  target: "owner/repo",
  query: "",
  state: "ok",
  enabled: true,
  lastSuccess: generatedAt,
  lastAttempt: generatedAt,
  nextAt: null,
  intervalHours: 12,
  message: "内部诊断",
  total: 8,
  lastNew: 3,
  lastChanged: 2,
  requests: 4,
  requestLimit: 36,
  checkpoint: false,
  blockedUntil: null,
};
const card: Card = {
  id: 1,
  title: "对时",
  buyer: "字幕组",
  problem: "整季重复操作",
  channel: "公开招募",
  alternative: "编辑器",
  gap: "逐集重开",
  nextStep: "访谈",
  stopRule: "必须全看就停",
  decision: "watch",
  rationale: "",
  reviewOn: null,
  ratings: {},
  updatedAt: generatedAt,
  recommended: false,
  evidenceIds: [1, 2, 3, 4, 5],
  assessment: {
    people: 3,
    threads: 2,
    platforms: 1,
    level: 4,
    hasCost: true,
    counterCount: 1,
    score: 0,
    unknown: 100,
    eligible: true,
    missing: [],
    trend: { d7: 3, d30: 3, d90: 3 },
  },
};
const log: DecisionLog = {
  id: 1,
  cardId: 1,
  decision: "watch",
  note: "等待答复",
  createdAt: generatedAt,
  score: 0,
  unknown: 100,
  level: 4,
};

function item(id: number, changes: Partial<Evidence> = {}): Evidence {
  return {
    id,
    sourceId: 1,
    platform: "github",
    externalId: "私有原生编号",
    threadId: "A",
    type: "post",
    url: `https://example.org/thread#${id}`,
    title: "原帖标题",
    text: "敏感原文",
    authorKey: "未知身份",
    publishedAt: generatedAt,
    discoveredAt: generatedAt,
    updatedAt: null,
    historical: false,
    revision: 1,
    withdrawn: false,
    resolved: false,
    kind: "pain",
    level: 1,
    cost: false,
    reason: "原始摘录",
    confirmed: true,
    group: null,
    proofFor: null,
    manual: false,
    sourceName: "工单",
    seenAt: generatedAt,
    ...changes,
  };
}

test("以北京自然日计数，首次发现与原文发布分开；七天包含当天而非向前 168 小时", () => {
  const old = (id: number, time: string) => item(id, { discoveredAt: time, publishedAt: time });
  const data = {
    ...empty,
    sources: [source],
    evidence: [
      old(1, "2026-12-26T16:00:00Z"),
      old(2, "2026-12-26T15:59:59Z"),
      old(3, "2026-12-20T16:00:00Z"),
      old(4, "2026-12-20T15:59:59Z"),
      old(5, "2026-12-26T16:05:01Z"),
      item(6, { historical: true, publishedAt: "2022-01-01T00:00:00Z" }),
      item(7, { publishedAt: "2026-12-26T15:59:59Z" }),
      item(8, { publishedAt: null }),
    ],
  };
  const day = renderReport(data);
  assert.match(day, /北京时间 2026-12-27 00:00 至 2026-12-27 00:05/);
  assert.match(day, /净新发现 2 条，历史回灌 1 条，时间待核 1 条/);
  assert.doesNotMatch(day, /覆盖不足/);
  const week = renderReport(data, 7);
  assert.match(week, /北京时间 2026-12-21 00:00/);
  assert.match(week, /净新发现 4 条，历史回灌 1 条/);
});

test("断源、停用、隔离、无源与成功但无发现不同；不披露内部诊断", () => {
  assert.match(renderReport(empty), /覆盖不足/);
  const report = renderReport({
    ...empty,
    sources: [
      { ...source, state: "error", lastSuccess: "2026-12-26T15:30:00Z" },
      { ...source, id: 2, enabled: false },
      { ...source, id: 3, state: "limited", checkpoint: true },
      { ...source, id: 4, quarantined: true },
      { ...source, id: 5, kind: "manual" },
    ],
    cards: [card],
    evidence: [item(1, { withdrawn: true }), item(2, { sourceId: 4 })],
  });
  assert.match(report, /覆盖不足/);
  assert.match(report, /失败.*上次成功 2026-12-26 23:30；请求预留 4\/36/);
  assert.match(report, /已停用/);
  assert.match(report, /限额暂停.*未完进度/);
  assert.match(report, /已隔离/);
  assert.match(report, /净新发现 0 条/);
  assert.doesNotMatch(report, /内部诊断|example.org|敏感原文/);
});

test("不借用其他卡的付费、自标等级或未经确认的订单；仅输出本卡安全原文", () => {
  const data = {
    ...empty,
    cards: [card],
    logs: [log],
    evidence: [
      item(1, { level: 4, proofFor: 2 }),
      item(2, { level: 3, proofFor: 1, confirmed: false }),
      item(3, { level: 2, proofFor: 1 }),
      item(4, { kind: "counter", level: 0 }),
      item(5, { withdrawn: true }),
    ],
  };
  const report = renderReport(data);
  assert.match(report, /推荐验证 · 0 项/);
  assert.match(report, /观察中（不是推荐）/);
  assert.match(report, /E2（愿付或询价，未成交）/);
  assert.match(report, /thread#3.*thread#4/);
  assert.doesNotMatch(report, /E[34]|thread#[125]|未知身份|私有原生编号|原始摘录|敏感原文/);
});

test("最多五张显式推荐；到期按北京时间，人工日志按报告窗口", () => {
  const data = {
    ...empty,
    cards: [
      ...[1, 2, 3, 4, 7, 8].map((id) => ({ ...card, id, title: `选择${id}`, recommended: true })),
      { ...card, id: 5, title: "今天到期", reviewOn: "2026-12-27" },
      { ...card, id: 6, title: "明天到期", reviewOn: "2026-12-28" },
    ],
    logs: [log, { ...log, id: 2, note: "昨天复核", createdAt: "2026-12-26T15:59:59Z" }],
  };
  const report = renderReport(data);
  assert.match(report, /推荐验证 · 5 项/);
  assert.match(report, /选择7/);
  assert.match(report, /今天到期.*必须全看就停/);
  assert.match(report, /等待答复/);
  assert.doesNotMatch(report, /明天到期|选择8|昨天复核/);
  assert.match(renderReport(data, 7), /昨天复核/);
});

test("按 Markdown 实际渲染检查：不接受外部文本中的图片、链接、标题、HTML 和含凭据链接", () => {
  const attack =
    "\n# 篡改\n<img src=x onerror=boom> [外链](https://evil.invalid/) ![x](file:///etc/passwd) www.evil.invalid";
  const report = renderReport({
    ...empty,
    sources: [{ ...source, name: attack }],
    cards: [{ ...card, title: attack, nextStep: attack }],
    logs: [{ ...log, note: attack }],
    evidence: [
      item(1, { url: "javascript:alert(1)" }),
      item(2, { url: "https://example.org/?token=SECRET" }),
      item(3, { url: "https://example.org/)[x](https://evil.invalid/" }),
      item(4, { url: "https://example.org/page(2)?a=1&b=2#anchor", confirmed: false }),
    ],
  });
  const html = marked.parse(report, { async: false });
  assert.doesNotMatch(html, /<img|<h1>篡改|href="(?:https:\/\/evil|javascript:)|file:\/\/\/|SECRET/);
  assert.equal(html.match(/<a /g)?.length, 1);
  assert.match(html, /href="https:\/\/example\.org\/page%282%29\?a=1&amp;b=2#anchor"/);
});

test("信源质量只按可见首次关联去重，本期当前已核证据不借用其他卡片付款，旧批次分母未知", () => {
  const now = new Date(generatedAt);
  const sources = [source, { ...source, id: 2 }, { ...source, id: 3, quarantined: true }, { ...source, id: 4 }];
  const e = [
    item(1, { firstSourceId: 1, sourceIds: [1, 2], authorKey: "a", text: "原问题 A 真实困难", level: 3, proofFor: card.id }),
    item(2, { firstSourceId: 2, sourceId: 2, sourceIds: [2], authorKey: "b", text: "另一原问题 B 的困难", threadId: "B", level: 4, proofFor: card.id }),
    item(3, { firstSourceId: 1, sourceIds: [1], authorKey: "c", kind: "counter", level: 0 }),
    item(4, { firstSourceId: 1, sourceIds: [1], authorKey: "d", level: 3, proofFor: 999 }),
    item(5, { firstSourceId: 3, sourceId: 3, sourceIds: [3], authorKey: "e" }),
    item(6, { firstSourceId: null, sourceIds: [1], authorKey: null }),
    item(7, { firstSourceId: 1, sourceIds: [1], authorKey: "f", withdrawn: true }),
    item(8, { firstSourceId: 1, sourceIds: [1], authorKey: "g", confirmed: false }),
    item(9, { firstSourceId: 1, sourceIds: [1], authorKey: "h", discoveredAt: "2026-12-20T15:59:59Z", historical: true }),
    item(10, { firstSourceId: 1, sourceIds: [1], authorKey: "i", discoveredAt: "2026-12-20T16:00:00Z", historical: true }),
  ];
  const origins = e.flatMap((x) => x.sourceIds!.map((sourceId) => ({
    sourceId, evidenceId: x.id, firstSeenAt: sourceId === 2 && x.id === 1 ? now : null,
  })));
  origins.push(origins[0]); // Duplicate join must not double count one origin.
  const result = summarizeSourceQuality(sources, e, [{ ...card, evidenceIds: [1, 2, 3, 4] }], origins, [
    { sourceId: 1, startedAt: now, finishedAt: now, outcome: "complete" },
    { sourceId: 1, startedAt: now, finishedAt: now, outcome: "partial" },
    { sourceId: 1, startedAt: now, finishedAt: null, outcome: null },
  ], [{ sourceId: 1, first: now }], [
    { sourceId: 2, day: "2026-12-27", count: 2 },
  ], [
    { sourceId: 1, day: "2026-12-27", outcome: "ok", count: 2 },
    { sourceId: 1, day: "2026-12-27", outcome: "not_sent", count: 1 },
  ], now);
  const [week, month] = result.periods;
  const [a, b, hidden, noData] = week.sources;
  assert.equal(a.completeRate, .5);
  assert.equal(a.finishedRuns, 2);
  assert.equal(a.running, 1);
  assert.equal(a.fullWindowTracked, false);
  assert.equal(a.requestReservations, 3);
  assert.equal(a.notSent, 1);
  assert.equal(b.completeRate, null);
  assert.equal(b.legacyComplete, 2);
  assert.equal(hidden.evidence, null);
  assert.equal(noData.completeRate, null);
  assert.equal(noData.evidence?.reviewRate, null);
  assert.equal(a.evidence?.observed, 5);
  assert.equal(a.evidence?.undatedAssociations, 1);
  assert.equal(a.evidence?.historical, 1);
  assert.equal(a.evidence?.priorSpend, 1);
  assert.equal(a.evidence?.pilotPaid, 0);
  assert.equal(a.evidence?.counter, 1);
  assert.equal(a.evidence?.secondCase, 1); // #4 is confirmed on another card only.
  assert.equal(b.evidence?.overlap, 1);
  assert.equal(b.evidence?.pilotPaid, 1);
  assert.equal(week.uniqueEvidence, 6);
  assert.equal(month.uniqueEvidence, 7);
});

test("相同人工身份跨平台不变成第二人，完全重复的原文不构造第二例；未知或未来原文日期不算历史回灌", () => {
  const asOf = new Date(generatedAt);
  const evidence = [
    item(1, { firstSourceId: 1, sourceIds: [1], authorKey: "same-manual-alias", text: "第一个痛点", historical: true, publishedAt: null }),
    item(2, { firstSourceId: 1, sourceIds: [1], authorKey: "same-manual-alias", platform: "hn", threadId: "B", text: "第二个痛点", historical: true, publishedAt: "2027-01-01T00:00:00Z" }),
    item(3, { firstSourceId: 1, sourceIds: [1], authorKey: "other", threadId: "C", text: "第一个痛点" }),
  ];
  const origins = evidence.map((e) => ({ sourceId: 1, evidenceId: e.id, firstSeenAt: asOf }));
  const result = summarizeSourceQuality([source], evidence, [
    { ...card, evidenceIds: [1, 2] }, { ...card, id: 2, evidenceIds: [1, 3] },
  ], origins, [], [], [], [], asOf).periods[0].sources[0].evidence!;
  assert.equal(result.authors, 2);
  assert.equal(result.secondCase, 0);
  assert.equal(result.historical, 0);
  assert.equal(result.firstTimeUnknown, 2);
  assert.equal(result.fresh, 1);
});

test("首收录来源解除关联后重建按当前关联时间计数，不虚增首收录、净新或其他源重叠", () => {
  const now = new Date("2027-01-01T05:00:00Z");
  const discoveredAt = "2026-11-20T05:00:00Z";
  const reattachedAt = new Date("2026-12-31T05:00:00Z");
  const e = item(1, { firstSourceId: 1, sourceIds: [1, 2], discoveredAt, publishedAt: discoveredAt });
  const sources = [source, { ...source, id: 2 }];
  const summarize = (firstSeenAt: Date | null) => summarizeSourceQuality(
    sources, [e], [], [
      { sourceId: 1, evidenceId: 1, firstSeenAt },
      { sourceId: 2, evidenceId: 1, firstSeenAt: null },
    ], [], [], [], [], now,
  );
  for (const period of summarize(reattachedAt).periods) {
    const [original, alternate] = period.sources;
    assert.equal(original.evidence?.observed, 1);
    assert.equal(original.evidence?.firstCollected, 0);
    assert.equal(original.evidence?.fresh, 0);
    assert.equal(original.evidence?.overlap, 0);
    assert.equal(original.evidence?.undatedAssociations, 0);
    assert.equal(alternate.evidence?.observed, 0);
    assert.equal(alternate.evidence?.undatedAssociations, 1);
    assert.equal(period.uniqueEvidence, 1);
    assert.equal(period.uniqueFirstCollected, 0);
  }
  for (const period of summarize(null).periods) {
    assert.equal(period.sources[0].evidence?.observed, 0);
    assert.equal(period.sources[0].evidence?.undatedAssociations, 0); // legacy original discovery time is known
    assert.equal(period.sources[1].evidence?.undatedAssociations, 1);
    assert.equal(period.uniqueEvidence, 0);
  }
});

test("机会样本比较使用完整北京时间等长窗口、实际覆盖和当前人工标签，拒绝回灌或基期零的伪增长", () => {
  const now = new Date("2027-01-31T05:00:00Z");
  const original = (id: number, date: string, changes: Partial<Evidence> = {}) =>
    item(id, { publishedAt: date, discoveredAt: date, authorKey: "person-" + id, threadId: "discussion-" + id,
      text: "实际困难 " + id, firstSourceId: 1, sourceIds: [1], ...changes });
  const prior = original(1, "2027-01-17T16:00:00Z");
  const a = original(2, "2027-01-23T16:00:00Z"); // 北京 24 日零时为当前窗口起点
  const b = original(3, "2027-01-25T09:00:00Z");
  const mirror = original(4, "2027-01-26T09:00:00Z", { text: a.text });
  const same = original(5, "2027-01-27T09:00:00Z", { platform: "hn", authorKey: b.authorKey });
  const today = original(6, "2027-01-30T16:00:00Z"); // 今日单列
  const scope = { ...card, evidenceIds: [1,2,3,4,5,6] };
  const coverage = [
    { sourceId: 1, day: "2027-01-18", complete: 2, incomplete: 0, legacy: 0 },
    { sourceId: 1, day: "2027-01-25", complete: 2, incomplete: 0, legacy: 0 },
  ];
  const track = [{ sourceId: 1, first: new Date("2026-10-01T00:00:00Z") }];
  const base = [prior,a,b,mirror,same,today];
  const calc = (items: Evidence[], history = coverage, hidden = false) => demandComparisons(scope, items, [source], history, track, now, hidden);
  const result = calc(base);
  const week = result.comparisons[0];
  assert.equal(week.current.start, "2027-01-23T16:00:00.000Z");
  assert.equal(week.previous.end, week.current.start);
  assert.equal(week.current.end, "2027-01-30T16:00:00.000Z");
  assert.equal(week.previous.authors, 1);
  assert.equal(week.current.authors, 2);
  assert.equal(week.current.threads, 2);
  assert.equal(week.current.originalRows, 4);
  assert.equal(week.change, 1);
  assert.equal(result.today.authors, 1);
  assert.equal(result.comparisons[1].change, null); // 30 日前窗无覆盖
  assert.equal(calc(base, [{...coverage[0]}, {...coverage[1],complete:3}]).comparisons[0].change, null);
  assert.equal(calc(base, coverage, true).comparisons[0].change, null);
  assert.equal(calc(base.map((e) => e.id === 1 ? {...e, confirmed:false} : e)).comparisons[0].change, null);
  const late = original(1, "2026-12-01T00:00:00Z", { discoveredAt: a.discoveredAt, historical:true });
  const lateResult = calc([late,a,b,mirror,same,today]).comparisons[0];
  assert.equal(lateResult.current.backfill, 1);
  assert.equal(lateResult.previous.authors, 0);
  assert.equal(lateResult.change, null);
  const unknown = calc([{...prior,publishedAt:null},a,b,mirror,same,today]);
  assert.equal(unknown.unknownPublished, 1);
  assert.equal(unknown.comparisons[0].change, null);
});

test("重要变化只按实际新核别名、同卡付款等级和反证；确认、镜像、暂停、撤回及时消除重复提醒", () => {
  const ts = new Date(generatedAt);
  const a = item(1, { authorKey:"a", threadId:"A", text:"原始具体困难甲", level:1 });
  const b = item(2, { authorKey:"b", threadId:"B", text:"原始具体困难乙", level:1 });
  assert.equal(importantChanges(1, null, a, []).length, 1);
  assert.equal(importantChanges(1, a, {...a, reason:"改写同一理由", revision:2}, [b]).length, 0);
  assert.equal(importantChanges(1, null, {...b, authorKey:a.authorKey, platform:"hn"}, [a]).length, 0);
  assert.equal(importantChanges(1, null, {...b, text:a.text}, [a]).length, 0);
  assert.equal(importantChanges(1, null, {...b, threadId:a.threadId}, [a]).length, 0);
  const demand = importantChanges(1, null, b, [a])[0];
  const intent = {...b, level:2 as const, proofFor:1};
  const intentEvent = importantChanges(1, b, intent, [a])[0];
  assert.equal(intentEvent.kind, "intent");
  const spend = {...intent, level:3 as const};
  const paid = importantChanges(1, intent, spend, [a])[0];
  assert.equal(paid.kind, "spend");
  assert.equal(importantChanges(2, b, spend, [a]).length, 0);
  const counter = importantChanges(1, null, {...a, kind:"counter", level:0}, [b])[0];
  assert.equal(counter.kind, "counter");
  const rows = [demand,intentEvent,paid].map((event) => ({ eventKey:event.key, cardId:1, evidenceId:2,
    kind:event.kind, baseline:false, occurredAt:ts, dueOn:null, acknowledgedAt:null }));
  const c = {...card, reviewOn:"2026-12-27"};
  const get = (items = [a,spend], saved = c, recorded = rows, excluded = new Set<string>()) =>
    visibleEvents(saved, items, recorded, excluded, ts);
  const first = get();
  assert.deepEqual(first.filter((v) => v.pending).map((v) => v.kind).sort(), ["demand","due","spend"]);
  assert.equal(first.find((v) => v.kind === "due")?.recordedAt, null);
  assert.equal(get([a,{...spend,revision:99}], {...c,title:"修改标题"}).find((v) => v.kind === "due")?.key, first.find((v) => v.kind === "due")?.key);
  assert.equal(get([a], c).filter((v) => v.pending).length, 1);
  assert.equal(get([a,spend], {...c,decision:"paused"}).length, 0);
  assert.equal(get([a,spend], {...c,productKey:"excluded"}, rows, new Set(["excluded"])).length, 0);
  const acknowledged = rows.map((r) => ({...r, acknowledgedAt:ts}));
  assert.deepEqual(visibleEvents(c,[a,spend],acknowledged,new Set(),ts).filter((e) => e.pending).map((e) => e.kind),["due"]);
});

test("历史已核事实去重基线没有发生或确认时间，E4 基线同时保护低级支付与原证据键", () => {
  const a = item(1,{authorKey:"known",threadId:"a",text:"已知需求",level:4,proofFor:1});
  const b = item(2,{authorKey:"known",threadId:"b",text:"同一人另一条",level:1});
  const rows = baselineFacts(1,[a,b]);
  assert.equal(rows.filter((r) => r.kind === "demand").length,3); // 一个语义键、两条确切证据键
  assert.equal(rows.filter((r) => r.kind === "intent").length,2);
  assert.equal(rows.filter((r) => r.kind === "spend").length,2);
  assert.equal(rows.filter((r) => r.kind === "pilot").length,2);
  assert.ok(rows.some((r) => r.key === importantChanges(1,null,a,[]).find((e) => e.kind === "demand")?.key));
  assert.deepEqual(visibleEvents({...card,reviewOn:null},[a,b],rows.map((r) => ({
    eventKey:r.key,cardId:1,evidenceId:r.evidenceId,kind:r.kind,baseline:true,occurredAt:null,dueOn:null,acknowledgedAt:null,
  })),new Set(),new Date(generatedAt)),[]);
});
