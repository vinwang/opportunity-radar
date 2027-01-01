import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateProduct,
  rankProducts,
  productWeights,
  riskLabels,
  feedbackLabels,
  type Evaluation,
  type ProductAssessment,
  type Preference,
  type Risk,
} from "../product-fit.ts";
import type { Evidence } from "../types.ts";

const now = new Date("2026-12-28T10:00:00Z");
const empty: Evaluation = { ratings: {}, risks: [] };
const assessment = (rows: Evidence[], review = empty, cardId?: number) => evaluateProduct(rows, review, now, cardId);
function entry(id: number, props: Partial<Evidence> = {}): Evidence {
  return {
    id,
    sourceId: 1,
    platform: "hn",
    externalId: String(id),
    threadId: String(id),
    type: "comment",
    url: "https://example.org/feedback/" + id,
    title: "反馈",
    text: "用时两小时",
    authorKey: "person-" + id,
    publishedAt: now.toISOString(),
    discoveredAt: now.toISOString(),
    updatedAt: null,
    seenAt: now.toISOString(),
    withdrawn: false,
    resolved: false,
    historical: false,
    revision: 1,
    kind: "pain",
    level: 1,
    cost: false,
    reason: "已核对",
    confirmed: true,
    proofFor: null,
    sourceName: "讨论区",
    manual: false,
    group: null,
    ...props,
  };
}

test("未核实的原话、他卡付费、匿名或已撤回内容不能变成买家或支出", () => {
  const examples = [
    { confirmed: false },
    { proofFor: 8 },
    { authorKey: " " },
    { kind: "counter" },
    { kind: "related" },
    { kind: "supply" },
    { resolved: true },
    { withdrawn: true },
    { supplyLocked: true },
    { threadId: "" },
    { url: "" },
    { publishedAt: "2027-01-01T00:00:00Z" },
    { proofFor: null },
  ] satisfies Partial<Evidence>[];
  const rows = examples.map((fields, i) => entry(i, { level: 4, proofFor: 7, cost: true, ...fields }));
  const a = assessment(rows, { ratings: { pain: 1, payment: 1, persistence: 1 }, risks: [] }, 7);
  assert.deepEqual([a.people, a.threads, a.level, a.hasCost, a.score, a.unknown], [0, 0, 0, false, 0, 100]);
  assert.equal(a.dimensions.length, 9);
  assert.ok(a.dimensions.every((d) => d.rating === null && /[一-龥]/.test(d.reason)));
  const proof = entry(90, { proofFor: 7, level: 4, cost: true });
  assert.equal(assessment([proof]).level, 0);
  assert.equal(assessment([proof], empty, 7).level, 4);
  assert.equal(assessment([proof], empty, 8).level, 0);
});

test("九个维度合计100分，未知不放大，已核成本和付费等级有独立依据", () => {
  assert.equal(
    Object.values(productWeights).reduce((s, n) => s + n, 0),
    100,
  );
  const pain = entry(1);
  const initial = assessment([pain, pain]);
  assert.deepEqual([initial.people, initial.threads, initial.score, initial.unknown], [1, 1, 7.5, 85]);
  const willingness = assessment([entry(1, { level: 2, proofFor: 7 })], empty, 7);
  assert.equal(willingness.score, 17.5);
  assert.match(willingness.dimensions.find((d) => d.key === "payment")!.reason, /不是成交/);
  const spending = assessment([entry(1, { level: 3, proofFor: 7 })], empty, 7);
  assert.match(spending.dimensions.find((d) => d.key === "payment")!.reason, /其他支出/);
  const rows = [
    entry(1, { level: 4, cost: true, proofFor: 7 }),
    entry(2),
    entry(3, { publishedAt: "2026-10-12T11:00:00Z" }),
  ];
  const ratings = { reach: 1, gap: 1, delivery: 1, upkeep: 1, fit: 1, resilience: 1 } as const;
  const strong = assessment(rows, { ratings, risks: [] }, 7);
  assert.deepEqual([strong.people, strong.hasCost, strong.score, strong.unknown], [3, true, 100, 0]);
  assert.equal(
    assessment(
      rows.map((r) => ({ ...r, cost: false })),
      { ratings, risks: [] },
      7,
    ).score,
    92.5,
  );
  const strict = assessment(rows, { ratings: { ...ratings, fit: 0.5, payment: 0, pain: 0 }, risks: [] }, 7);
  assert.deepEqual([strict.score, strict.unknown, strict.level], [62.5, 0, 4]);
  assert.match(strict.dimensions[0].reason, /调低/);
});

