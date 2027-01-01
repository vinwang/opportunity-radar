import assert from "node:assert/strict";
import test from "node:test";
import { discover } from "../backend/discover.ts";
import { assess, classify, suggestGroup } from "../backend/judge.ts";
import {
  MODEL_NAME,
  evidenceVersions,
  productsFor,
  type ResearchRow,
  type Setting,
} from "../backend/product-engine.ts";
import type { Card, Evidence, Opportunity, Source, Topic } from "../types.ts";

const now = new Date("2026-12-28T03:00:00Z");
const stamp = now.toISOString();
const workflow = "自动化工作流漏发与重发检查";

function row(id: number, text: string, values: Partial<Evidence> = {}): Evidence {
  return {
    id,
    text,
    sourceId: 1,
    sourceName: "公开社区",
    platform: "hn",
    threadId: String(id),
    externalId: String(id),
    url: "https://example.org/discussion/" + id,
    title: "",
    type: "comment",
    authorKey: "guest-" + id,
    publishedAt: stamp,
    discoveredAt: stamp,
    seenAt: stamp,
    updatedAt: null,
    withdrawn: false,
    resolved: false,
    historical: true,
    revision: 1,
    group: suggestGroup("", text),
    confirmed: false,
    proofFor: null,
    manual: false,
    ...classify("", text),
    ...values,
  };
}
function saved(id: number, ids: number[], productKey?: string): Card {
  const card: Opportunity = {
    id,
    productKey,
    title: "我改过名字的测试卡",
    buyer: "",
    problem: "",
    alternative: "",
    channel: "",
    gap: "",
    nextStep: "先找一份脱敏样例",
    stopRule: "现有能力已足够",
    rationale: "待核",
    decision: "watch",
    ratings: {},
    updatedAt: stamp,
    reviewOn: null,
  };
  return { ...card, assessment: assess(card, [], now), recommended: false, evidenceIds: ids };
}
function topic(title: string, ids: number[], counterIds: number[] = []): Topic {
  return {
    title,
    ids,
    counterIds,
    people: ids.length,
    threads: ids.length,
    actionable: true,
    why: "合成输入",
    draft: { buyer: "", problem: title, alternative: "", gap: "", channel: "", nextStep: "", stopRule: "" },
  };
}
function run(
  evidence: Evidence[],
  options: {
    topics?: Topic[];
    cards?: Card[];
    settings?: Setting[];
    research?: ResearchRow[];
    sources?: Source[];
  } = {},
) {
  const { topics = discover(evidence), cards = [], settings = [], research = [], sources = [] } = options;
  // 保持纯离线，不检查用户安装的模型或读取私有运行目录。
  return productsFor({ evidence, topics, cards, sources }, settings, research, now, false);
}
function delivery() {
  return [
    row(1, "My workflow sent the same email twice when I used a webhook."),
    row(2, "I will pay a developer to debug my workflow that silently fails to send the email."),
  ];
}
function imports() {
  return [
    row(5, "I need CSV import to keep leading zeros on inventory part numbers."),
    row(6, "We have to set column types manually before CSV import."),
  ];
}

test("设计模板或失效引用本身不产生产品，也不能以同帖多人或重复记录凑够讨论", () => {
  const [a, b] = delivery();
  for (const rows of [
    [],
    [a],
    [a, a],
    [a, { ...b, threadId: a.threadId }],
    [a, { ...b, withdrawn: true }],
    [a, { ...b, resolved: true }],
    [a, { ...b, kind: "noise" as const }],
    [a, { ...b, url: "" }],
    [a, { ...b, supplyLocked: true }],
    [a, { ...b, title: "Dependency Dashboard" }],
    [a, { ...b, url: "https://127.0.0.1/private" }],
    [a, b].map((e) => ({ ...e, kind: "related" as const, level: 0 as const })),
  ]) {
    const out = run(rows, { topics: [topic(workflow, [1, 2, 2, 99])] });
    assert.deepEqual(out.products, []);
    assert.deepEqual(out.picks, []);
  }
  const same = run([a, { ...b, authorKey: a.authorKey }], { topics: [topic(workflow, [1, 2])] });
  assert.equal(same.picks.length, 0);
});

