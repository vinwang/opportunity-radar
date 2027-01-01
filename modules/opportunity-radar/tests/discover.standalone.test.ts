import assert from "node:assert/strict";
import test from "node:test";
import { discover } from "../backend/discover.ts";
import { classify } from "../backend/judge.ts";
import type { Evidence } from "../types.ts";

function entry(id: number, text: string, fields: Partial<Evidence> = {}): Evidence {
  return {
    id,
    sourceId: 1,
    sourceName: "讨论区",
    platform: "hn",
    externalId: String(id),
    threadId: String(id),
    type: "comment",
    url: `https://example.org/${id}`,
    title: "父帖标题不应参与分组",
    text,
    authorKey: `person-${id}`,
    manual: false,
    publishedAt: null,
    discoveredAt: "2026-12-01T00:00:00Z",
    seenAt: "2026-12-01T00:00:00Z",
    updatedAt: null,
    withdrawn: false,
    resolved: false,
    historical: false,
    revision: 1,
    kind: "pain",
    level: 1,
    cost: false,
    reason: "",
    confirmed: false,
    proofFor: null,
    group: null,
    ...fields,
  };
}

test("优先已有分组，跨讨论找到未预设的中英文任务；同组不因多个重叠短语重复出现", () => {
  const topics = discover([
    entry(1, "我每次都需要手工核对银行流水"),
    entry(2, "财务核对银行流水太费时", { kind: "related", level: 0 }),
    entry(3, "We need INVOICE reconciliation with an ERP"),
    entry(4, "I do invoice reconciliation every day"),
    entry(5, "机器告警", { group: "分拣台异常通知" }),
    entry(6, "推送停机信息", { group: "分拣台异常通知" }),
  ]);
  assert.equal(topics.length, 3);
  assert.equal(topics[0].title, "分拣台异常通知");
  assert.deepEqual(topics.find((t) => t.title === "核对银行流水")?.ids, [1, 2]);
  assert.deepEqual(topics.find((t) => t.title === "invoice reconciliation")?.ids, [3, 4]);
  assert.doesNotMatch(JSON.stringify(topics), /person-|愿付|成交/);
});

test("候选卡保留同任务反例，草稿不填未知买家、渠道和缺口，也不输出原话", () => {
  const [topic] = discover([
    entry(1, "内部材料勿外传", { group: "订单核对" }),
    entry(2, "导出结果要手动核对", { group: "订单核对" }),
    entry(3, "现有工具", { group: "订单核对", kind: "supply", level: 0 }),
    entry(4, "已有修复", { group: "订单核对", resolved: true, confirmed: true }),
    entry(5, "无关的竞品", { group: "退货处理", kind: "counter" }),
    entry(6, "已删除", { group: "订单核对", kind: "counter", withdrawn: true }),
    entry(7, "匿名一方也不算买家", { group: "订单核对", kind: "counter", authorKey: null }),
  ]);
  assert.deepEqual(topic.ids, [1, 2]);
  assert.equal(topic.people, 2);
  assert.equal(topic.threads, 2);
  assert.deepEqual(topic.counterIds.toSorted(), [3, 4, 7]);
  assert.equal(topic.counterIds[0], 4);
  assert.match(topic.draft.problem, /订单核对/);
  assert.ok(topic.draft.nextStep && topic.draft.stopRule);
  for (const key of ["buyer", "channel", "alternative", "gap"] as const) assert.equal(topic.draft[key], "");
  assert.doesNotMatch(JSON.stringify(topic), /内部材料|person-/);
});

test("相同短语能找到同任务供给，不能拿另一明确分组的供给凑反例", () => {
  const [topic] = discover([
    entry(1, "I spend hours on invoice reconciliation"),
    entry(2, "Invoice reconciliation needs automation."),
    entry(3, "Invoice reconciliation is free", { kind: "supply", level: 0 }),
    entry(4, "Alternatives for invoice reconciliation", { kind: "supply", group: "客户档案" }),
  ]);
  assert.deepEqual(topic.counterIds, [3]);
  assert.doesNotMatch(topic.draft.problem, /免费|标价|推荐|支付/);
});

