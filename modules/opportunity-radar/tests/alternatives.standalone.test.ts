import assert from "node:assert/strict";
import test from "node:test";
import { alternativesFor } from "../backend/alternatives.ts";
import { validLink } from "../backend/schema.ts";
import type { Evidence } from "../types.ts";

const now = new Date("2026-12-28T18:30:00Z");
function item(id: number, overrides: Partial<Evidence> = {}): Evidence {
  return {
    id,
    sourceId: 1,
    platform: "rss",
    externalId: String(id),
    threadId: String(id),
    type: "post",
    url: "https://example.org/offer/" + id,
    title: "Trade tools",
    text: "Barcode reconciliation for teams",
    authorKey: "private-key",
    publishedAt: null,
    updatedAt: null,
    discoveredAt: "2026-12-26T03:00:00Z",
    seenAt: "2026-12-27T16:30:00Z",
    withdrawn: false,
    resolved: false,
    historical: true,
    revision: 1,
    kind: "supply",
    level: 0,
    cost: false,
    reason: "内部判断",
    confirmed: false,
    proofFor: null,
    sourceName: "供给",
    manual: false,
    group: null,
    ...overrides,
  };
}

test("任务对照给出官方来源、核对日和待查问题；没有事实的价格留空", () => {
  for (const title of [
    "自动化工作流漏发与重发检查",
    "CSV 导入前核对列类型",
    "笔记丢失与恢复",
    "导出前核对收费项",
    "插件更新前检查 PHP 兼容性",
    "字幕字体渲染不一致",
    "批量时码处理",
    "术语一致性",
    "订单对账",
    "发票对账",
    "商品图片尺寸适配",
    "Token 费用",
  ]) {
    const rows = alternativesFor(title, [], [], now);
    assert.ok(rows.length >= 2, title);
    assert.equal(new Set(rows.map((r) => r.url)).size, rows.length);
    for (const r of rows) {
      assert.ok(validLink(r.url));
      assert.equal(r.checkedAt, "2026-12-28");
      assert.equal(r.evidenceId, undefined);
      assert.match(r.question, /？$/);
      assert.ok(r.capability && r.name);
    }
  }
  const flow = alternativesFor("workflow delivery", [], [], now);
  assert.match(flow.find((a) => a.name.includes("Resend"))!.capability, /接收/);
  assert.equal(flow.find((a) => a.name.includes("n8n"))!.price, null);
  assert.match(
    alternativesFor("CSV import column types", [], [], now).find((a) => a.name === "CSVbox")!.price!,
    /年付.*美元\/月/,
  );
  assert.deepEqual(alternativesFor("笔记丢失与恢复", [], [], new Date("2026-11-10")), []);
  assert.deepEqual(alternativesFor("Export prices for a billing system", [], [], now), []);
  assert.deepEqual(alternativesFor("自动化", [], [], now), []);
});

test("未知任务按完整短语匹配可见供给和反证，跨行业、旧副本、撤回与孤立单词不贡献对照", () => {
  const rows = [
    item(1, { platform: "producthunt", text: "Barcode reconciliation costs $49 per month", authorKey: "private-key" }),
    item(2, { kind: "counter", text: "Built-in alternative", group: "Barcode reconciliation", confirmed: true }),
    item(3, { kind: "related", resolved: true }),
    item(4, { group: "另一个场景" }),
    item(5, { kind: "pain", level: 3 }),
    item(6, { text: "Standalone barcode scanner" }),
    item(7, { withdrawn: true }),
    item(8, { kind: "noise", resolved: true }),
    item(9, { url: "https://example.org/offer/1?utm_source=test" }),
    item(10, { seenAt: "2027-01-01T00:00:00Z" }),
    item(11, { type: "comment", title: "Barcode reconciliation", text: "Unrelated answer." }),
    item(12, { publishedAt: "2027-01-01T00:00:00Z" }),
  ];
  const result = alternativesFor("barcode reconciliation", [], rows, now);
  assert.deepEqual(
    result.map((a) => a.evidenceId),
    [2, 1, 3],
  );
  assert.ok(result.every((a) => a.price === null && a.checkedAt === "2026-12-28"));
  assert.doesNotMatch(JSON.stringify(result), /private-key|内部判断/);
  assert.deepEqual(alternativesFor("barcode", [], rows, now), []);
  assert.deepEqual(
    alternativesFor("核对车牌", [], [item(7, { text: "批量核对车牌，支持导入。" })], now).map((a) => a.evidenceId),
    [7],
  );
});