test("同一委托的跨站副本及相同原文不能独占两个推荐依据", () => {
  const [a, b] = delivery();
  for (const duplicate of [
    { ...a, url: b.url, platform: "rss" },
    {
      ...b,
      id: 7,
      threadId: "7",
      externalId: "7",
      platform: "rss",
      authorKey: "another-alias",
      url: "https://example.org/reposted/7",
    },
  ]) {
    const result = run([b, duplicate]);
    assert.equal(result.picks.length, 0);
    assert.ok(result.products.every((p) => p.single));
  }
  const different = run([
    { ...a, url: "https://github.com/example/repo/issues/1#issuecomment-111" },
    { ...b, url: "https://github.com/example/repo/issues/2#issuecomment-222" },
  ]);
  assert.equal(different.picks.length, 1);
});

test("从真实分类和归组入口组合字幕交付的不同任务，表格导入仍是独立产品", () => {
  const rows = [
    row(1, "I have to batch sync subtitles across episodes."),
    row(2, "I manually adjust batch timecodes on subtitles."),
    row(3, "I need to check SRT glossary terms."),
    row(4, "We have to review subtitle terminology in several episodes."),
    ...imports(),
    row(7, "My subtitles have the wrong font size and I need a solution."),
    row(8, "I manually check fallback fonts in subtitles when size is wrong."),
  ];
  const before = structuredClone(rows);
  const result = run(rows);
  const handoff = result.products.find((p) => p.key === "subtitle-handoff")!;
  const guard = result.products.find((p) => p.key === "import-guard")!;
  assert.deepEqual(handoff.ids.toSorted(), [1, 2, 3, 4, 7, 8]);
  assert.deepEqual(guard.ids.toSorted(), [5, 6]);
  assert.equal(handoff.tasks.length, 3);
  assert.ok(handoff.steps.length >= 3);
  assert.ok(handoff.payer && handoff.promise && handoff.mvp && handoff.experiment && handoff.stop);
  assert.equal(result.products.length, 2);
  assert.equal(result.picks.length, 2);
  assert.equal(handoff.assessment.people, 0);
  assert.deepEqual(rows, before);
});

test("音乐会音频对齐与企业术语表没有字幕交付对象，不能靠共享关键词拼装产品", () => {
  const unrelated = [
    row(1, "I need batch audio sync for live studio monitoring in my concert."),
    row(2, "I have to batch align audio in separate concert recordings."),
    row(3, "I need an employee policy glossary."),
    row(4, "I need an annual investment glossary."),
  ];
  assert.equal(
    run(unrelated).products.some((p) => p.key === "subtitle-handoff"),
    false,
  );
  const mixed = run([
    ...unrelated,
    row(5, "I need a subtitle glossary."),
    row(6, "I need to check SRT subtitle terminology."),
  ]);
  assert.deepEqual(mixed.products.find((p) => p.key === "subtitle-handoff")?.ids.toSorted(), [5, 6]);
});

test("明确反证与供给只做对照，重复输入、失效反例和隐藏记录不计为多个买家", () => {
  const [a, b] = delivery();
  const supply = row(3, "Our product detects workflow duplicates for $20", {
    kind: "supply",
    level: 0,
    confirmed: true,
    supplyLocked: true,
    group: workflow,
  });
  const alternative = row(4, "The current workflow already does it", {
    kind: "counter",
    level: 0,
    confirmed: true,
    group: workflow,
  });
  const gone = row(5, "old example", { withdrawn: true, kind: "counter", level: 0, group: workflow });
  const rows = [a, b, supply, alternative, gone];
  const topicSeed = topic(workflow, [1, 1, 2, 3, 4, 5], [3, 4, 4, 5, 99, 2]);
  const business = run(rows, { topics: [topicSeed] });
  const p = business.products.find((p) => p.key === "workflow-receipts")!;
  assert.deepEqual(p.ids, [1, 2]);
  assert.deepEqual(p.paymentHints, [2]);
  assert.deepEqual(p.counterIds.toSorted(), [3, 4]);
  assert.equal(p.people, 2);
  assert.equal(p.assessment.level, 0);
  assert.equal(p.assessment.hasCost, false);
  assert.ok(p.alternatives.some((a) => a.evidenceId === 3));
  assert.ok(p.alternatives.every((a) => a.evidenceId !== 5));
  assert.equal(new Set(p.alternatives.map((a) => a.url)).size, p.alternatives.length);
  assert.deepEqual(business.picks, [p.key]);
});

