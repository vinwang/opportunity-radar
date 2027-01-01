import test from "node:test";
import assert from "node:assert/strict";
import { collectReddit, validateReddit } from "../backend/reddit.ts";
import type { Options, Source } from "../backend/collect.ts";

const credentials = { accessToken: "test-reddit-token", userAgent: "desktop:org.test.reader:v1.0 (by /u/test-user)" };
const listing = (...children: unknown[]) => ({ kind: "Listing", data: { children } });
const post = {
  kind: "t3",
  data: {
    id: "abc",
    name: "t3_abc",
    subreddit: "SaaS",
    title: "订单处理",
    selftext: "How do I merge orders?",
    created_utc: 1700000000,
    author: "Example_Author",
    permalink: "/r/SaaS/comments/abc/task/",
  },
};
function reply(id: string, extra: Record<string, unknown> = {}) {
  return {
    kind: "t1",
    data: {
      id,
      link_id: "t3_abc",
      author: "Example_Author",
      body: "Opening these files takes hours.",
      created_utc: 1700000000,
      permalink: "/r/SaaS/comments/abc/task/" + id + "/",
      ...extra,
    },
  };
}
const feed = (entries: string) => `<feed xmlns="http://www.w3.org/2005/Atom"><title>test</title>${entries}</feed>`;
function atom(id: string, text: string, path: string) {
  return `<entry><author><name>/u/Example_Author</name></author><id>${id}</id>
    <published>2023-11-14T22:13:20Z</published><updated>2023-11-14T22:13:20Z</updated>
    <title>${id.startsWith("t1_") ? "Example_Author on Orders" : "订单处理"}</title>
    <content type="html">&lt;!-- SC_OFF --&gt;&lt;div class="md"&gt;&lt;p&gt;${text}&lt;/p&gt;&lt;/div&gt;&lt;!-- SC_ON --&gt;
      submitted by &lt;a href="https://example.org"&gt;/u/Example_Author&lt;/a&gt; [comments]</content>
    <link href="https://www.reddit.com/r/SaaS/comments/${path}?context=2"/></entry>`;
}

async function run(
  kind: "reddit" | "redditfeed",
  target: string,
  payload: unknown,
  query = "",
  cursor: Source["cursor"] = {},
) {
  const urls: URL[] = [];
  const before = structuredClone(cursor);
  const opts: Options = {
    reddit: credentials,
    youtubeKey: "irrelevant",
    fetcher: async (raw, init) => {
      urls.push(new URL(String(raw)));
      const h = new Headers(init?.headers);
      assert.equal(h.get("authorization"), kind === "reddit" ? "Bearer " + credentials.accessToken : null);
      assert.equal(h.get("cookie"), null);
      assert.equal(h.get("x-goog-api-key"), null);
      assert.equal(init?.redirect, "manual");
      if (payload instanceof Response) return payload;
      return typeof payload === "string" ? new Response(payload) : Response.json(payload);
    },
  };
  const page = await collectReddit({ kind, target, query, cursor }, opts);
  assert.equal(urls.length, 1);
  assert.equal(page.requests, 1);
  assert.equal(page.more, false);
  assert.deepEqual(cursor, before);
  const url = urls[0];
  assert.equal(url.protocol, "https:");
  assert.equal(url.hostname, kind === "reddit" ? "oauth.reddit.com" : "www.reddit.com");
  assert.equal(url.searchParams.has("query"), false);
  assert.doesNotMatch(JSON.stringify([page, url]), /Example_Author|test-reddit-token|irrelevant|test-user|context=2/i);
  return { url, ...page };
}

test("只接受一个社区和支持的列表；拒绝跨域、重定向、认证参数与跨信源游标", async () => {
  for (const t of [
    "all",
    "r/all/new",
    "r/one+two/hot",
    "https://reddit.com/r/foo/new",
    "/r/saas/new",
    "r/saas/new?t=2",
    "r/saas/comments/../",
    "r/saas/comments/t3_abc",
    "r/saas/hot/.rss",
    "r/saas/new\n",
    "r/test/../../x",
    "r/test/",
  ]) {
    assert.ok(validateReddit(t, ""), t);
  }
  for (const q of ["abc\0", "token\nx", "a".repeat(101), "https://local/"]) assert.ok(validateReddit("r/saas/new", q));
  for (const kind of ["reddit", "redditfeed"] as const) {
    const failed = new Response(null, { status: 302, headers: { location: "https://elsewhere.invalid" } });
    await assert.rejects(run(kind, "r/saas/new", failed), { kind: "invalid" });
    await assert.rejects(run(kind, "r/saas/new", new Response("", { status: 403 })), { kind: "permission" });
    await assert.rejects(run(kind, "r/saas/new", new Response("", { status: 429 })), { kind: "rate" });
    await assert.rejects(run(kind, "r/saas/new", null, "", { key: "different" }), { kind: "invalid" });
  }
});

