import { test } from "node:test";
import assert from "node:assert/strict";
import { parseImport } from "../import-format.ts";
import { importSchema, reviewSchema } from "../backend/schema.ts";

const native = {
  type: "comment",
  platform: "web",
  externalId: "7",
  threadId: "5",
  url: "https://example.org/d/5#comment7",
  title: "标题",
  text: "原文",
};
const encode = (v: unknown) => JSON.stringify(v);
function read(input: unknown, platform = "web") {
  const result = parseImport(typeof input === "string" ? input : encode(input), platform);
  assert.ok(importSchema.safeParse({ items: result.items }).success);
  return result;
}

test("原生 JSON 数组和包装对象可复用；只传必要字段，不透传秘密与账号字段", () => {
  const row = {
    ...native,
    token: "excluded",
    cookies: ["excluded"],
    author: "excluded",
    extra: { name: "excluded" },
    kind: "related",
    level: 0,
    cost: false,
    group: "字幕",
    reason: "尚未核定",
  };
  for (const wrapper of [[row], { items: [row], nextPageToken: "excluded" }]) {
    const p = read(wrapper);
    assert.equal(p.format, "雷达 JSON");
    assert.equal(p.items[0].url, native.url);
    assert.equal(p.items[0].group, "字幕");
    assert.ok(!encode(p).includes("excluded"));
  }
  for (const secret of ["password", "account", "direct_messages", "loginHistory"]) {
    assert.throws(() => read({ items: [row], profile: { [secret]: "do-not-echo" } }), /账号/);
  }
  assert.throws(() => read([{ ...native, authorKey: { token: "secret" } }]), /第 1 条/);
  assert.throws(() => read([{ ...native, level: 4 }]), /成交/);
  assert.throws(() => read([{ ...native, confirmed: true }]), /确认/);
  assert.throws(() => read([{ ...native, text: "" }]), /第 1 条/);
  for (const url of [
    "http://localhost:3030",
    "https://127.0.0.1/",
    "https://x:pw@example.org/path",
    "https://example.org/?access_token=secret",
    "https://example.org/#session=private",
  ]) {
    assert.throws(() => read([{ ...native, url }]), /公开 HTTPS/);
  }
});

test("CSV 支持中文表头、引号、逗号、折行、BOM、空行及默认平台", () => {
  const csv =
    "\uFEFF平台,类型,原生ID,原帖ID,标题,正文,链接,发布时间,token\r\n" +
    'web,评论,7,5,"标题, 一","先检查""名字""\r\n再确认交付",https://example.org/d/5#comment7,2026-12-02T08:00:00+08:00,excluded\r\n' +
    "\r\n,主帖,8,8,标题二,正文二,https://example.org/d/8,,excluded";
  const p = read(csv, "v2ex");
  assert.equal(p.format, "CSV");
  assert.equal(p.items.length, 2);
  assert.deepEqual(p.items[0], {
    ...native,
    title: "标题, 一",
    text: '先检查"名字"\n再确认交付',
    publishedAt: "2026-12-02T00:00:00.000Z",
  });
  assert.equal(p.items[1].platform, "v2ex");
  assert.ok(!encode(p).includes("excluded"));
  const fields = read("text,url\nhello,https://example.org/hello");
  assert.equal(fields.items[0].externalId, "https://example.org/hello");
  assert.equal(fields.items[0].title, "hello");
  const row = read("text,url,external_id,thread_id,type\nhello,https://example.org/hello,7,5,reply");
  assert.equal(row.items[0].threadId, "5");
});

test("导入按物理行或 JSON 路径报错；不漏过损坏字段、超长文本、100 条及 1 MB 限制", () => {
  for (const [s, match] of [
    ["title,group\na,b", /第 1 行/],
    ["正文,text,url\na,b,c", /重复表头/],
    ['url,text\nhttps://example.org/,"unclosed', /第 2 行/],
    ['url,text\nhttps://example.org/,"q"x', /第 2 行/],
    ['url,text\nhttps://example.org/,"a\nb"\nwrong', /第 4 行/],
    ["url,text,password\nhttps://example.org/,正文,secret", /账号/],
    ["url,text,type\nhttps://example.org/,正文,comment", /原帖/],
    ["[{} ,]", /语法错误/],
    ["中".repeat(350000), /1 MB/],
  ] as const)
    assert.throws(() => parseImport(s, "web"), match);
  assert.equal(
    read(Array.from({ length: 100 }, (_, i) => ({ ...native, externalId: String(i + 1) }))).items.length,
    100,
  );
  assert.throws(() => read(Array.from({ length: 101 }, () => native)), /第 101 条.*100/);
  assert.throws(() => read([native, { ...native, text: "x".repeat(2401) }]), /第 2 条.*2400/);
  assert.throws(() => read([{ ...native, publishedAt: "2026-12-01T00:00" }]), /时间/);
});