test("旧卡完全覆盖后可回查但不重复推荐；改名、未关联原文和他卡付款不抬升本产品", () => {
  const [a, b] = delivery();
  const payment = { ...b, confirmed: true, proofFor: 7, level: 4 as const, cost: true };
  const rows = [a, payment];
  const legacy = run(rows, { cards: [saved(7, [1, 2])] });
  assert.equal(legacy.products[0]?.cardId, 7);
  assert.equal(legacy.products[0]?.assessment.level, 0);
  const explicit = run(rows, { cards: [saved(7, [1, 2], "workflow-receipts")] });
  assert.equal(explicit.products[0]?.assessment.level, 4);
  const plus = run(
    [...rows, row(3, "My workflow sent duplicate notifications. I need to see why it silently fails.")],
    {
      cards: [saved(7, [1, 2])],
    },
  );
  assert.equal(plus.products[0]?.cardId, 7);
  assert.equal(plus.products[0]?.assessment.level, 0);
  assert.deepEqual(plus.picks, []);
  assert.deepEqual(legacy.picks, []);
  for (const card of [saved(7, [1], "workflow-receipts"), saved(9, [1, 2], "workflow-receipts")]) {
    const business = run(rows, { cards: [card] });
    const p = business.products[0];
    assert.equal(p.cardId, card.id);
    assert.deepEqual(p.paymentHints, []);
    assert.equal(p.assessment.level, 0);
    assert.equal(p.assessment.hasCost, false);
    assert.deepEqual(business.picks, []);
  }
  const unbound = run(rows).products[0];
  assert.equal(unbound.assessment.level, 0);
  assert.deepEqual(unbound.paymentHints, []);
});

test("单一委托只可补证，同任务第二个独立来源出现后才占推荐位；追溯来源按证据去重", () => {
  const a = row(1, "I would pay $25 to reconcile ferry passenger manifests.", { sourceIds: [1, 2] });
  const b = row(2, "We manually compare ferry passenger manifests every evening.", { sourceIds: [3] });
  const sources = [
    { id: 1, kind: "explore" },
    { id: 2, kind: "network" },
    { id: 3, kind: "rss" },
  ] as Source[];
  const one = run([a], { sources });
  assert.equal(one.products.length, 1);
  assert.equal(one.products[0].single, true);
  assert.ok(one.products[0].novel);
  assert.deepEqual(one.picks, []);
  const two = run([a, b], { sources });
  assert.equal(two.products[0].key, one.products[0].key);
  assert.equal(two.products[0].single, false);
  assert.equal(two.exploratory, 1);
  assert.deepEqual(two.picks, [one.products[0].key]);
});

test("偏好可撤销，显式高支持风险覆盖喜欢；只隐藏排序，不销毁产品和原证据", () => {
  const rows = [...delivery(), ...imports()];
  const initial = run(rows);
  const [a, b] = initial.products;
  const update: Setting = { productKey: b.key, domain: b.domain, reason: "like", version: 2, ratings: {}, risks: [] };
  const liked = run(rows, { settings: [update] });
  assert.equal(liked.picks[0], b.key);
  assert.equal(liked.products.find((p) => p.key === b.key)?.assessment.score, b.assessment.score);
  const hidden = run(rows, { settings: [{ ...update, reason: "dismiss" }] });
  assert.deepEqual(hidden.picks, [a.key]);
  assert.equal(hidden.products.find((p) => p.key === b.key)?.feedback, "dismiss");
  const risky = run(rows, { settings: [{ ...update, risks: ["manual"] }] });
  assert.deepEqual(risky.picks, [a.key]);
  assert.equal(risky.products.find((p) => p.key === b.key)?.assessment.blocked, true);
  assert.deepEqual(run(rows, { settings: [{ ...update, reason: null }] }).picks, initial.picks);
  assert.deepEqual(run(rows), initial);
});

