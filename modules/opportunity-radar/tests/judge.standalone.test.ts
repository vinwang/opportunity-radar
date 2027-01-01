import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { evaluateDemand, evaluationInputs } from "../backend/demand-evaluation.ts";
import { assess, classify, suggestGroup } from "../backend/judge.ts";
import type { Evidence, Opportunity } from "../types.ts";

test("低成本分流：报价、转述、否定、自荐和已解决的需求不算付款", () => {
  for (const text of [
    "竞品标价 29 美元",
    "Pricing: $29 per month",
    "转发：我花了30元",
    "> I paid $29 for it",
    "我不愿意付费",
    "I would not pay for this",
    "我付了0元",
    "If I paid $9 for this I would regret it.",
    "我开发了这个工具，用户愿付20元",
    "Show HN: I built a tool because I paid $29 for one",
  ])
    assert.equal(classify("", text).level, 0, text);
  assert.equal(classify("", "I bought the plugin", true).kind, "counter");
  assert.equal(classify("", "订阅有点贵，免费版够用").kind, "counter");
  assert.equal(classify("Show HN: Batch sync", "$29").kind, "supply");
  assert.equal(classify("", "Poor subtitles don’t really bother me. I watch them every day.").kind, "counter");
  assert.equal(classify("", "别人认为要手动核对，这对我来说不是问题。").kind, "counter");
  assert.equal(classify("", "The app doesn't save my files after editing.").kind, "pain");
});

test("区分时间损失、询价、意向和替代支出；真实订单也不自动标 E4", () => {
  const time = classify("校对问题", "每周手动对齐字幕花了2小时");
  assert.equal(time.level, 1);
  assert.equal(time.cost, true);
  assert.equal(classify("", "我每周处理订单对账1小时，需要人工复核。").cost, true);
  assert.equal(classify("", "买这个工具，每周可节省1小时。").cost, false);
  assert.equal(classify("", "I manually align every episode").cost, false);
  for (const text of ["愿付 20 美元", "I'd pay $25", "请问怎么收费", "What is the price? How much do you charge?"]) {
    const result = classify("", text);
    assert.equal(result.level, 2, text);
    assert.equal(result.cost, false);
  }
  for (const text of ["我们已经买了这个软件", "I paid $29 for this pilot", "We've hired an editor"]) {
    const result = classify("", text);
    assert.equal(result.level, 3, text);
    assert.equal(result.cost, true);
  }
});

test("具体故障可作为线索，泛功能建议和修复公告不代表付费", () => {
  assert.equal(classify("Export", "Saving is broken after the first export.").level, 1);
  assert.equal(classify("Playback", "When I press play the text disappears.").level, 1);
  assert.equal(classify("Subtitle", "It would be handy to show the start time").level, 0);
  assert.equal(classify("Fixed in v5", "After startup it crashes").kind, "counter");
});

test("个人明确询价可独立复查；无预算、广告、转述和询问他人意向不算付费", () => {
  for (const s of [
    "I'd happily pay $19 for invoice reconciliation",
    "How much would this cost?",
    "We have a budget of $99 for invoices",
    "I can pay $100 to fix this",
    "我愿意花 50 元解决这个问题",
    "我想问一下多少钱？",
    "我愿出200元购买软件",
  ]) {
    assert.equal(classify("", s).level, 2, s);
  }
  for (const s of [
    "We will pay you $50 per referral",
    "Is anyone willing to pay for this?",
    "My budget is $0",
    "We have no budget",
    "I would pay $0.00 for that",
    "My customers said they'd pay $9",
    "I got paid $350 to write this review",
    "愿意付费吗？限时特价 199 元，点击购买",
    "有人愿付 20 元吗？",
    "用户表示愿意付费",
    "你愿意支付多少钱？",
    "我的预算是0元",
    "这款工具的标价是 99 美元",
    "公司宣传：我们愿付每笔订单 10% 佣金",
    "My budget is unknown",
    "My budget is 0",
    "我的预算待定",
    "My boss said I'd pay $39",
    "I would pay nothing",
    "We pay $10 for referrals",
    "Sign up now and I will pay you $20",
    "My budget tracker is broken",
    "我做了个表格，点击下载免费试用，我愿付20元",
    "Sign up now! How much does it cost? Just $12!",
  ])
    assert.ok(classify("", s).level < 2, s);
  assert.equal(classify("", "I built a spreadsheet to track all the refunds manually.").kind, "pain");
  assert.equal(classify("", "I paid $30 for this app. Can I import my own files?").level, 3);
  assert.equal(classify("", "I paid $30 but I need a free alternative").level, 3);
});