test("持续性看近90天的原文，不把首轮回灌、同一作者、同一讨论或时间未知算作再次出现", () => {
  const a = entry(1);
  const b = entry(2, { publishedAt: "2026-12-20T00:00:00Z", historical: true });
  const persistence = (r: Evidence) => assessment([a, r]).dimensions.find((d) => d.key === "persistence")!.rating;
  assert.equal(persistence(b), 0.5);
  assert.equal(persistence({ ...b, publishedAt: "2026-11-15T00:00:00Z" }), 1);
  for (const patch of [
    { authorKey: a.authorKey },
    { threadId: a.threadId },
    { publishedAt: null },
    { publishedAt: "2026-08-01T00:00:00Z" },
    { publishedAt: "2026-12-28T00:00:00Z" },
    { confirmed: false },
  ])
    assert.equal(persistence({ ...b, ...patch }), null);
});

const product = (key: string, domain = "办公", score = 0, level: ProductAssessment["level"] = 0) => ({
  key,
  domain,
  assessment: { ...assessment([]), score, level },
});
const vote = (key: string, reason: Preference["reason"], domain = "办公") => ({ key, domain, reason });
const keys = (rows: { key: string }[]) => rows.map((r) => r.key);

test("明确的风险否决推荐，即便喜欢也不放行；清掉反馈和风险可以恢复", () => {
  const a = product("a"),
    b = product("b");
  for (const r of Object.keys(riskLabels) as Risk[]) {
    const blocked = assessment([], { ratings: {}, risks: [r, r] });
    assert.deepEqual(blocked.risks, [r]);
    assert.equal(blocked.blocked, true);
    assert.deepEqual(keys(rankProducts([{ ...a, assessment: blocked }, b], [vote("a", "like")])), ["b"]);
  }
  assert.deepEqual(keys(rankProducts([a, b], [vote("a", "dismiss")])), ["b"]);
  assert.deepEqual(keys(rankProducts([a, b], [vote("a", "dismiss"), vote("a", "like")])), ["a", "b"]);
  assert.deepEqual(keys(rankProducts([a, b], [])), ["a", "b"]);
});

test("同一证据等级内排序；显式偏好有界，不修改入参，不让同领域票数挤掉新领域", () => {
  const a = product("a"),
    b = product("b");
  const source = [a, b];
  const original = structuredClone(source);
  for (const reason of Object.keys(feedbackLabels) as Preference["reason"][]) {
    if (reason === "dismiss") continue;
    const ranked = rankProducts(source, [vote(reason === "like" ? "b" : "a", reason)]);
    assert.deepEqual(keys(ranked), ["b", "a"]);
    assert.match(ranked.find((x) => x.key === (reason === "like" ? "b" : "a"))!.rankReason, /你的反馈/);
  }
  assert.deepEqual(source, original);
  const many = Array.from({ length: 30 }, (_, i) => vote("old" + i, "like"));
  const pool = [a, b, product("c"), product("d"), product("e"), product("f", "门店")];
  assert.deepEqual(keys(rankProducts(pool, [], 9)), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(keys(rankProducts(pool, many)), ["a", "b", "c", "d", "f"]);
  assert.match(rankProducts(pool, many)[4].rankReason, /探索/);
  assert.deepEqual(keys(rankProducts([product("x", "新行业", 3), a], many, 1)), ["x"]);
  assert.deepEqual(keys(rankProducts([product("x", "新行业", 1), a], many, 1)), ["a"]);
  assert.deepEqual(keys(rankProducts([a, product("y", "未知", 0, 1)], [vote("a", "like")], 1)), ["y"]);
  assert.deepEqual(keys(rankProducts([a, b, a], [], 0)), []);
  assert.deepEqual(keys(rankProducts([a, b, a], [])), ["a", "b"]);
});