test("本地研究必须与可见来源及修订一致；不能回显旧结论、无引用结果或他产品研究", () => {
  const rows = [...delivery(), row(3, "No need to pay.", { group: workflow, kind: "counter", level: 0 })];
  const topics = [topic(workflow, [1, 2], [3])];
  const p = run(rows, { topics }).products[0];
  const revisions = evidenceVersions(p, new Map(rows.map((e) => [e.id, e])));
  assert.deepEqual(revisions, { "1": 1, "2": 1, "3": 1 });
  const result = {
    buyer: "试验使用者",
    workflow: "校对结果",
    proposal: "合成专属样例",
    test: "确认需求",
    objection: "免费可用",
    refs: [1, 2],
  };
  const record: ResearchRow = {
    productKey: p.key,
    evidenceRevisions: revisions,
    model: MODEL_NAME,
    state: "ready",
    finishedAt: now,
    note: "已完成",
    result,
  };
  const read = (data: Evidence[], patch: Partial<ResearchRow> = {}) =>
    run(data, { topics, research: [{ ...record, ...patch }] }).products[0]?.analysis;
  assert.deepEqual(read(rows)?.result, result);
  assert.deepEqual(read(rows, { result: { ...result, refs: [1, 3] } })?.result?.refs, [1, 3]);
  assert.deepEqual(read(rows.toReversed())?.result, result);
  for (const changed of [
    rows.map((e) => (e.id === 1 ? { ...e, revision: 2 } : e)),
    rows.map((e) => (e.id === 3 ? { ...e, revision: 2 } : e)),
    rows.slice(0, 2),
  ]) {
    const out = read(changed);
    assert.equal(out?.state, "idle");
    assert.ok(!JSON.stringify(out).includes(result.proposal));
  }
  assert.equal(read(rows.slice(1)), undefined);
  for (const patch of [
    { model: "retired model" },
    { productKey: "another-key" },
    { state: "failed" as const },
    { result: null },
    { result: { ...result, refs: [] } },
    { result: { ...result, refs: [99] } },
    { result: { ...result, refs: [3] } },
  ]) {
    const out = read(rows, patch);
    assert.notEqual(out.state, "ready");
    assert.equal(out.result, undefined);
  }
});

test("跨领域表格问题必须保持中性，不将单一供应商行业强加给其他人", () => {
  const result = run([
    row(1, "I need CSV import to keep leading zeros for library books."),
    row(2, "I manually change the column type during CSV import of library materials."),
  ]);
  const product = result.products.find((p) => p.key === "import-guard")!;
  assert.ok(product);
  assert.doesNotMatch(
    [product.buyer, product.payer, product.title, product.job, product.offer].join(" "),
    /采购|进货|报价|供应商/,
  );
});

test("相关说明、不同匿名反馈和自测都不能替独立痛点占用今日优先", () => {
  const [a, b] = delivery();
  for (const patch of [
    { authorKey: null },
    { kind: "related" as const, level: 0 as const },
    { text: "From a local test my workflow sent duplicate emails." },
  ]) {
    const business = run([{ ...a, ...patch }, b], { topics: [topic(workflow, [1, 2])] });
    assert.equal(business.products[0]?.single, true);
    assert.deepEqual(business.picks, []);
  }
});

test("旧卡关联中含反证、供给和新增反馈时仍能返回，不重复推荐", () => {
  const counter = row(4, "A free remedy solved my issue", { kind: "counter", level: 0 });
  const more = row(3, "My workflow sent duplicate emails, I have to check it.");
  const b = run([...delivery(), more, counter], {
    topics: [topic(workflow, [1, 2, 3], [4])],
    cards: [saved(7, [1, 2, 4])],
  });
  assert.equal(b.products[0].cardId, 7);
  assert.deepEqual(b.picks, []);
});