test("仅给单义任务建议分组，不把泛讨论强行归成具体需求", () => {
  assert.equal(suggestGroup("整季字幕", "批量调整时码"), "批量时码处理");
  assert.equal(suggestGroup("Batch forced alignment", "subtitle files"), "批量时码处理");
  assert.equal(suggestGroup("多文件", "按术语表核对译名"), "术语一致性");
  assert.equal(suggestGroup("Token usage", "billing"), "Token 费用");
  assert.equal(suggestGroup("字幕校对", "大家怎么做"), null);
  assert.equal(suggestGroup("批量对时", "术语表"), null);
  assert.equal(suggestGroup("batch sync", "cloud photos"), null);
  assert.equal(suggestGroup("", "We spend hours reconciling orders"), "订单对账");
  assert.equal(suggestGroup("", "批量核对两家店的订单，月底对账太慢"), "订单对账");
  assert.equal(suggestGroup("", "invoice reconciliation"), "发票对账");
  assert.equal(suggestGroup("", "订单和发票如何对账"), null);
  assert.equal(suggestGroup("", "How do you crop product photos?"), "商品图片尺寸适配");
  assert.equal(suggestGroup("", "批量裁剪商品图"), "商品图片尺寸适配");
});

const now = new Date("2026-12-26T08:00:00Z");
const card: Opportunity = {
  id: 1,
  title: "整季字幕",
  buyer: "字幕组",
  problem: "时码偏差",
  channel: "公开招募",
  alternative: "编辑器",
  gap: "需逐集重开",
  nextStep: "访谈",
  stopRule: "已有批处理就停",
  decision: "watch",
  rationale: "",
  reviewOn: null,
  ratings: {},
  updatedAt: now.toISOString(),
};
function item(id: number, props: Partial<Evidence> = {}): Evidence {
  return {
    id,
    sourceId: 1,
    platform: "github",
    externalId: String(id),
    threadId: "A",
    type: "comment",
    url: `https://example.org/A#${id}`,
    title: "",
    text: "手工同步",
    authorKey: `user-${id}`,
    publishedAt: now.toISOString(),
    discoveredAt: now.toISOString(),
    updatedAt: null,
    historical: false,
    revision: 1,
    withdrawn: false,
    resolved: false,
    kind: "pain",
    level: 1,
    cost: false,
    reason: "",
    confirmed: true,
    group: null,
    proofFor: null,
    sourceName: "示例",
    manual: false,
    seenAt: now.toISOString(),
    ...props,
  };
}
const sample = [
  item(1, { cost: true }),
  item(2),
  item(3, { threadId: "B", level: 2 }),
  item(4, { kind: "supply", level: 0 }),
];

test("未确认、匿名、撤回、相邻任务、无原文和已修复不抬升人数、等级或成本", () => {
  const evidence = [
    item(1),
    item(2, { authorKey: "user-1" }),
    item(3, { level: 3, cost: true, confirmed: false }),
    item(4, { level: 4, cost: true, authorKey: null }),
    item(5, { level: 4, withdrawn: true }),
    item(6, { level: 3, cost: true, kind: "related" }),
    item(7, { level: 2, url: "" }),
    item(8, { resolved: true, level: 3, cost: true }),
    item(9, { kind: "counter", confirmed: false }),
  ];
  const a = assess(card, evidence, now);
  assert.deepEqual([a.people, a.threads, a.counterCount, a.level, a.hasCost], [1, 1, 1, 1, false]);
  assert.equal(a.eligible, false);
});