test("去除相同账号同话题复读和模板短语；不把单个强询价变成跨帖候选", () => {
  assert.deepEqual(discover([entry(1, "I would pay $100 for this", { level: 2, group: "批量开票" })]), []);
  assert.deepEqual(
    discover([entry(1, "Steps to reproduce: Windows 10"), entry(2, "Steps to reproduce: Windows 11")]),
    [],
  );
  assert.deepEqual(discover([entry(1, "谢谢分享，真的很棒"), entry(2, "谢谢分享，真的很棒")]), []);
  const items = [
    entry(1, "invoice reconciliation"),
    entry(2, "invoice reconciliation", { threadId: "1", authorKey: "person-1" }),
    entry(3, "invoice reconciliation"),
  ];
  const [topic] = discover(items);
  assert.deepEqual(topic.ids, [1, 3]);
});

test("共现窗口不挤掉较早的明确分组，文案说明采样范围", () => {
  const rows = Array.from({ length: 2050 }, (_, i) => entry(i, "request"));
  rows[0] = entry(0, "invoice reconciliation");
  rows[1] = entry(1, "invoice reconciliation");
  rows[2048] = entry(2048, "receipt quality", { group: "票据核验" });
  rows[2049] = entry(2049, "receipt quality", { group: "票据核验" });
  const topics = discover(rows);
  assert.equal(topics.length, 2);
  assert.deepEqual(topics[0].ids, [2048, 2049]);
  assert.match(topics[1].why, /2000/);
});

test("同人跨帖、同帖多人、孤立关键词、常用语和父帖标题不能单独成组", () => {
  const item = entry(1, "Please export invoices");
  assert.deepEqual(discover([item, entry(2, item.text, { authorKey: item.authorKey })]), []);
  assert.deepEqual(discover([item, entry(2, item.text, { threadId: item.threadId })]), []);
  assert.deepEqual(discover([item, entry(2, "Please export music")]), []);
  assert.deepEqual(discover([entry(1, "批量导出订单"), entry(2, "批量导出发票")]), []);
  assert.deepEqual(
    discover([entry(1, "I spend two hours cleaning scans"), entry(2, "I spend two hours reading reports")]),
    [],
  );
  assert.deepEqual(
    discover([entry(1, "Feature request: can you please add support?"), entry(2, "Can you please add support?")]),
    [],
  );
});

test("不以广告、解决记录或只有相邻诉求凑需求；匿名只记讨论，去除重复 ID", () => {
  const a = entry(1, "", { group: "校验工时表", authorKey: null });
  const b = { ...a, id: 2, threadId: "2" };
  for (const fields of [
    { kind: "supply" },
    { kind: "counter" },
    { kind: "noise" },
    { withdrawn: true },
    { resolved: true },
  ] as const)
    assert.deepEqual(discover([a, { ...b, ...fields }]), []);
  assert.deepEqual(discover([a, b].map((e) => ({ ...e, kind: "related", level: 0 }))), []);
  const [topic] = discover([a, b, b]);
  assert.deepEqual(topic.ids, [1, 2]);
  assert.equal(topic.people, 0);
  assert.equal(topic.threads, 2);
  assert.match(topic.why, /独立人数未知/);
});

test("限制十组和三十条，长讨论不能挤掉第二个讨论或唯一痛点", () => {
  const items = Array.from({ length: 12 * 36 }, (_, i) =>
    entry(i, "", {
      group: `任务-${Math.floor(i / 36)}`,
      threadId: i % 36 === 35 ? "B" : "A",
      kind: i % 36 === 34 ? "pain" : "related",
    }),
  );
  const topics = discover(items);
  assert.equal(topics.length, 10);
  for (const t of topics) {
    assert.equal(t.ids.length, 30);
    assert.ok(t.ids.some((id) => items[id].kind === "pain"));
    assert.equal(t.threads, 2);
  }
});