test("单个报价样本不是全体采购员；新增行业不能迁移旧方案的试点付款", () => {
  const neutral = [
    row(11, "I need CSV import to keep leading zeros for library books.", { level: 4, confirmed: true, proofFor: 7 }),
    row(12, "I manually change the column type during CSV import of library materials."),
  ];
  const prices = [
    row(13, "I work with vendor price files in CSV every day and I need to preserve leading zeros on import."),
    row(14, "I manually set CSV import column types for supplier price files."),
  ];
  assert.doesNotMatch(run([...neutral, prices[0]]).products[0].title, /报价|供应商/);
  assert.match(run(prices).products[0].title, /报价/);
  const p = run([...neutral, ...prices], { cards: [saved(7, [11, 12], "import-guard")] }).products[0];
  assert.doesNotMatch(p.title, /报价|供应商/);
  assert.equal(p.assessment.level, 4);
});

test("人工排错意向不能压过经常性任务，已核反证必须提示先不开发", () => {
  const dataset = [...delivery(), ...imports()];
  const repeat = dataset.map((e) => (e.id === 6 ? { ...e, text: e.text + " I have to do this every day." } : e));
  const b = run(repeat);
  assert.equal(b.picks[0], "import-guard");
  assert.deepEqual(b.products.find((p) => p.key === "import-guard")!.recurring, [6]);
  assert.match(b.products.find((p) => p.key === "workflow-receipts")!.finding, /人工服务/);
  const counter = row(9, "I can import a CSV with column types using a saved template.", {
    kind: "counter",
    confirmed: true,
    level: 0,
    group: "CSV 导入前核对列类型",
  });
  const c = run([...repeat, counter]);
  assert.equal(c.picks[0], "workflow-receipts");
  assert.match(c.products.find((p) => p.key === "import-guard")!.finding, /先不开发/);
});

test("没有行业模板时也能组合不同步骤，但共同对象不等于共同客户", () => {
  const first = row(71, "As a beekeeper, I manually check hive inspection cards before winter.");
  const next = row(72, "I am a beekeeper and I need to archive hive inspection cards after the harvest.");
  const b = run([first, next]);
  const p = b.products[0];
  assert.ok(p?.novel);
  assert.equal(p.tasks.length, 2);
  assert.deepEqual(
    p.tasks.map((t) => t.ids),
    [[71], [72]],
  );
  assert.match(p.buyer, /beekeeper/);
  assert.match(p.steps[1], /核对.*归档/);
  assert.equal(b.picks.length, 1);
  for (const change of [
    { authorKey: first.authorKey },
    { threadId: first.threadId },
    { text: "I am a manager and I need to archive hive inspection cards." },
    { text: "I need to archive hive inspection cards." },
    { kind: "supply" as const },
  ])
    assert.equal(run([first, { ...next, ...change }]).picks.length, 0);
});

test("本机研究只纳入允许的公开片段，预留一条反证并传递陌生任务", async () => {
  const { researchInput } = await import("../backend/research-worker.ts");
  const e = [
    row(1, "I would pay $25 to reconcile ferry passenger manifests."),
    row(2, "We have to manually compare ferry passenger manifests on Mondays."),
    row(3, "A built-in option can verify ferry passenger manifests.", { kind: "counter" }),
    row(4, "I have to compare ferry passenger manifests manually at the gate.", { manual: true }),
  ];
  const p = run(e).products[0];
  const input = researchInput({ evidence: e } as import("../types.ts").Dashboard, p);
  assert.deepEqual(
    input.examples.map((ex) => ex.id),
    [1, 2, 3],
  );
  assert.equal(input.examples.at(-1)?.counter, true);
  assert.match(input.task, /ferry passenger manifest/);
  assert.ok(input.proposal);
});

