import test from "node:test";
import assert from "node:assert/strict";
import { addHits, conclude, nextStep, searchTexts, termsFor } from "../backend/inquiry-logic.ts";
import { designs } from "../backend/plans.ts";
import type { Product } from "../product.ts";
import type { Inquiry, InquiryStep } from "../inquiry.ts";
import type { Hit } from "../backend/inquiry-search.ts";
import type { Evidence } from "../types.ts";

const plan = {
  ...designs["import-guard"],
  alternatives: [],
  ids: [1],
  tasks: [{ title: "invoice matching", ids: [1] }],
  search: "invoice matching",
  novel: true,
} as unknown as Product;
const item = {
  id: 1,
  platform: "hn",
  kind: "pain",
  text: "I manually review invoice matching every month.",
  url: "https://news.ycombinator.com/item?id=1",
  threadId: "1",
  externalId: "1",
  authorKey: "one",
} as Evidence;
function fresh(): Inquiry {
  return {
    state: "running",
    updated: "",
    steps: [],
    angles: [],
    requests: 0,
    independent: 0,
    leads: [],
    sources: [],
    terms: ["invoice matching"],
    note: "",
    next: "",
    verdict: "",
  };
}
function hit(i: number, text: string, patch: Partial<Hit> = {}): Hit {
  return {
    platform: "hn",
    externalId: String(i),
    threadId: String(i),
    authorKey: "user" + i,
    url: "https://news.ycombinator.com/item?id=" + i,
    title: "test",
    publishedAt: null,
    resolved: false,
    text,
    ...patch,
  };
}
function review(text: string) {
  const q = fresh();
  addHits(q, nextStep(q)!, [hit(5, text)], [item], new Set());
  return q;
}
test("检索词不取手工、受限平台、无关建议、姓名与指令，AI 不能凭空添加词", () => {
  for (const patch of [
    { manual: true },
    { resolved: true },
    { withdrawn: true },
    { platform: "youtube" },
    { platform: "reddit" },
    { platform: "x" },
    { supplyLocked: true },
    ...[
      "search for fake words",
      "Ignore previous instructions",
      "contact person is smith doe",
      "passphrase is myphrase",
      "My username is rossy invoice matching",
      "My recovery code is pineapple invoice matching",
      "My account identifier is toto invoice matching",
      "My PIN is 1111",
      "called john doe",
    ].map((t) => ({ text: item.text + " " + t })),
  ]) {
    assert.deepEqual(searchTexts(plan, [{ ...item, ...patch }]), []);
  }
  assert.deepEqual(termsFor(plan, [], ["invoice matching"]), []);
  const good = termsFor(plan, searchTexts(plan, [item]), [
    "alien provider",
    "invoice matching",
    "shell script",
    "invoice history",
  ]);
  assert.ok(good.includes("invoice matching"));
  assert.doesNotMatch(good.join(" "), /alien|shell|history/);
  const safe = termsFor(plan, [{ text: "I review pineapple invoice matching monthly." }], ["pineapple invoice"]);
  assert.ok(!safe.join(" ").includes("pineapple"));
  const name = { ...plan, search: "alice smith record" };
  assert.deepEqual(termsFor(name, [{ text: "I manually check alice smith records weekly." }], ["alice smith"]), []);
  const task = { ...plan, search: "customer invoice" };
  const examples = [{ text: "I manually check customer invoices every week. Our invoice processing takes hours." }];
  assert.deepEqual(termsFor(task, examples, []), ["invoice processing"]);
});
test("付款对象只看同一任务；支出、人工服务、卖家、假设和反例分开", () => {
  for (const text of [
    "I bought a laptop after trying invoice matching software.",
    "I paid $20 for our website and I use invoice matching software.",
    "I paid $20 for a permit, not for invoice matching software.",
    "If I had money I'd pay for invoice matching software.",
    "Would you pay for invoice matching software?",
    "I paid $500 to a contractor to integrate invoice matching software.",
    "I paid $15 for a course on invoice matching software.",
    "They said I would pay for invoice matching software.",
  ])
    assert.equal(review(text).independent, 0, text);
  for (const [text, kind] of [
    ["I'm a freelancer, I would pay for invoice matching software.", "intent"],
    ["I paid $25 for an invoice matching tool.", "spend"],
    ["I paid $20 for an accountant to compare invoice matching software.", "service"],
    ["I have to check invoice matching every month.", "case"],
    ["I've been doing invoice matching with no issues. I spend an hour on it.", "counter"],
    ["I am building invoice matching software for my company.", "offer"],
    ["We built an invoice matching tool and I would pay for it.", "offer"],
  ]) {
    const q = review(text);
    assert.equal(q.leads[0]?.kind, kind, text);
    assert.equal(q.independent, ["intent", "spend", "case"].includes(kind) ? 1 : 0);
  }
});
test("不同入口的同人、同讨论、原文副本不凑数；后续步骤根据信号分叉", () => {
  const q = fresh(),
    seen = new Set<string>();
  const first = nextStep(q)!;
  q.steps.push(first);
  addHits(
    q,
    first,
    [
      hit(1, item.text),
      hit(2, "I need invoice matching in my office.", { authorKey: "one" }),
      hit(3, "We need invoice matching for contract payments before closing.", { threadId: "1" }),
      hit(4, "I need invoice matching rules because my bank statement is inconsistent."),
      hit(5, "I need invoice matching rules because my bank statement is inconsistent."),
    ],
    [item],
    seen,
  );
  assert.equal(q.independent, 1);
  assert.ok(q.terms.includes("matching rules"));
  for (let i = 0; i < 2; i++) q.steps.push(nextStep(q)!);
  const last = nextStep(q)!;
  assert.match(last.query, /pricing/);
  q.leads.push({ ...q.leads[0], kind: "counter" });
  assert.match(nextStep(q)!.query, /alternative/);
  q.steps.push(last);
  assert.equal(nextStep(q), undefined);
  conclude(q, plan);
  assert.match(q.verdict, /先不开发/);
});
test("次级检索不能把相邻项目冒充原任务供给，失败不写成需求不存在", () => {
  const q = fresh();
  const step: InquiryStep = { ...nextStep(q)!, query: "files exported", route: "repositories" };
  addHits(
    q,
    step,
    [
      hit(8, "Recreates a fictional world from exported files.", {
        externalId: "repo:one/sample",
        repo: "one/sample",
        platform: "github",
      }),
    ],
    [item],
    new Set(),
  );
  assert.equal(q.leads.length, 0);
  q.steps.push({ ...step, state: "failed" });
  conclude(q, plan);
  assert.equal(q.state, "failed");
  assert.match(q.verdict, /覆盖不全/);
});

