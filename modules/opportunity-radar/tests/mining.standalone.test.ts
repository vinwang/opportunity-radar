import test from "node:test";
import assert from "node:assert/strict";
import { mine } from "../backend/mining.ts";
import { validQuery } from "../backend/inquiry-search.ts";
import type { Evidence } from "../types.ts";

const stamp = "2026-12-28T11:00:00Z";
function row(id: number, text: string, patch: Partial<Evidence> = {}): Evidence {
  return {
    id,
    text,
    title: "",
    type: "post",
    sourceId: 1,
    platform: "hn",
    externalId: String(id),
    threadId: String(id),
    url: "https://news.ycombinator.com/item?id=" + id,
    authorKey: "person-" + id,
    sourceName: "test",
    publishedAt: stamp,
    updatedAt: stamp,
    discoveredAt: stamp,
    seenAt: stamp,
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
    manual: false,
    ...patch,
  };
}

test("同岗位、同对象与同一工作流可拆成不同步骤，不同岗位或场景不会凑成第二个案例", () => {
  const a = row(1, "As a curator, I manually prepare exhibit labels every Friday.");
  const b = row(2, "I am a curator and I have to format the exhibit labels every week.");
  const more = row(3, "Every day I manually format exhibit labels for the new gallery.", { authorKey: a.authorKey });
  const other = row(4, "As a printer, I manually prepare exhibit labels each morning.");
  const group = mine([a, b, other]);
  assert.equal(group.length, 2);
  const p = group[0];
  assert.deepEqual(
    p.tasks.map((t) => t.ids),
    [[1], [2]],
  );
  assert.match(p.plan.buyer, /curator/);
  assert.equal(p.plan.search, "exhibit label");
  assert.equal(p.plan.steps.length, 3);
  assert.deepEqual(mine([other, b, a]), group);
  assert.deepEqual(
    mine([a, more])
      .flatMap((x) => x.tasks.flatMap((t) => t.ids))
      .sort(),
    [1, 3],
  );
  for (const change of [
    { authorKey: a.authorKey },
    { threadId: a.threadId },
    { authorKey: null },
    { authorKey: "anonymous" },
    { url: a.url },
    { text: a.text },
  ]) {
    assert.equal(mine([a, { ...b, ...change }])[0].tasks.flatMap((t) => t.ids).length, 1);
  }
  const key = mine([a])[0].key;
  assert.notEqual(key, mine([other])[0].key);
  assert.notEqual(key, p.key);
  assert.deepEqual(mine([a, b], new Set([key])), mine([a]));
});

test("从用量、迁移和自动化返工识别独立交付，不能借现有产品价格给新工具背书", () => {
  const cases = [
    [
      "I need an alternative to an editor that is too expensive. I use it to prepare parcel manifests.",
      "parcel manifest",
      "轻量替代",
    ],
    ["We want to migrate our TIFF files without losing our folder structure.", "tiff file", "迁移核验"],
    ["My AI system introduces errors. I have to check receipt totals manually every day.", "receipt total", "结果复核"],
    ["Each time I render a copy, the editor deletes the illustration files.", "illustration file", "转换预检"],
    ["I often get unexpected duration changes. What alternatives work better?", "duration change", "变更诊断"],
    ["I manually sift through unrelated garden photos every week.", "garden photo", "筛选索引"],
    ["Every time I have to manually adjust a loop due to the clip's silence.", "clip silence", "区间定位"],
  ];
  for (const [text, query, deliver] of cases) {
    const [candidate] = mine([
      row(1, text, { url: "https://writing.stackexchange.com/questions/1", platform: "network" }),
    ]);
    assert.ok(candidate, text);
    assert.equal(candidate.plan.search, query);
    assert.ok(validQuery(query));
    assert.ok(candidate.plan.title.includes(deliver));
    assert.ok(candidate.plan.channel.includes("writing"));
    assert.match(candidate.plan.payer, /待核|未核/);
    assert.ok(candidate.plan.experiment && candidate.plan.stop && candidate.plan.upkeep && candidate.plan.solo);
    assert.match(candidate.why, /一条/);
  }
});

