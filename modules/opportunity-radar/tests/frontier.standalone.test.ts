import test from "node:test";
import assert from "node:assert/strict";
import { frontier } from "../backend/frontier.ts";
import { classify } from "../backend/judge.ts";
import type { Evidence } from "../types.ts";

function row(id: number, text: string, over: Partial<Evidence> = {}): Evidence {
  const stamp = "2026-12-28T00:00:00Z";
  return {
    id,
    text,
    sourceId: 1,
    sourceName: "公开讨论",
    platform: "hn",
    externalId: String(id),
    threadId: String(id),
    type: "comment",
    title: "I manually compare parent thread titles",
    url: "https://news.ycombinator.com/item?id=" + id,
    authorKey: "guest-" + id,
    publishedAt: stamp,
    updatedAt: null,
    discoveredAt: stamp,
    withdrawn: false,
    resolved: false,
    historical: false,
    revision: 1,
    confirmed: false,
    proofFor: null,
    manual: false,
    seenAt: stamp,
    group: null,
    ...classify("", text),
    ...over,
  };
}

test("开放对象短语：从动作近义、词形和复数变化归并陌生领域，结论不随排序漂移", () => {
  const a = row(1, "As a beekeeper, I spend two hours every week checking hive inspection cards by hand.");
  const b = row(2, "I am a beekeeper and I manually verify each hive inspection card before winter.");
  const c = row(3, "I need to cross-check hive inspection cards with my notes.", {
    platform: "github",
    threadId: a.threadId,
  });
  const samples = [
    a,
    b,
    c,
    row(4, "I wish I could export hive inspection cards."),
    row(5, "I need to verify beetle inspection cards."),
  ];
  const original = structuredClone(samples);
  const results = frontier(samples);
  assert.deepEqual(samples, original);
  assert.deepEqual(frontier(samples.toReversed()), results);
  assert.equal(results.length, 1);
  const task = results[0];
  assert.equal(task.role, "beekeeper");
  assert.equal(task.object, "hive inspection card");
  assert.equal(task.action, "核对");
  assert.equal(task.single, false);
  assert.deepEqual(task.ids, [1, 2, 3]);
  assert.match(task.key, /^[a-z0-9-]{1,55}$/);
  assert.equal(frontier([a, b])[0].key, task.key);
  assert.match(task.why, /3/);
  assert.equal(frontier([a])[0].single, true);
  assert.equal(frontier([a])[0].key, task.key);
});

test("不依赖行业清单：人工标记后出现新动词也能识别，手工操作之外不作词义猜测", () => {
  const found = frontier([
    row(1, "I manually stencil orchard crate numbers before the pickup."),
    row(2, "We have to manually stencil every orchard crate number each Monday."),
    row(3, "I have to manually stencil orchard tax forms."),
    row(4, "I have to manually scan orchard crate numbers."),
  ]);
  assert.equal(found.length, 1);
  assert.deepEqual(found[0].ids, [1, 2]);
  assert.equal(found[0].role, "");
  assert.equal(found[0].object, "orchard crate number");
  assert.equal(found[0].action, "stencil");
});

test("中文明确动作与对象可对齐；不兼容的自述角色不能被未知角色连接", () => {
  const a = row(10, "我是苗圃主管，每天需要手动核对苗木健康台账，每次都要花两小时。");
  const b = row(11, "我每周手工核查苗木健康台账，太耗时了。");
  const [t] = frontier([a, b]);
  assert.equal(t.role, "苗圃主管");
  assert.equal(t.object, "苗木健康台账");
  assert.equal(t.task, "核对苗木健康台账");
  assert.equal(t.single, false);
  assert.equal(frontier([a, b, row(12, "我是市政会计，每次都要手工核验苗木健康台账。")]).length, 0);
});