test("陌生对象留原词用于追踪，台账规划只在提到离线时包含离线需求", () => {
  const sample = row(19, "I wanted to replace my orchard tracking spreadsheet and it took weeks of effort.", {
    kind: "pain",
  });
  const online = run([sample]).products[0],
    local = run([{ ...sample, text: sample.text + " I need offline support." }]).products[0];
  assert.equal(online.search, "orchard tracking spreadsheet");
  assert.equal(online.key, local.key);
  assert.doesNotMatch(online.promise, /离线/);
  assert.match(local.promise, /离线/);
});

test("已存或否决的单步任务不能被新增步骤抢掉，换动作的组合不能继承原试点付款", () => {
  const check = row(1, "As a beekeeper, I manually check hive inspection cards before winter.");
  const archive = row(2, "I am a beekeeper and I need to archive hive inspection cards after harvest.");
  const verify = row(3, "As a beekeeper, I manually verify hive inspection cards each week.");
  const publish = row(4, "As a beekeeper, I have to send hive inspection cards by mail.");
  const single = run([check, verify]).products[0];
  const combo = run([check, archive]).products[0];
  const denied: Setting = {
    productKey: single.key,
    domain: single.domain,
    reason: "dismiss",
    risks: [],
    ratings: {},
    version: 1,
  };
  const added = run([check, verify, archive], { cards: [saved(7, [1, 3], single.key)], settings: [denied] });
  assert.deepEqual(added.picks, []);
  assert.equal(added.products.find((p) => p.key === single.key)?.cardId, 7);
  assert.deepEqual(run([check, verify, archive], { settings: [denied] }).picks, []);
  const changed = run([{ ...check, confirmed: true, level: 4, proofFor: 7 }, publish], {
    cards: [saved(7, [1, 2], combo.key)],
  }).products[0];
  assert.notEqual(changed.key, combo.key);
  assert.equal(changed.assessment.level, 0);
});
test("通用卡增加关联报价样本仍不改成报价产品；同一段中无关消费不当作付费意向", () => {
  const rows = [
    ...imports(),
    row(9, "I need to import supplier price files in CSV without losing leading zeros."),
    row(10, "I manually set CSV column types on import of vendor price files."),
  ];
  const p = run(rows, { cards: [saved(7, [5, 6, 9, 10], "import-guard")] }).products[0];
  assert.equal(p.key, "import-guard");
  assert.doesNotMatch(p.title, /供应商|报价/);
  const [a] = delivery();
  const unrelated = row(11, "I paid $30 for a parking permit. My workflow silently fails to deliver email.");
  assert.equal(unrelated.level, 3);
  assert.deepEqual(run([a, unrelated]).products[0]?.paymentHints, []);
});

test("报价方案只引用可定位的报价反馈，不能拿无关导入错误充当第二个同类用户", () => {
  const quotes = [
    row(11, "I need to import vendor price files in CSV and preserve leading zeros."),
    row(12, "We have to set column types for supplier price files on CSV import."),
  ];
  const all = [...imports(), ...quotes];
  const p = run(all).products.find((p) => p.key === "supplier-import")!;
  assert.deepEqual(p.ids.toSorted(), [11, 12]);
  assert.ok(p.solo);
  const card = saved(7, [11, 12], p.key);
  const current = run([...imports(), quotes[0]], { cards: [card] }).products[0];
  assert.equal(current.key, p.key);
  assert.equal(current.single, true);
  assert.equal(
    run(imports(), { cards: [card] }).products.some((p) => p.key === card.productKey),
    false,
  );
});

test("定期核对两份资料还原为可自助交付的候选；旧帖不能变成当下已确认的购买", () => {
  const a = row(
    31,
    "Each month I export the CSVs of bank transactions and manually match the invoices, then I hand them to my accountant. I can't sign up for an existing service.",
    { publishedAt: "2024-12-17T14:44:52.000Z" },
  );
  const b = run([a]);
  const p = b.products[0];
  assert.equal(p.oldPost, "2024-12-17");
  assert.match(p.finding, /2024-12-17/);
  assert.ok(p.novel && p.single);
  assert.deepEqual(b.picks, []);
  assert.equal(p.assessment.level, 0);
  assert.match(p.title, /银行流水与发票/);
  assert.match(p.current, /会计/);
  assert.match(p.mvp, /不自动记账/);
  assert.ok(p.alternatives.some((x) => x.name.includes("Dext") && x.price?.includes("£290")));
  const other = run([row(32, "I manually compare shipping manifests with warehouse logs every day.")]).products[0];
  assert.match(other.title, /发货清单与仓储记录/);
  assert.doesNotMatch(other.title, /发票/);
  assert.equal(
    other.alternatives.some((x) => x.name.includes("Dext")),
    false,
  );
});