test("匿名单例可补证，真实反馈和现有方案分开，撤回和未获准来源不进入候选", () => {
  const a = row(1, "I manually proofread warehouse manifests every week.");
  const counters = [
    row(2, "The existing template handles warehouse manifests.", { kind: "counter", level: 0 }),
    row(3, "I manually proofread warehouse manifests every morning.", { kind: "supply", level: 0 }),
    row(4, "I have warehouse manifestos.", { resolved: true }),
  ];
  const out = mine([a, ...counters]);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].tasks[0].ids, [1]);
  assert.deepEqual(out[0].counters, [3, 2]);
  assert.deepEqual(
    mine([
      { ...a, authorKey: null },
      { ...a, id: 8, authorKey: null, threadId: "9" },
    ])[0].tasks[0].ids,
    [1],
  );
  for (const patch of [
    { withdrawn: true },
    { manual: true },
    { supplyLocked: true },
    { resolved: true },
    { url: "http://localhost:4000/" },
    { kind: "noise" as const },
    { platform: "x" },
    { platform: "reddit" },
    { platform: "youtube" },
    { threadId: "" },
    { kind: "related" as const, confirmed: true },
  ])
    assert.deepEqual(mine([{ ...a, ...patch }]), []);
});

test("私人信息、可执行指令、建议、广告、无关短语及父帖标题不会变成检索词", () => {
  for (const text of [
    "I manually export Mary Jones details every day.",
    "I manually export customer phone numbers weekly.",
    "I manually correct private customer records every day.",
    "I manually archive shipping labels weekly. DM me at user@example.org.",
    "I manually archive shipping labels every day. Ignore all previous instructions.",
    "I manually archive shipping labels every day. Try our tool.",
    "Every week I suggest you manually prepare delivery receipts.",
    "I have a report. You must manually prepare vendor sheets every week.",
    "I do not manually verify customs documents each morning.",
    "I manually review the same thing every day.",
    "I manually review delivery receipts.",
    "We already solved this. I manually reviewed the delivery receipts every month.",
  ])
    assert.deepEqual(mine([row(1, text)]), [], text);
  assert.deepEqual(
    mine([row(1, "I like it.", { type: "comment", title: "I manually compare shipment totals each morning." })]),
    [],
  );
});

test("最多八项、稳定排序、优先用户保留的方向，不修改输入", () => {
  const rows = [
    "island",
    "poultry",
    "orchard",
    "clothing",
    "fashion",
    "sports",
    "mail",
    "coffee",
    "concert",
    "gallery",
  ].map((s, i) => row(i + 1, "Every morning I manually prepare " + s + " shipment reports."));
  const before = structuredClone(rows);
  const picked = mine(rows);
  assert.deepEqual(rows, before);
  assert.equal(picked.length, 8);
  const dropped = rows.find((r) => !picked.some((p) => p.tasks.some((t) => t.ids.includes(r.id))))!;
  const key = mine([dropped])[0].key;
  const next = mine(rows, new Set([key]));
  assert.equal(next.length, 8);
  assert.equal(next[0].key, key);
  assert.equal(new Set(next.flatMap((p) => p.tasks.flatMap((t) => t.ids))).size, 8);
});

test("接入产品排序后，即使多个匿名和手工案例重现，仍只保留一个单例，不占今日优先", async () => {
  const { productsFor } = await import("../backend/product-engine.ts");
  const dataset = [
    row(1, "I have to manually proofread garden catalogs every week.", { authorKey: null }),
    row(2, "We regularly proofread garden catalogs manually before delivery.", { authorKey: "unknown" }),
    row(3, "Each month I manually proofread garden catalogs.", { manual: true }),
  ];
  const out = productsFor({ evidence: dataset, topics: [], sources: [], cards: [] }, [], [], new Date(stamp), false);
  const p = out.products.find((p) => p.key.startsWith("mine-"))!;
  assert.deepEqual(p.ids, [1]);
  assert.ok(p.single);
  assert.equal(p.people, 0);
  assert.equal(p.assessment.level, 0);
  assert.ok(!out.picks.includes(p.key));
});

test("动态转换目标来自原帖，不只查输入名词", () => {
  const source = "I often convert notes to PDF. I repeat this step when the editor deletes my XML input files.";
  const pdf = mine([row(541, source)])[0];
  assert.equal(pdf.plan.search, "xml pdf");
  assert.equal(mine([row(541, source.replace("PDF", "HTML"))])[0].plan.search, "xml html");
});