test("品牌、抱怨和时间不是任务：把导出收费问题留给人工核实", () => {
  const rows = [
    entry(1, "Other people: uBlock Origin no longer works, extremely frustrating"),
    entry(2, "Other people: uBlock Origin no longer works, extremely frustrating"),
    entry(3, "I have to pay for a feature when I export a video"),
    entry(4, "Audio export is a Pro feature now"),
    entry(5, "A Pro account is expensive"),
    entry(6, "Export tables to Excel and CSV. The feature plan requires a paid GPU."),
    entry(7, "I export invoices based on a paid template."),
  ];
  const topics = discover(rows);
  assert.equal(topics.length, 1);
  assert.ok(topics[0].actionable);
  assert.deepEqual(topics[0].ids, [3, 4]);
  assert.match(topics[0].draft.nextStep, /价格/);
  assert.equal(topics[0].draft.buyer, "");
});

test("相邻故障分开判断，不能把一次插件故障或光标丢失说成两个相同任务", () => {
  const rows = [
    entry(1, "My plugin stopped working after a PHP version update"),
    entry(2, "This plugin requires PHP 8.3 and my hosting does not support it"),
    entry(3, "My site suddenly went down"),
    entry(4, "Half of my notes have gone missing"),
    entry(5, "All my notes disappeared"),
    entry(6, "My cursor is missing while I type"),
  ];
  const topics = discover(rows).filter((t) => t.actionable);
  assert.equal(topics.length, 2);
  assert.deepEqual(topics.find((t) => t.title.includes("PHP"))?.ids, [1, 2]);
  assert.deepEqual(topics.find((t) => t.title.includes("笔记"))?.ids, [4, 5]);
});

test("试跑按可见唯一证据统计：跨订阅不重计，日常增长不能包含首轮回灌或截止后内容", async () => {
  const { trialStats } = await import("../trial.ts");
  const start = Date.parse("2026-12-27T02:00Z");
  const trialEndsAt = new Date(start + 48 * 3600_000).toISOString();
  const data = {
    generatedAt: "2026-12-30T00:00Z",
    sources: [
      { id: 1, trialEndsAt, trialFirstAt: new Date(start).toISOString(), trialRuns: 2, state: "ok" },
      { id: 2, trialEndsAt, trialRuns: 0, state: "limited" },
    ] as import("../types.ts").Source[],
    evidence: [
      entry(1, "首轮", { historical: true, discoveredAt: new Date(start).toISOString(), sourceIds: [1, 2] }),
      entry(2, "新反馈", {
        firstSourceId: 1,
        publishedAt: "2026-12-28T00:00:00Z",
        discoveredAt: "2026-12-28T01:00:00Z",
      }),
      entry(3, "撤回", { withdrawn: true, discoveredAt: "2026-12-28T01:00:00Z" }),
      entry(4, "更早"),
      entry(5, "截止后", { discoveredAt: trialEndsAt }),
    ],
  };
  const s = trialStats(data)!;
  assert.ok(s.ended);
  assert.deepEqual([...s.followups], [2]);
  const shared = {
    ...data,
    evidence: [
      entry(7, "B 首轮收录，A 复采才关联", {
        firstSourceId: 2,
        sourceIds: [1, 2],
        discoveredAt: "2026-12-28T15:00:00Z",
      }),
      entry(8, "手动输入后来才关联", { firstSourceId: 3, sourceIds: [1, 3], discoveredAt: "2026-12-28T15:00:00Z" }),
      entry(9, "升级前首次来源不明", { sourceIds: [1], discoveredAt: "2026-12-28T15:00:00Z" }),
    ],
  };
  assert.equal(trialStats(shared)?.seen, 2);
  assert.equal(trialStats(shared)?.followups.size, 0);
  assert.deepEqual([s.count, s.completed, s.repeated, s.issues, s.seen, s.history, s.fresh], [2, 1, 1, 1, 2, 1, 1]);
  assert.equal(trialStats({ ...data, sources: [] }), null);
});