test("先准入再排序：同帖多人不同于多个讨论，完整证据也不能覆盖人工暂停", () => {
  assert.equal(assess(card, sample, now).eligible, true);
  assert.equal(assess(card, sample.slice(0, 3), now).eligible, false);
  assert.equal(
    assess(
      card,
      sample.map((e) => ({ ...e, threadId: "A" })),
      now,
    ).eligible,
    false,
  );
  assert.equal(
    assess(
      card,
      sample.map((e) => ({ ...e, cost: false })),
      now,
    ).eligible,
    false,
  );
  assert.equal(
    assess(
      card,
      sample.map((e) => ({ ...e, level: 1 })),
      now,
    ).eligible,
    false,
  );
  for (const decision of ["paused", "testing", "dropped"] as const)
    assert.equal(assess({ ...card, decision }, sample, now).eligible, false);
  for (const key of ["reach", "delivery", "gap", "upkeep"])
    assert.equal(assess({ ...card, ratings: { [key]: 0 } }, sample, now).eligible, false);
  for (const key of ["channel", "buyer", "alternative", "gap", "problem", "nextStep", "stopRule"])
    assert.equal(assess({ ...card, [key]: " " }, sample, now).eligible, false);
});

test("占位答复、跨卡款项和重复身份不能令候选通过", () => {
  for (const [key, value] of [
    ["buyer", "未知"],
    ["buyer", "假设为剪辑师，采购权待核。"],
    ["channel", "找不到合规渠道"],
    ["channel", "尚未触达；若获授权，可考虑公开招募。"],
    ["alternative", "未找到替代品"],
    ["gap", "待核实是否还有价值"],
    ["problem", "N/A"],
    ["nextStep", "？"],
    ["stopRule", "暂不清楚"],
    ["channel", "目前找不到合规渠道"],
    ["buyer", "买家：待核对"],
    ["alternative", "暂无竞品"],
  ])
    assert.equal(assess({ ...card, [key]: value }, sample, now).eligible, false, value);
  assert.equal(assess({ ...card, stopRule: "若找不到合规渠道就停" }, sample, now).eligible, true);
  assert.equal(
    assess(
      card,
      sample.map((e) => (e.level === 2 ? { ...e, proofFor: 22 } : e)),
      now,
    ).level,
    1,
  );
});

test("人工证据、权重、未知项互相独立，不按已知比例放大", () => {
  const a = assess({ ...card, ratings: { pain: 0.5, payment: 1, fit: 0 } }, [...sample, item(5, { level: 4 })], now);
  assert.equal(a.level, 4);
  assert.equal(a.score, 27.5);
  assert.equal(a.unknown, 55);
  assert.equal(assess(card, sample, now).unknown, 100);
});

test("首次导入、同人多帖、未知日期和未来日期不虚增近期趋势", () => {
  const a = assess(
    card,
    [
      item(1),
      item(2, { authorKey: "user-1", publishedAt: "2026-12-06T08:00:00Z" }),
      item(3, { publishedAt: "2026-11-26T16:00:00+08:00", historical: true }),
      item(4, { publishedAt: "2026-09-27T08:00:00Z", historical: true }),
      item(5, { publishedAt: "2020-01-01T00:00:00Z", historical: true }),
      item(6, { publishedAt: null }),
      item(7, { publishedAt: "2027-01-01T00:00:00Z" }),
      item(8, { publishedAt: "2026-12-19T08:00:00Z", platform: "hn" }),
    ],
    now,
  );
  assert.deepEqual(a.trend, { d7: 2, d30: 3, d90: 4 });
  assert.equal(a.platforms, 2);
  assert.equal(a.threads, 2);
});

test("发布帖需要标题标签和发布证据，不把带疑问的用户反馈误作供给", () => {
  const item = classify(
    "[New Plugin] Form Helper",
    "Plugin details: when submitting, shows which value is missing. Demo page and plugin page.",
  );
  assert.deepEqual([item.kind, item.cost, item.level], ["supply", false, 0]);
  assert.equal(
    classify("[Plugin Update] Animation", "Version 1.4 is live. What's new: performance and reliability.").kind,
    "supply",
  );
  assert.equal(
    classify("[Plugin Update] Trouble signing in", "I can't use the plugin after updating it.").kind,
    "pain",
  );
  assert.equal(classify("", "Plugin details are missing after I upgraded.").kind, "pain");
});