test("官方 Atom new/hot、最新评论和单贴；同一个 OAuth 对象规范化到相同 ID、地址与匿名作者", async () => {
  const main = atom("t3_abc", post.data.selftext, "abc/task/");
  const nested = atom("t1_x", "Opening these files takes hours.", "abc/task/x/");
  for (const mode of ["new", "hot"]) {
    const { url, items } = await run("redditfeed", "r/saas/" + mode, feed(main + main));
    assert.equal(url.pathname, "/r/saas/" + mode + "/.rss");
    assert.equal(items.length, 1);
    assert.equal(items[0].externalId, "t3_abc");
    assert.equal(items[0].text, post.data.selftext);
  }
  const a = await run("redditfeed", "r/SaaS/comments", feed(nested), "files");
  const b = await run("reddit", "r/saas/comments", listing(reply("x")), "files");
  for (const rows of [a.items, b.items]) {
    assert.equal(rows.length, 1);
    assert.equal(rows[0].externalId, "t1_x");
    assert.equal(rows[0].threadId, "t3_abc");
    assert.equal(rows[0].url, "https://www.reddit.com/r/saas/comments/abc/_/x/");
    assert.equal(rows[0].publishedAt, "2023-11-14T22:13:20.000Z");
    assert.ok(rows[0].authorKey);
  }
  assert.equal(a.items[0].authorKey, b.items[0].authorKey);
  assert.equal(a.items[0].text, b.items[0].text);
  const one = await run("redditfeed", "r/saas/comments/abc", feed(main + nested));
  assert.equal(one.url.pathname, "/r/saas/comments/abc/.rss");
  assert.equal(one.items.length, 2);
  const empty = await run("redditfeed", "r/saas/comments/abc", feed(""), "", one.cursor);
  assert.deepEqual(empty.items, []);
  assert.match(empty.note ?? "", /窗口/);
  const gone = await run(
    "redditfeed",
    "r/saas/comments/abc",
    feed(atom("t1_x", "[deleted]", "abc/task/x/") + nested),
    "unmatched",
  );
  assert.equal(gone.items.length, 1);
  assert.equal(gone.items[0].withdrawn, true);
  assert.equal(gone.items[0].authorKey, null);
  assert.equal(gone.items[0].text, "");
});

test("OAuth 只保留帖子和可见嵌套回复：移除穿透筛选，more 不补抓，不按缺失推断删除", async () => {
  const deleted = reply("d", {
    body: "[removed]",
    replies: listing(reply("w", { body: "What is the price?", parent_id: "t1_d", author: "[deleted]" })),
  });
  const more = { kind: "more", data: { children: ["y"] } };
  const p = await run("reddit", "r/saas/comments/abc", [listing(post), listing(deleted, more, reply("r"))], "price");
  assert.equal(p.url.pathname, "/r/saas/comments/abc");
  assert.equal(p.url.searchParams.get("sort"), "new");
  assert.deepEqual(
    p.items.map((e) => e.externalId),
    ["t1_d", "t1_w"],
  );
  assert.ok(p.items.every((e) => e.authorKey === null));
  assert.ok(p.items[0].withdrawn);
  assert.match(p.note ?? "", /more/);
  const single = await run("reddit", "r/saas/new", listing(post));
  assert.equal(single.items[0].threadId, "t3_abc");
  assert.equal(single.url.searchParams.get("limit"), "100");
  assert.deepEqual((await run("reddit", "r/saas/new", listing(), "", single.cursor)).items, []);
});

test("不采信跨社区、冲突原帖、伪造评论地址或无效订阅", async () => {
  for (const payload of [
    listing({ ...post, data: { ...post.data, subreddit: "other" } }),
    listing({ ...post, data: { ...post.data, name: "t3_other" } }),
    listing({ ...post, data: { ...post.data, permalink: "https://evil.invalid/r/saas/comments/abc" } }),
    listing(reply("abc")),
    { message: "login required" },
    listing({ kind: "t5", data: { id: "abc" } }),
  ])
    await assert.rejects(run("reddit", "r/saas/new", payload));
  await assert.rejects(run("reddit", "r/saas/comments", listing(reply("r", { link_id: "t3_other" }))));
  await assert.rejects(run("reddit", "r/saas/comments/xyz", [listing(post), listing()]));
  await assert.rejects(
    run(
      "reddit",
      "r/saas/comments",
      listing(reply("x", { link_id: "t3_other", permalink: "/r/saas/comments/other/task/x/", parent_id: "t3_abc" })),
    ),
  );
  for (const xml of [
    "<html><title>login</title></html>",
    "<!DOCTYPE foo><feed><title>T</title></feed>",
    feed(atom("t1_wrong", "test", "abc/task/x/")),
    feed(atom("t1_x", "test", "xyz/task/x/")),
    feed("<entry><id>oops</id></entry>"),
  ])
    await assert.rejects(run("redditfeed", "r/saas/comments/abc", xml));
});

test("缺审批凭据不请求；冲突父级、跨帐号签名尾注和截断筛选不会污染证据", async () => {
  const source: Source = { kind: "reddit", target: "r/saas/comments", query: "", cursor: {} };
  let requests = 0;
  await assert.rejects(
    collectReddit(source, {
      fetcher: async () => {
        requests++;
        return Response.json(listing());
      },
    }),
    { kind: "permission" },
  );
  assert.equal(requests, 0);
  const conflict = reply("r1", { replies: listing(reply("r2", { parent_id: "t1_someone_else" })) });
  await assert.rejects(run("reddit", "r/saas/comments", listing(conflict)), { kind: "invalid" });
  const body = "See https://www.reddit.com/user/Example_Author and /u/Example_Author " + "word ".repeat(130) + "字幕";
  const { items } = await run("reddit", "r/saas/comments", listing(reply("r1", { body })), "字幕");
  assert.equal(items.length, 1);
  assert.ok(items[0].text.length <= 500);
  assert.doesNotMatch(items[0].text, /Example_Author/);
});