test("第一人称建议、否定、转述不是需求，明确自述反例不能漏组", () => {
  for (const phrases of [
    [
      "I suggest you manually compare bank statements and invoices every month.",
      "I recommend that you manually match invoices with bank statements each week.",
    ],
    ["I never manually compare invoice lists every month.", "I do not manually compare invoice lists every week."],
    [
      "We advise you to manually compare invoice lists each morning.",
      "I asked them to manually compare invoice lists every morning.",
    ],
  ])
    assert.equal(run(phrases.map((s, i) => row(i + 1, s))).products.length, 0);
  const a = row(
    41,
    "Every Monday I manually compare bank statements against invoices. I have no contact with my accountant.",
    { publishedAt: "2019-12-04T13:00:00Z" },
  );
  const b = row(42, "Each quarter I match invoices with bank statements by hand.", { publishedAt: null });
  const c = row(43, "I manually compare invoices with bank statements every day. The bank already fixed the issue.", {
    kind: "counter",
    confirmed: true,
    level: 0,
  });
  const p = run([a, b, c]).products[0];
  assert.ok(p && !p.single);
  assert.doesNotMatch(p.current, /交给会计/);
  assert.equal(p.oldPost, "2019-12-04");
  assert.match(p.finding, /日期未知/);
  assert.deepEqual(p.recurring, [41, 42]);
  assert.deepEqual(p.objections, [43]);
});

test("单机摘录上限内优先读新增公开反馈；手工记录不可挤掉可用输入", async () => {
  const { researchInput } = await import("../backend/research-worker.ts");
  const rows = [11, 12, 13, 14, 87, 88].map((id) =>
    row(
      id,
      "We manually check batch delivery reports for unit " +
        id +
        ". I need assistance from team " +
        String.fromCharCode(id + 65) +
        ".",
      { manual: id === 88, kind: "pain" },
    ),
  );
  const p = run(delivery()).products[0];
  const input = researchInput({ evidence: rows } as import("../types.ts").Dashboard, {
    ...p,
    ids: rows.map((e) => e.id),
  });
  assert.deepEqual(
    input.examples.map((e) => e.id),
    [87, 14, 13, 12],
  );
});

test("note that 与 lost my mind 不能凑成笔记丢失，缺少报表功能也不能充当反证", () => {
  const real = row(11, "All of my notes for every single class were missing after an update.", {
    kind: "pain",
    level: 1,
  });
  const related = row(12, "Half of my notes will disappear sometimes.", { kind: "related", level: 0 });
  const issue = row(13, "I need a clean environment for each session. I want to note that I haven't lost my mind.");
  const missing = row(14, "The thing I am missing is a way to render reports in Obsidian notes.", {
    kind: "counter",
    resolved: true,
    level: 0,
  });
  const p = run([real, related, issue, missing]).products.find((p) => p.key === "note-recovery")!;
  assert.deepEqual(p.ids, [11, 12]);
  assert.deepEqual(p.counterIds, []);
  assert.equal(p.single, true);
  const withLoss = run([
    real,
    related,
    row(15, "I lost all my notes after renaming a page.", { kind: "pain", level: 1 }),
    row(16, "I recovered the missing notes.", { kind: "counter", resolved: true, level: 0 }),
  ]);
  assert.deepEqual(withLoss.picks, ["note-recovery"]);
  assert.deepEqual(withLoss.products[0].counterIds, [16]);
});