test("冻结需求挑战集：同批比较原规则和显式提供的 AI 票；缺失、未标注、隐私门槛不算 AI 阴性", () => {
  const data = JSON.parse(readFileSync(new URL("../evaluation/demand-v1.json", import.meta.url), "utf8"));
  const inputs = evaluationInputs(data);
  const baseline = evaluateDemand(data);
  assert.equal(baseline.labels, "synthetic");
  assert.equal(baseline.rule.n, data.cases.filter((c: { label: boolean | null }) => c.label != null).length);
  assert.equal(baseline.ai, null);
  assert.equal(baseline.aiCoverage.ready, 0);
  assert.ok(inputs.ineligible.includes("en-gate-25"));
  const selected = inputs.inputs.find((r) => r.id === "en-repeat-01")!;
  const negative = inputs.inputs.find((r) => r.id === "en-negative-12")!;
  const failed = inputs.inputs.find((r) => r.id === "zh-repeat-03")!;
  const predictions = {
    datasetHash: inputs.datasetHash, modelVersion: "fixture-only", provenance: "synthetic",
    outputs: [
      { id: selected.id, inputHash: selected.inputHash, state: "ready", vote: { kind: "repeat", action: "verify", object: null } },
      { id: negative.id, inputHash: negative.inputHash, state: "ready", vote: { kind: "other", action: "other", object: null } },
      { id: failed.id, inputHash: failed.inputHash, state: "failed" },
    ],
  };
  const result = evaluateDemand(data, predictions);
  assert.equal(result.ai?.ruleMatched.n, 2);
  assert.equal(result.ai?.aiMatched.n, 2);
  assert.equal(result.ai?.aiMatched.tp, 1);
  assert.equal(result.ai?.aiMatched.tn, 1);
  assert.equal(result.ai?.provenance, "synthetic");
  assert.equal(result.aiCoverage.failed, 1);
  assert.equal(result.aiCoverage.ready, 2);
  assert.equal(result.aiCoverage.missing, inputs.inputs.length - 3);
  assert.throws(() => evaluateDemand(data, { ...predictions, datasetHash: "0".repeat(64) }), /冻结样本集/);
  assert.throws(() => evaluateDemand(data, { ...predictions, outputs: [...predictions.outputs, predictions.outputs[0]] }), /不匹配/);
  assert.throws(() => evaluateDemand(data, { ...predictions, outputs: [{ ...predictions.outputs[0], inputHash: "wrong" }] }), /不匹配/);
  assert.throws(() => evaluateDemand(data, { ...predictions, outputs: [{ ...predictions.outputs[0], vote: { kind: "pain", action: "verify", object: 200 } }] }));
  assert.throws(() => evaluationInputs({ ...data, provenance: "human" }), /出处和冻结修订标识/);
});


test("待验证方向把作者、讨论及镜像的传递重复视为同一案例，不夸大第二例",async()=>{
  const {summarizeDirection}=await import("../backend/discovery-center.ts");
  const item=(id:number,authorKey:string,url:string,text:string,threadId:string)=>({
    id,platform:"rss",authorKey,url,text,threadId,kind:"pain",confirmed:true,resolved:false,supplyLocked:false,
    withdrawn:false,title:"Actual task",reason:"核实原文"
  }) as Evidence;
  const a=item(1,"author-a","https://example.org/a","I have to check the first file.","a");
  const b=item(2,"author-a","https://example.org/b","Manual repeat from the same person.","b");
  const c=item(3,"author-c","https://example.org/b","Manual repeat from the same person.","c");
  const d=item(4,"author-d","https://example.org/d","A different case with independent content.","d");
  for(const trio of [[a,b,c],[c,b,a],[a,c,b]])assert.equal(summarizeDirection(trio).independentCases,1);
  assert.equal(summarizeDirection([a,b,c,d]).independentCases,2);
});