test("跨语种场景必须在不同有效讨论中复现，动态来源不得覆盖厂商快照", () => {
  const text = "Can I import CSV columns without losing leading zeros?";
  const one = item(1, { kind: "pain", text });
  const two = item(2, { kind: "related", text });
  const found = alternativesFor(
    "SupplierTool",
    [one, two],
    [item(3, { text: "Preserve CSV column types in your importer" })],
    now,
  );
  assert.ok(found.some((a) => a.name === "CSVbox"));
  assert.ok(found.some((a) => a.evidenceId === 3));
  for (const altered of [
    { threadId: one.threadId },
    { withdrawn: true },
    { kind: "supply" as const },
    { group: "unrelated" },
  ]) {
    assert.deepEqual(alternativesFor("SupplierTool", [one, { ...two, ...altered }], [], now), []);
  }
  assert.equal(
    alternativesFor("CSV columns", [], [item(1, { url: "https://csvbox.io/pricing/", text })], now).filter(
      (a) => a.url === "https://csvbox.io/pricing/",
    ).length,
    1,
  );
});

test("不把受限链接、可执行内容或联系方式带入竞品展示", () => {
  const list = [
    "http://example.org/x",
    "https://localhost/x",
    "https://169.254.169.254/test",
    "https://foo.internal/a",
    "https://example.org/?api_key=x",
    "https://user@example.org/x",
    "javascript:alert(1)",
  ].map((url, i) => item(i + 1, { url }));
  const result = alternativesFor(
    "barcode reconciliation",
    [],
    [
      ...list,
      item(55, {
        title: "<b>Tool</b>",
        text: "Barcode reconciliation. <script>payload()</script> Email test@example.org or open https://example.org/?token=x.",
      }),
    ],
    now,
  );
  assert.equal(result.length, 1);
  assert.equal(result[0].evidenceId, 55);
  assert.doesNotMatch(JSON.stringify(result), /<script>|payload\(\)|test@example|token=x|<b>/);
});

test("陌生任务用原文中的完整英文对象找本机替代，不凭一个词推断关联", () => {
  const results = alternativesFor(
    "核对 harbor cargo manifest",
    [],
    [item(1, { text: "We monitor harbor cargo manifests." }), item(2, { text: "We monitor cargo manifests." })],
    now,
    "harbor cargo manifest",
  );
  assert.deepEqual(
    results.map((r) => r.evidenceId),
    [1],
  );
  assert.ok(alternativesFor("识别 duplicate file", [], [], now).some((r) => r.name === "dupeGuru"));
  assert.ok(
    alternativesFor("维护 album tracking spreadsheet", [], [], now).some(
      (r) => r.name.includes("Libib") && r.question.includes("确认"),
    ),
  );
  assert.equal(
    alternativesFor("维护 time tracking spreadsheet", [], [], now).some((r) => r.name.includes("Libib")),
    false,
  );
});

test("笔记备份仍能当作替代，但 Obsidian 缺少报表不能当作恢复功能的反证", () => {
  const rows = alternativesFor(
    "笔记丢失与恢复",
    [],
    [
      item(31, { text: "The Obsidian version history is enough for me." }),
      item(32, { text: "I am missing a report feature in Obsidian notes." }),
    ],
    now,
  );
  assert.deepEqual(
    rows.flatMap((r) => (r.evidenceId ? [r.evidenceId] : [])),
    [31],
  );
});

test("发布帖对照按任务方向匹配，不把导出插件算作导入器、配送范围算作送达异常", () => {
  const csv = [
    item(51, { title: "[New Plugin] CSV export", text: "Export records to Excel and CSV. Choose columns." }),
    item(52, { title: "[New Plugin] CSV importer", text: "Upload, match columns and import files." }),
  ];
  assert.deepEqual(
    alternativesFor("CSV 导入前核对列类型", [], csv, now).flatMap((o) => (o.evidenceId ? [o.evidenceId] : [])),
    [52],
  );
  const workflow = [
    item(61, { text: "Map your delivery areas in backend workflows." }),
    item(62, { text: "Monitor webhook delivery status." }),
    item(63, { text: "Nobody can click twice while a workflow runs." }),
  ];
  assert.deepEqual(
    alternativesFor("自动化工作流漏发与重发检查", [], workflow, now).flatMap((o) =>
      o.evidenceId ? [o.evidenceId] : [],
    ),
    [62],
  );
});