const listing = (...children: unknown[]) => ({ kind: "Listing", data: { children, after: "omitted" } });
const response = (id: string, body: string, extra = {}) => ({
  kind: "t1",
  data: { id, body, author: "excluded", ...extra },
});
test("Reddit t1 与 t3 分开；按 link_id / 上级原帖归并，删除父项时保留仍可访问子回复", () => {
  const post = {
    kind: "t3",
    data: {
      id: "abc",
      title: "原帖",
      selftext: "记录",
      created_utc: 1700000000,
      permalink: "/r/test/comments/abc/task/",
    },
  };
  const child = response("r1", "第一条", {
    link_id: "t3_abc",
    parent_id: "t3_abc",
    permalink: "/r/test/comments/abc/task/r1/?utm_source=x",
  });
  const nested = response("r2", "[deleted]", {
    link_id: "t3_abc",
    replies: listing(response("r3", "回复", { parent_id: "t1_r2" })),
  });
  const p = read([listing(post), listing(child, nested, { kind: "more", data: {} })]);
  assert.equal(p.format, "Reddit Listing");
  assert.equal(p.skipped, 2);
  assert.deepEqual(
    p.items.map((e) => e.externalId),
    ["t3_abc", "t1_r1", "t1_r3"],
  );
  assert.ok(p.items.every((e) => e.threadId === "t3_abc" && e.platform === "reddit"));
  assert.equal(p.items[0].publishedAt, "2023-11-14T22:13:20.000Z");
  assert.equal(p.items[1].url, "https://www.reddit.com/r/test/comments/abc/task/r1/");
  assert.ok(!encode(p).includes("excluded"));
  assert.throws(() => read(listing(response("r4", "孤立回复", { parent_id: "t1_r1" }))), /link_id/);
  assert.throws(() => read(listing(response("r4", "归属冲突", { link_id: "t3_abc", parent_id: "t3_zz" }))), /link_id/);
});

test("X 只处理明确的 ID 和原文；不能借用推文 ID 伪造回复所在讨论", () => {
  const item = {
    id: "2049832330211812333",
    text: "第一条",
    author_id: "excluded",
    conversation_id: "2049832330211812333",
  };
  const p = read({
    data: [item, { ...item, id: "2049832330211812444", text: "回复" }],
    meta: { next_token: "excluded" },
  });
  assert.equal(p.format, "X 帖子");
  assert.equal(p.items[0].url, "https://x.com/i/status/" + item.id);
  assert.equal(p.items[1].threadId, item.id);
  assert.equal(p.items[1].type, "comment");
  assert.ok(!encode(p).includes("excluded"));
  const archive = read([
    { tweet: { id_str: item.id, full_text: "正文", created_at: "Wed Oct 10 20:19:24 +0000 2018" } },
  ]);
  assert.equal(archive.items[0].publishedAt, "2018-10-10T20:19:24.000Z");
  for (const bad of [
    { text: "没编号" },
    { id: "1234" },
    { id: Number(item.id), text: "精度丢失" },
    { id: "7", text: "回复", referenced_tweets: [{ type: "replied_to", id: "6" }] },
  ])
    assert.throws(() => read([bad], "x"), /第 1 条/);
  assert.throws(() => read("window.YTD.tweets.part0 = []", "x"));
});

test("YouTube commentThreads 使用顶层评论 ID 而非线程包装 ID，保留回复，明确报告未展开部分", () => {
  const videoId = "A1234567890";
  const topLevelComment = { id: "r1", snippet: { videoId, textOriginal: "原始文本", authorDisplayName: "excluded" } };
  const snippet = { videoId, topLevelComment, totalReplyCount: 3 };
  const reply = { id: "r1-r2", snippet: { parentId: "r1", textDisplay: "回复", authorChannelUrl: "excluded" } };
  const p = read({ items: [{ id: "wrapper", snippet, replies: { comments: [reply] } }], nextPageToken: "excluded" });
  assert.equal(p.skipped, 2);
  assert.deepEqual(
    p.items.map((e) => e.externalId),
    ["r1", "r1-r2"],
  );
  assert.ok(p.items.every((e) => e.threadId === "r1" && e.platform === "youtube"));
  assert.equal(p.items[1].url, "https://www.youtube.com/watch?v=A1234567890&lc=r1-r2");
  assert.ok(!encode(p).includes("excluded"));
  assert.throws(
    () =>
      read({
        items: [{ snippet, replies: { comments: [{ ...reply, snippet: { ...reply.snippet, parentId: "r8" } }] } }],
      }),
    /回复 1/,
  );
});

test("匿名占位符进库前清空，复核不允许把未知身份当独立代号", () => {
  const review = {
    revision: 1,
    kind: "pain",
    level: 1,
    cost: false,
    reason: "待核对",
    group: null,
    confirmed: true,
    proofFor: null,
    resolved: false,
  };
  for (const person of ["Anonymous", "unknown", "匿名用户", "已注销", "[deleted]", "N/A", "Guest"]) {
    const data = importSchema.parse({ items: [{ ...native, authorKey: person }] });
    assert.equal(data.items[0].authorKey, null);
    assert.equal(reviewSchema.safeParse({ ...review, person }).success, false);
  }
  for (const person of ["", "user-7", "匿名-小组4"]) assert.ok(reviewSchema.safeParse({ ...review, person }).success);
});