test("雷达挑出未跟进的问题，保存了就回到同一张卡，只有新增反馈才提示补充", async () => {
  const { topicCard, dailyTopics } = await import("../topic-routing.ts");
  const [t] = discover([entry(1, "手工处理", { group: "订单核对" }), entry(2, "重复操作", { group: "订单核对" })]);
  const existing = { title: t.title, decision: "watch", evidenceIds: [1, 2] } as import("../types.ts").Card;
  assert.deepEqual(dailyTopics([], [t], new Set()), [t]);
  assert.equal(topicCard([existing], t)?.card, existing);
  assert.equal(dailyTopics([existing], [t], new Set(t.ids)).length, 0);
  const next = { ...t, ids: [...t.ids, 3] };
  assert.equal(topicCard([existing], next)?.additional, true);
  assert.equal(dailyTopics([existing], [next], new Set()).length, 0);
  assert.deepEqual(dailyTopics([existing], [next], new Set([3])), [next]);
  assert.equal(dailyTopics([{ ...existing, decision: "paused" }], [next], new Set([3])).length, 0);
  assert.equal(topicCard([existing], { ...next, title: "不同业务" }), undefined);
  assert.equal(topicCard([existing], { ...t, title: "改名后" })?.additional, false);
});

test("新增渠道识别两种任务；一般故障、报价和只有一个讨论的线索不能凑数", () => {
  const feedback = [
    entry(1, "My workflow sent the same email twice, even though it reported success."),
    entry(2, "The webhook workflow silently fails to send messages. I will pay for a one-time fix.", {
      platform: "rss",
    }),
    entry(3, "My workflow is unavailable because of a provider outage."),
    entry(4, "I need CSV import to keep leading zeros on part numbers."),
    entry(5, "Let me set the column types before importing a CSV.", { platform: "rss" }),
    entry(6, "I exported a CSV with leading zeros."),
    entry(7, "Our product fixes silent failures in workflows."),
  ].map((e) => ({ ...e, ...classify("", e.text) }));
  assert.deepEqual(
    feedback.slice(0, 2).map((e) => e.level),
    [1, 2],
  );
  assert.equal(classify("", "Their workflow sent the same email twice").level, 0);
  const tasks = discover(feedback).filter((t) => t.actionable);
  assert.equal(tasks.length, 2);
  assert.deepEqual(tasks[0].ids.toSorted(), [1, 2]);
  assert.deepEqual(tasks[1].ids.toSorted(), [4, 5]);
  assert.ok(!discover(feedback.slice(0, 1)).length);
});

test("多机会清单：已推荐和复查不重复，优先新反馈，不用相邻记录或重复证据填满", async () => {
  const { dailySelection } = await import("../topic-routing.ts");
  const generatedAt = "2026-12-28T00:00:00.000Z";
  const rows = Array.from({ length: 14 }, (_, i) => entry(i + 1, "样本", { group: "任务" + Math.floor(i / 2) }));
  const tasks = discover(rows);
  const d = { cards: [], topics: tasks, evidence: rows, generatedAt };
  const list = dailySelection(d, new Set([13]));
  assert.equal(list.picks.length, 5);
  assert.equal(list.picks[0].topic?.title, "任务6");
  assert.equal(list.selected.length, 0);
  assert.equal(dailySelection({ ...d, topics: tasks.slice(0, 2) }).picks.length, 2);
  assert.equal(dailySelection({ ...d, topics: [tasks[0], tasks[0]] }).picks.length, 1);
  const cards = [
    { id: 1, reviewOn: "2026-12-27", decision: "watch", evidenceIds: [1, 2], recommended: true },
    { id: 2, reviewOn: "2026-12-28", decision: "watch", evidenceIds: [3] },
    { id: 3, reviewOn: "2026-12-28", decision: "paused", evidenceIds: [5, 6] },
  ] as import("../types.ts").Card[];
  const picked = dailySelection({
    ...d,
    cards,
    evidence: rows.map((e) => (e.id === 4 ? { ...e, kind: "related", level: 0 } : e)),
  });
  assert.deepEqual(
    picked.picks.slice(0, 2).map((p) => p.card?.id),
    [1, 2],
  );
  assert.equal(picked.picks.length, 5);
  assert.ok(picked.picks.slice(2).every((p) => p.topic?.ids.every((id) => id > 6)));
  assert.equal(dailySelection({ ...d, cards, topics: [] }).picks.length, 2);
  const reused = { ...tasks[0], title: "不同名称", ids: [1, 2, 7] };
  const joined = dailySelection({ ...d, cards, topics: [reused] }, new Set([7]));
  assert.deepEqual(
    joined.picks.map((p) => p.card?.id),
    [1, 2],
  );
});