test("产品日报保留本机供给入口，隐藏来源失效时不保留其标题或链接", async () => {
  const { renderReport } = await import("../backend/report.ts");
  const text = "Plugin details: import CSV columns into the database.",
    title = "[New Plugin] Paperfield";
  const e = row(103, text, { type: "post", title, ...classify(title, text) });
  const data = {
    cards: [],
    generatedAt: stamp,
    evidence: [...imports(), e],
    logs: [],
    sources: [],
    business: run([...imports(), e]),
  };
  const md = renderReport(data);
  assert.match(md, /Paperfield.*供给.*discussion\/103/);
  const removed = renderReport({ ...data, evidence: imports() });
  assert.doesNotMatch(removed, /Paperfield|discussion\/103/);
});

test("语义初筛独立发现同一操作，不能借匿名、转贴、重复作者或模型意见抬高已核评分", () => {
  const texts = ["My orchard receipts take ages to inspect.", "Our orchard receipts are difficult to audit."];
  const [a, b] = texts.map((text, i) => row(i + 1, text, { kind: "related", level: 0 }));
  assert.equal(run([a, b]).products.length, 0);
  a.demand = b.demand = { kind: "pain", action: "verify", object: "orchard receipts" };
  const model = run([a, b]);
  const [idea] = model.products;
  assert.ok(idea.demand?.generated);
  assert.equal(idea.demand.support, 2);
  assert.equal(idea.assessment.level, 0);
  assert.equal(idea.assessment.people, 0);
  assert.equal(idea.assessment.score, 0);
  assert.equal(idea.single, false);
  assert.deepEqual(model.picks, [idea.key]);
  for (const patch of [
    { authorKey: a.authorKey },
    { authorKey: null },
    { threadId: a.threadId },
    { url: a.url },
    { text: a.text },
    { resolved: true },
    { manual: true },
    { confirmed: true },
    { supplyLocked: true },
    { withdrawn: true },
    { demand: { ...b.demand, action: "find" } },
    { demand: { ...b.demand, object: "made up words" } },
  ]) {
    assert.deepEqual(run([a, { ...b, ...patch }]).picks, []);
  }
  assert.deepEqual(
    run([a, b], {
      settings: [{ productKey: idea.key, domain: idea.domain, reason: "dismiss", ratings: {}, risks: [], version: 1 }],
    }).picks,
    [],
  );
});

test("单例进待补证，AI 判断存在替代时不把原有两例当作双重支持", () => {
  const single = row(1, "I have to redo my orchard receipts", {
    kind: "related",
    level: 0,
    demand: { kind: "repeat", action: "verify", object: "orchard receipts" },
  });
  assert.ok(run([single]).products.some((p) => p.single && p.demand?.generated));
  const pair = delivery();
  const old = run(pair, { topics: [topic(workflow, [1, 2])] });
  assert.equal(old.picks.length, 1);
  pair[1].demand = { kind: "solved", action: "other", object: "" };
  const b = run(pair, { topics: [topic(workflow, [1, 2])] });
  assert.equal(b.products[0].demand?.contrary, 1);
  assert.equal(b.picks.length, 0);
  assert.deepEqual(b.products[0].assessment, old.products[0].assessment);
});

test("人工确认不会断开已存 AI 任务；同帖另一件事不能借给本任务当第二例", () => {
  const item = row(12, "I cannot recover my downloaded books after a reset.", {
    kind: "related",
    level: 0,
    demand: { kind: "pain", action: "restore", object: "downloaded books" },
  });
  const [found] = run([item]).products;
  const kept = run([{ ...item, confirmed: true, kind: "pain", level: 1 }], { cards: [saved(7, [12], found.key)] });
  assert.ok(kept.products.some((p) => p.cardId === 7 && p.key === found.key));
  const rows = delivery();
  rows[1] = {
    ...rows[1],
    kind: "related",
    level: 0,
    text: "Delivery works. My downloaded books are unavailable.",
    demand: item.demand,
  };
  assert.deepEqual(run(rows, { topics: [topic(workflow, [1, 2])] }).picks, []);
});