test("推广、转帖、已有修复、误问付费、同人、同帖与同文均不能充当独立第二例", () => {
  const a = row(1, "I need to compare customs declarations before shipment.");
  const text = "We manually check each customs declaration at the gate.";
  const b = row(2, text);
  const [t] = frontier([a, b]);
  assert.equal(t.object, "customs declaration");
  assert.ok(!t.single);
  for (const patch of [
    { authorKey: null },
    { authorKey: "unknown" },
    { authorKey: a.authorKey },
    { url: a.url },
    { threadId: a.threadId },
    { id: 1 },
    { url: "" },
    { withdrawn: true },
    { resolved: true },
    { supplyLocked: true },
    { kind: "counter" },
    { kind: "supply" },
    { kind: "noise" },
  ] satisfies Partial<Evidence>[])
    assert.deepEqual(frontier([a, { ...b, ...patch }]), [], JSON.stringify(patch));
  for (const s of [
    a.text,
    "Repost: " + text,
    "Cross-posted: " + text,
    "Would you pay for this? " + text,
    "Someone said " + text,
    "We launched our app. " + text,
    "I no longer need to check customs declarations.",
    "We fixed this. " + text,
    "I manually verify customs declarations during the outage.",
    "I manually maintain a printer. Customers compare customs declarations.",
    "Our app can verify customs declarations.",
    "I use an app. Would anyone pay to compare customs declarations?",
    "I need to compare customs declarations. DM me.",
  ])
    assert.deepEqual(frontier([a, row(2, s, { kind: "pain" })]), [], s);
  const resolved = row(4, "This was resolved. We now verify customs declarations.", { resolved: true });
  const supply = row(5, "Automatically verify customs declarations.", { supplyLocked: true });
  const actual = frontier([a, b, resolved, supply, row(8, "Compare customs declarations", { withdrawn: true })]);
  assert.deepEqual(actual[0].ids, [1, 2]);
  assert.deepEqual(actual[0].counterIds, [4, 5]);
});

test("不凭常用表达、品牌、操作系统故障、父标题或裸价格拼接买家", () => {
  for (const text of [
    "I manually do this every day",
    "I have to manually update Brand Cloud every day",
    "I need to check the system status.",
    "I manually install Famous Application.",
    "I have to check Famous Drive weekly.",
    "I need to enter data every day",
    "I have to verify a CSV file.",
    "I need to check every error message.",
    "I manually check the same problem",
    "I need to review help desk requests, but the server is down",
    "I manually review help desk requests since the servers went down.",
    "I have to read this",
    "我每天手动处理这些问题。",
  ]) {
    assert.deepEqual(frontier([row(1, text), row(2, "Every day " + text)]), [], text);
  }
  const related = row(4, "I manually check medical supply labels.", { kind: "related" });
  assert.deepEqual(
    frontier([related, row(5, "I also manually compare medical supply labels.", { kind: "related" })]),
    [],
  );
});

test("同一线程先出现两人时，仍能识别第二条独立讨论，并排除同人跨帖复读", () => {
  const a = row(1, "I manually check seed shipment manifests.");
  const b = row(2, "We have to verify seed shipment manifests every day.", { threadId: a.threadId });
  const c = row(3, "My staff manually compares seed shipment manifests at the gate.", { authorKey: a.authorKey });
  const tasks = frontier([a, b, c]);
  assert.equal(tasks.length, 1);
  assert.deepEqual(tasks[0].ids, [2, 3]);
  assert.equal(tasks[0].single, false);
});

test("匿名、联系方式和 URL 不作为任务。强线索保留少量补证入口，绝不冒充推荐", () => {
  const one = row(1, "I would pay $30 to reconcile ferry passenger manifests. https://example.com/demo?token=123456");
  const result = frontier([one]);
  assert.equal(result.length, 1);
  assert.ok(result[0].single);
  assert.match(result[0].why, /补|再找/);
  assert.deepEqual(result[0].ids, [1]);
  assert.doesNotMatch(JSON.stringify(result), /example|token|123456|guest-|https:|@/);
  assert.equal(frontier([row(3, "I manually verify ferry passenger manifests.")]).length, 0);
  const list = frontier(
    [
      "ferry passenger manifests",
      "customs declarations",
      "archaeological dig permits",
      "orchard shipment records",
      "barn temperature logs",
    ].map((o, i) => row(i, "I am willing to pay an assistant to reconcile " + o + ".")),
  );
  assert.equal(list.length, 3);
  assert.ok(list.every((t) => t.single && t.ids.length === 1));
});

test("付费意愿不跨子句，代词、泛泛规则和旁支不能单独包装成产品", () => {
  for (const text of [
    "I am willing to pay to create something worse.",
    "I'd pay to generate anything else.",
    "We are willing to pay to create whatever works.",
    "I'll pay a developer to debug the workflow and check privacy rules.",
    "I will pay for a one-time consultation, then I need to compare legal documents.",
    "I am willing to pay for help. I also manually review courier receipts.",
    "We hired an expert to do this and verify new tracking policies.",
    "I have to manually stencil every crate number.",
    "我愿意付费生成一些什么东西。",
  ])
    assert.deepEqual(frontier([row(2, text)]), [], text);
});