test("简报优先可核的重复任务负担，保留已核痛点与来源分散、未分类抽样；不把抽样当需求",async()=>{
  const {discoveryBriefScore,pickDiscoveryBrief}=await import("../backend/discovery-center.ts");
  const sample=(id:number,text:string,overrides:Partial<Evidence>={})=>({
    id,platform:"rss",sourceId:id%3+1,url:"https://example.org/"+id,authorKey:"alias-"+id,threadId:"thread-"+id,
    kind:"related",title:"Discussion "+id,text,confirmed:false,withdrawn:false,resolved:false,supplyLocked:false,
    discoveredAt:"2027-01-01T05:00:00Z",publishedAt:null,historical:false,group:null,...overrides
  }) as Evidence;
  const repeat=sample(1,"We manually reconcile each packing slip. It takes 40 minutes.");
  const flow=sample(2,"Workflow: the queue keeps getting stuck waiting for signatures.");
  const chinese=sample(3,"我每週逐件分類樣品，耗時兩小時。");
  const generic=sample(4,"Bug: cannot open the toolbar.");
  const japanese=sample(5,"毎週、陶器のサンプルを一つずつ仕分けするのに二時間かかります。",{kind:"noise"});
  const confirmed=sample(6,"Other",{kind:"pain",confirmed:true});
  const solved=sample(7,"Every task took hours.",{demand:{kind:"solved",action:"",object:""}});
  const supply=sample(8,"Each item takes 3 days.",{supplyLocked:true});
  const ai=sample(9,"Another task",{demand:{kind:"pain",action:"",object:""}});
  for(const e of [repeat,flow,chinese])assert.ok(discoveryBriefScore(e)>discoveryBriefScore(generic));
  assert.ok(discoveryBriefScore(confirmed)>discoveryBriefScore(ai));
  assert.ok(discoveryBriefScore(ai)>discoveryBriefScore(repeat));
  assert.equal(discoveryBriefScore(japanese),0);
  const pool=[generic,repeat,chinese,flow,confirmed,ai,japanese,solved,supply];
  assert.deepEqual(new Set(pickDiscoveryBrief(pool,5).map(e=>e.id)),new Set([1,2,3,6,9]));
  const exploration=pickDiscoveryBrief([japanese,generic,supply,solved],1);
  assert.equal(exploration.length,1);assert.equal(exploration[0].id,5);
  assert.deepEqual(pickDiscoveryBrief([japanese,generic],0),[]);
  const duplicates=[sample(10,"same time-consuming daily task"),sample(11,"same time-consuming daily task"),sample(12,"manual weekly ticket review takes 40 minutes")];
  assert.equal(pickDiscoveryBrief(duplicates,5).length,2);
  const sameSource=[sample(13,"each box takes 5 minutes",{sourceId:1}),sample(14,"each shipment takes 5 minutes",{sourceId:1}),
    sample(15,"each pallet takes 5 minutes",{sourceId:2})];
  assert.equal(new Set(pickDiscoveryBrief(sameSource,2).map(e=>e.sourceId)).size,2);
});

test("日常简报不会用五条泛故障凑数，未分类与弱提示各最多一条",async()=>{
  const {pickDiscoveryBrief,discoveryBriefScore}=await import("../backend/discovery-center.ts");
  const row=(id:number,text:string,overrides:Partial<Evidence>={})=>({
    id,platform:"rss",sourceId:id%3+1,url:"https://example.org/unique/"+id,
    authorKey:"alias-"+id,threadId:"thread-"+id,kind:"pain",title:"Post "+id,text,
    confirmed:false,withdrawn:false,resolved:false,supplyLocked:false,
    discoveredAt:"2027-01-01T05:00:00Z",publishedAt:null,historical:false,group:null,...overrides
  }) as Evidence;
  const bugs=Array.from({length:20},(_,i)=>row(i+1,"Error loading the component "+i+"."));
  const unknowns=Array.from({length:12},(_,i)=>row(100+i,"サンプルについて "+i,{kind:"noise"}));
  const task=row(200,"Each batch requires 2 hours of manual inspection.");
  assert.equal(pickDiscoveryBrief(bugs,5).length,1);
  const rejected=row(210,"Every task takes 2 hours.",{kind:"noise",confirmed:true});
  assert.equal(discoveryBriefScore(rejected),0);
  assert.deepEqual(pickDiscoveryBrief([rejected],5),[]);
  const result=pickDiscoveryBrief([...bugs,...unknowns,task],5);
  assert.equal(result.length,3);
  assert.equal(result[0].id,200);
  assert.equal(result.filter(e=>discoveryBriefScore(e)>0&&discoveryBriefScore(e)<3.5).length,1);
  assert.equal(result.filter(e=>discoveryBriefScore(e)===0).length,1);
  const high=Array.from({length:5},(_,i)=>row(300+i,"Reviewed situation "+i,{confirmed:true}));
  assert.deepEqual(new Set(pickDiscoveryBrief([...bugs,...unknowns,...high],5).map(e=>e.id)),new Set(high.map(e=>e.id)));
  assert.equal(pickDiscoveryBrief([...bugs,...unknowns],1).every(e=>discoveryBriefScore(e)===0),true);
});