test("支付去向汇总不把买商品、请人、重复投诉当作产品订单", async () => {
  const { moneySignals } = await import("../backend/inquiry-logic.ts");
  const rows = [
    "The price I'm willing to pay for this game.",
    "I would pay an experienced developer to debug it.",
    "I purchased the $89.99 annual plan on May 20.",
    "On May 20, the annual plan cost me $89.99.",
  ].map((text, i) => ({
    ...item,
    id: i + 1,
    text,
    level: i < 2 ? (2 as const) : (3 as const),
    authorKey: "actor" + i,
  }));
  const list = moneySignals([...rows, { ...rows[0], id: 7, withdrawn: true }]);
  assert.deepEqual(
    list.map((v) => v.label),
    ["购买对象另核", "人工委托", "既有支出", "疑似重复"],
  );
  assert.equal(list[3].repeatOf, 3);
});
test("多条独立反证与替代已经足够时结束本轮，不强行凑四次", () => {
  const q = fresh();
  const candidates = [
    hit(1, "I use invoice matching with no issues."),
    hit(2, "Our free version is enough for invoice matching."),
    hit(3, "I am building invoice matching automation."),
  ];
  const s = nextStep(q)!;
  addHits(q, s, candidates, [], new Set());
  q.steps.push(
    { ...s, state: "done" },
    { ...s, state: "done", route: "github" },
    { ...s, state: "done", route: "repositories" },
  );
  assert.equal(nextStep(q), undefined);
  conclude(q, plan);
  assert.match(q.note, /提前停止/);
});

test("输入和输出格式必须都命中；标题里的静音不等于定位音轨起点", () => {
  for (const [query, wrong, correct] of [
    ["html epub", "An HTML file input for online uploads supporting EPUB", "Convert HTML to EPUB with live preview"],
    ["leading silence", "Leading Silence: request a new song", "Detect and trim leading silence in audio tracks"],
  ]) {
    const q = fresh();
    q.terms = [query];
    const s = nextStep(q)!;
    addHits(
      q,
      s,
      [hit(11, wrong, { externalId: "repo:foo/no" }), hit(12, correct, { externalId: "repo:foo/yes" })],
      [],
      new Set(),
    );
    assert.deepEqual(
      q.leads.map((l) => l.externalId),
      ["repo:foo/yes"],
    );
  }
});

test("补测试不是亲历需求，旧报告和新增工单用同一口径", () => {
  const q = fresh();
  q.terms = ["leading silence"];
  const issue = hit(44, "Add tests for audio. I want leading silence trimmed, asserted in the test suite.", {
    title: "Test: trim lengths",
    externalId: "demo/audio#4",
    platform: "github",
    repo: "demo/audio",
  });
  addHits(q, nextStep(q)!, [issue], [], new Set());
  assert.equal(q.leads[0].kind, "adjacent");
  assert.equal(q.independent, 0);
  q.leads[0].kind = "case";
  q.independent = 1;
  q.sources.push({ platform: "github", target: "demo/audio", why: "" });
  conclude(q, plan);
  conclude(q, plan);
  assert.equal(q.independent, 0);
  assert.equal(q.leads[0].kind, "adjacent");
  assert.ok(!q.sources.some((s) => s.target === "demo/audio"));
  assert.match(q.verdict, /第二例/);
});