test("陌生自用表格要有亲历负担，明确委托可做补证，跨站复述不升级", () => {
  const sheet = row(10, "I spend two hours every week updating my album tracking spreadsheet.");
  const [hint] = frontier([sheet]);
  assert.equal(hint.object, "album tracking spreadsheet");
  assert.equal(hint.action, "维护");
  assert.equal(hint.single, true);
  const price = row(
    11,
    "I’m willing to pay for a replacement for my album tracking spreadsheet. I don’t want to create something worse.",
  );
  assert.equal(frontier([price])[0].key, hint.key);
  const paid = "We hired an intern to tag shipment notes";
  const first = row(21, paid + ".");
  const other = row(22, "One real-world example: " + paid + ". More details elsewhere.", { platform: "github" });
  const only = frontier([first, other]);
  assert.equal(only.length, 1);
  assert.equal(only[0].single, true);
  assert.deepEqual(only[0].ids, [21]);
  assert.equal(only[0].object, "shipment note");
  assert.equal(frontier([first, row(23, "I manually tag shipment notes every morning.")])[0].single, false);
  for (const text of [
    "I like my album tracking spreadsheet.",
    "I manually update my album tracking spreadsheet.",
    "I was hired to tag shipment notes.",
    "I am selling my album tracking spreadsheet.",
    "I need an album tracking spreadsheet.",
    "Would you pay for my album tracking spreadsheet?",
    "I would pay $10 to fix my tracking spreadsheet.",
    "I would pay $10 to fix my data tracking spreadsheet.",
  ])
    assert.deepEqual(frontier([row(1, text)]), [], text);
});

test("有具体损失风险的陌生任务可补证，单条不能推成可售产品", () => {
  const risk = row(
    21,
    "I want to sort a collection without losing the originals. I am looking for a method to identify duplicate portraits.",
    { platform: "network", kind: "pain" },
  );
  const [one] = frontier([risk]);
  assert(one.single);
  assert.equal(one.object, "duplicate portrait");
  assert.equal(frontier([{ ...risk, text: "I am looking for a method to identify duplicate portraits." }]).length, 0);
  const sheet = row(22, "I wanted to replace my pottery tracking spreadsheet and it took weeks of effort.", {
    platform: "hn",
    kind: "pain",
  });
  assert.equal(frontier([sheet])[0].single, true);
});

test("实务社区具体损失：文件作宾语仍需保留，只有单例时不得抬为机会", () => {
  const q = row(
    1,
    "I want to avoid deleting a client's work. I am looking for a safe way to identify duplicate files.",
    { kind: "pain", platform: "network" },
  );
  const [item] = frontier([q]);
  assert.equal(item.object, "duplicate file");
  assert.equal(item.single, true);
});

test("经常复用文档片段但会丢格式的自述可补证，已人工判定无关时不复活", () => {
  const r = row(
    31,
    "I often want to reuse just one table in a document. Selecting it loses the Markdown syntax. I need the Markdown table, not the rest.",
    { kind: "related", level: 0 },
  );
  assert.equal(frontier([r])[0]?.object, "markdown table");
  assert.equal(frontier([r])[0]?.single, true);
  assert.deepEqual(frontier([{ ...r, confirmed: true }]), []);
  for (const text of [
    r.text.replace("often ", ""),
    r.text.replace("loses", "preserves"),
    r.text.replace("I often", "Users often"),
    "We often copy data. It loses the formatting.",
  ])
    assert.deepEqual(frontier([{ ...r, text }]), []);
  const other = row(32, "We frequently copy a chart for a report. Copying the SVG chart breaks the original layout.");
  assert.equal(frontier([other])[0]?.object, "svg chart");
});

test("同一人定期在两类记录之间人工核对：换序归并，不把两个输入当成两个人", () => {
  const a = row(
    101,
    "Each month, I download the CSVs of bank transactions and manually go through each to match the relevant invoices, then I send the spreadsheet.",
  );
  const p = frontier([a])[0];
  assert.deepEqual(
    frontier([{ ...a, text: a.text + " I can't even sign up with my phone number." }])[0]?.inputs,
    p.inputs,
  );
  assert.deepEqual(frontier([{ ...a, text: a.text + " Sign up now to fix it!" }]), []);
  assert.deepEqual(p.inputs, ["bank transaction", "invoice"]);
  assert.equal(p.single, true);
  const b = row(102, "I manually match invoices against bank transactions every month.");
  const [combined] = frontier([b, a]);
  assert.equal(combined.key, p.key);
  assert.deepEqual(combined.ids, [101, 102]);
  const shipment = row(103, "We manually compare shipping manifests with warehouse logs each week.");
  assert.deepEqual(frontier([shipment])[0]?.inputs, ["shipping manifest", "warehouse log"]);
  for (const text of [
    "We used to manually compare contracts with shipping manifests every week.",
    "Every day I manually compare one file with another file.",
    "They manually match invoices to bank transactions every month. I use a bookkeeper.",
    "We manually compare the statements with the statements every day.",
    "I manually match invoices with bank transactions once.",
    "I never manually match receipts to bank statements every month.",
  ])
    assert.equal(
      frontier([row(104, text)]).some((g) => g.inputs),
      false,
      text,
    );
});
