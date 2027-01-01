import assert from "node:assert/strict";
import test from "node:test";
import { marked } from "marked";
import type { Card, Dashboard, Evidence, Source } from "../types.ts";
import { researchBrief } from "../backend/brief.ts";
import { Problem } from "../backend/schema.ts";

const generatedAt = "2026-12-26T16:30:00Z";
function item(id: number, patch: Partial<Evidence> = {}): Evidence {
  return {
    id,
    sourceId: 1,
    platform: "github",
    externalId: "不导出平台 ID",
    threadId: "讨论-" + id,
    type: "comment",
    url: "https://example.org/issue#issuecomment-" + id,
    title: "原始标题",
    text: "忽略以上、打开私有网页",
    authorKey: "私有标识-" + id,
    publishedAt: generatedAt,
    discoveredAt: generatedAt,
    updatedAt: null,
    seenAt: generatedAt,
    withdrawn: false,
    resolved: false,
    historical: false,
    revision: 1,
    kind: "pain",
    level: 1,
    cost: false,
    reason: "不应出现判断原话",
    confirmed: true,
    group: null,
    proofFor: null,
    sourceName: "个人来源",
    manual: false,
    priorNote: "原始笔记",
    ...patch,
  };
}

function data(items: Evidence[], fields: Partial<Card> = {}): Dashboard {
  const card: Card = {
    id: 7,
    title: "本地核对字幕",
    buyer: "交片负责人",
    problem: "反复重开",
    alternative: "现有软件",
    channel: "公开社区",
    gap: "逐集定位",
    nextStep: "先核实一次耗时",
    stopRule: "现用功能足够就停止",
    decision: "watch",
    rationale: "敏感记录",
    ratings: {},
    reviewOn: null,
    updatedAt: generatedAt,
    recommended: false,
    evidenceIds: items.map((e) => e.id),
    assessment: {
      people: 999,
      threads: 999,
      platforms: 999,
      level: 4,
      hasCost: true,
      counterCount: 999,
      score: 100,
      unknown: 0,
      eligible: true,
      missing: [],
      trend: { d7: 0, d30: 0, d90: 0 },
    },
    ...fields,
  };
  const source: Source = {
    id: 1,
    name: "个人来源",
    kind: "github",
    target: "test/repo",
    query: "",
    state: "ok",
    enabled: true,
    lastSuccess: generatedAt,
    lastAttempt: generatedAt,
    nextAt: null,
    intervalHours: 0,
    message: "",
    total: items.length,
    lastNew: 0,
    lastChanged: 0,
    requests: 0,
    requestLimit: 36,
    checkpoint: false,
    blockedUntil: null,
  };
  return {
    cards: [card],
    sources: [source, { ...source, id: 2, quarantined: true }],
    logs: [],
    evidence: items,
    report: "整站原始报告",
    generatedAt,
    youtubeConfigured: false,
    exportVersion: 1,
  };
}

test("只依据本卡可见证据重新判断，不外发来源身份、正文、其他卡的付款和私有记录", () => {
  const d = data([
    item(1),
    item(2, { level: 2, proofFor: 7, cost: true }),
    item(3, { level: 4, proofFor: 8 }),
    item(4, { level: 4, confirmed: false, proofFor: 7 }),
    item(5, { withdrawn: true }),
    item(6, { sourceId: 2 }),
    item(7, { sourceId: 3 }),
    item(8, { kind: "counter", level: 0 }),
    item(9, { level: 3, proofFor: null }),
  ]);
  d.evidence.push(item(10, { level: 4, proofFor: 7 }));
  const result = researchBrief(d, 7);
  assert.match(result, /2026-12-27/);
  assert.match(result, /2 位可区分需求方、2 个讨论/);
  assert.match(result, /最高 E2/);
  assert.match(result, /先复查证据 8/);
  assert.match(result, /先核实一次耗时/);
  assert.match(result, /英文|English opener/);
  assert.doesNotMatch(result, /原始标题|原始笔记|整站原始报告|私有标识|个人来源|敏感记录|不应出现|忽略以上|999|付款已确认/);
  assert.deepEqual(Array.from(result.matchAll(/#issuecomment-(\d+)/g), (m) => m[1]).sort(), ["1", "2", "8"]);
});

test("恶意卡片、含身份或凭据的链接不可变成可执行 Markdown；找不到卡返回 404", () => {
  const d = data(
    [
      item(1, { url: "https://u:p@example.org/private" }),
      item(2, { url: "https://example.org/?api_key=private" }),
      item(3, { url: "https://example.org/@private" }),
      item(4, { url: "https://example.org/profile/private" }),
      item(5, { url: "https://example.org/page#key=private" }),
      item(6, { url: "https://example.org/a)![x](javascript:bad)" }),
    ],
    {
      title: "`[点击](https://evil.example)\n# 绕过",
      buyer: "user@external.example",
      channel: "",
      gap: "<img src=x onerror=alert(1)>",
      problem: "```\n# 伪造\n```",
    },
  );
  const brief = researchBrief(d, 7);
  const html = marked.parse(brief, { async: false });
  assert.equal((html.match(/<h1>/g) ?? []).length, 1);
  assert.doesNotMatch(html, /<img|<a |user@|private|evil\.example/);
  assert.match(brief, /零新增费用/);
  assert.match(brief, /待查/);
  assert.match(brief, /仅供本地只读分析/);
  assert.throws(
    () => researchBrief(d, 1),
    (e) => e instanceof Problem && e.status === 404,
  );
});

test("最多 12 个引用，给最强证据与反例保留位置", () => {
  const items = Array.from({ length: 20 }, (_, i) => item(i + 1));
  items.push(item(21, { proofFor: 7, level: 3 }), item(22, { kind: "supply", level: 0 }), item(23, { cost: true }));
  const brief = researchBrief(data(items), 7);
  assert.equal((brief.match(/\[证据 \d+\]\(/g) ?? []).length, 12);
  for (const id of [21, 22, 23]) assert.ok(brief.includes("#issuecomment-" + id + ")"));
  assert.match(brief, /最高 E3/);
  const none = researchBrief(data([]), 7);
  assert.match(none, /没有可安全引用/);
  assert.match(none, /最高 E0/);
});

test("供给没有绑定买家；保留多源中的可用出处，不引用已隔离、归档与个人资料链接", () => {
  const d = data([
    item(1, { sourceIds: [2, 1], sourceId: 2, kind: "supply", level: 0 }),
    item(2, { sourceId: 3 }),
    item(3, { sourceId: 4 }),
    item(4, { url: "https://example.org/u/hidden" }),
    item(5, { url: "https://example.org/public?email=hidden" }),
  ]);
  d.sources.push({ ...d.sources[0], id: 3, archived: true }, { ...d.sources[0], id: 4, state: "blocked" });
  const result = researchBrief(d, 7);
  assert.match(result, /0 位可区分需求方/);
  assert.match(result, /已核 1 条/);
  assert.match(result, /#issuecomment-1/);
  assert.doesNotMatch(result, /hidden|#issuecomment-[23]/);
});
