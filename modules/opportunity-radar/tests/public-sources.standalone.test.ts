import { test } from "node:test";
import assert from "node:assert/strict";
import { collectPage, validateSource, type Source } from "../backend/collect.ts";

type Kind = "v2ex" | "linuxdo" | "bluesky" | "producthunt";

function read(kind: Kind, target: string, reply: unknown, query = "", cursor: Source["cursor"] = {}) {
  let calls = 0;
  const before = structuredClone(cursor);
  let address = "";
  return collectPage(
    { kind, target, query, cursor },
    {
      youtubeKey: "must-never-be-forwarded",
      fetcher: async (url, init) => {
        ++calls;
        address = String(url);
        const headers = new Headers(init?.headers);
        for (const k of ["authorization", "x-goog-api-key", "cookie"]) assert.equal(headers.has(k), false);
        assert.equal(init?.redirect, "manual");
        if (reply instanceof Response) return reply;
        if (typeof reply === "string") return new Response(reply, { headers: { "Content-Type": "application/xml" } });
        return Response.json(reply);
      },
    },
  ).then((page) => {
    assert.equal(page.requests, 1);
    assert.equal(page.more, false);
    assert.equal(calls, 1);
    assert.deepEqual(cursor, before);
    assert.ok(address.startsWith("https://"));
    return { ...page, address };
  });
}

test("固定入口不接受非平台标识、其他域名、凭据和跨订阅进度", async () => {
  for (const [kind, target] of [
    ["v2ex", "https://www.v2ex.com"],
    ["v2ex", "topic:0"],
    ["v2ex", "qna&token=x"],
    ["linuxdo", "../1"],
    ["linuxdo", "develop/4?key=1"],
    ["bluesky", "evil.com/api"],
    ["bluesky", "@bsky.app"],
    ["producthunt", "all"],
    ["telegram", "somechannel"],
  ])
    assert.ok(validateSource(kind, target, ""), target);
  const page = await read("v2ex", "qna", []);
  assert.equal(page.items.length, 0);
  await assert.rejects(read("v2ex", "share", [], "", page.cursor), { kind: "invalid" });
});

test("V2EX 按节点读取正文；同一话题的多条回复以原生 ID 区分，明确删除不能被筛掉", async () => {
  const base = { content: "我的字幕每次都要改", created: 1700000000, member: { id: 5, username: "not-for-output" } };
  const topics = await read(
    "v2ex",
    "qna",
    [
      { ...base, id: 77, title: "校对", url: "https://spoof.invalid/" },
      { ...base, id: 88, title: "另一个", content: "无关" },
    ],
    "字幕",
  );
  assert.equal(topics.address, "https://www.v2ex.com/api/topics/show.json?node_name=qna");
  assert.equal(topics.items.length, 1);
  const [post] = topics.items;
  assert.equal(post.url, "https://www.v2ex.com/t/77");
  assert.equal(post.type, "post");
  assert.equal(post.publishedAt, "2023-11-14T22:13:20.000Z");
  assert.ok(post.authorKey && !post.authorKey.includes("not-for-output"));
  const reply = { ...base, topic_id: 77, id: 50 };
  const replies = await read(
    "v2ex",
    "topic:77",
    [reply, { ...reply, id: 51 }, reply, { ...reply, content: "", id: 52, deleted: 1 }],
    "字幕",
  );
  assert.equal(replies.address, "https://www.v2ex.com/api/replies/show.json?topic_id=77");
  assert.deepEqual(
    replies.items.map((r) => r.externalId),
    ["reply:50", "reply:51", "reply:52"],
  );
  assert.ok(
    replies.items.every((r) => r.type === "comment" && r.threadId === post.threadId && r.authorKey === post.authorKey),
  );
  assert.equal(replies.items[0].url, "https://www.v2ex.com/t/77#r_50");
  assert.equal(replies.items[2].withdrawn, true);
  await assert.rejects(read("v2ex", "topic:78", [reply]), { kind: "invalid" });
  await assert.rejects(read("v2ex", "qna", { message: "unauthorized" }), { kind: "invalid" });
});

test("LINUX DO 仅收公开 RSS：清洗摘要、限制链接来源，拦截页或格式损坏不能算空", async () => {
  const body = `<rss xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>源</title><item>
    <title>剪辑</title><link>https://linux.do/t/topic/8171?utm_source=blog</link>
    <pubDate>Fri, 25 Dec 2026 16:29:06 +0000</pubDate><dc:creator><![CDATA[tester]]></dc:creator>
    <description><![CDATA[<div>批量 <b>对时</b></div>]]></description></item></channel></rss>`;
  const result = await read("linuxdo", "develop/4", body, "对时");
  assert.equal(result.address, "https://linux.do/c/develop/4.rss");
  assert.equal(result.items[0].externalId, "8171");
  assert.equal(result.items[0].text, "批量 对时");
  assert.ok(result.items[0].authorKey && !result.items[0].authorKey.includes("tester"));
  assert.equal(result.items[0].publishedAt, "2026-12-25T16:29:06.000Z");
  assert.equal((await read("linuxdo", "latest", body)).address, "https://linux.do/latest.rss");
  await assert.rejects(read("linuxdo", "latest", new Response(null, { status: 403 })), { kind: "permission" });
  for (const bad of [
    "<html>login</html>",
    body.replace("linux.do/t", "evil.com/t"),
    body.replace("</title>", ""),
    "<!DOCTYPE rss>" + body,
  ])
    await assert.rejects(read("linuxdo", "latest", bad), { kind: "invalid" });
});

test("Bluesky 使用稳定的 AT URI 与公开原帖链接，不跟随推广外链或收录转发", async () => {
  const did = "did:plc:abcdef123456789012345678";
  const uri = `at://${did}/app.bsky.feed.post/3qc4`;
  const post = {
    uri,
    author: { did },
    record: { text: "A".repeat(520) + " need SYNC", createdAt: "2026-12-11T04:00:00Z" },
    embed: { external: { uri: "https://example.org/" } },
  };
  const page = await read(
    "bluesky",
    "bsky.app",
    { feed: [{ post }, { post: { ...post, uri: uri + "2" }, reason: { $type: "app.bsky.feed.defs#reasonRepost" } }] },
    "sync",
  );
  assert.equal(new URL(page.address).searchParams.get("actor"), "bsky.app");
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].externalId, uri);
  assert.equal(page.items[0].url, `https://bsky.app/profile/${did}/post/3qc4`);
  assert.ok(page.items[0].text.length <= 500);
  await assert.rejects(
    read("bluesky", "bsky.app", { feed: [{ post: { ...post, uri: "at://another/app.bsky.feed.post/x" } }] }),
    {
      kind: "invalid",
    },
  );
});

test("Product Hunt 两次发布共用产品页时保留两条，不把发布方当成独立用户", async () => {
  const entry = (id: number) => `<entry><id>tag:www.producthunt.com,2005:Post/${id}</id>
    <link rel="alternate" href="https://www.producthunt.com/products/demo?ref=rss"/>
    <title>Notes &amp; Tags</title><published>2026-12-25T05:00:00-08:00</published>
    <content type="html">&lt;p&gt;Edit faster&lt;/p&gt;</content></entry>`;
  const body = `<feed xmlns="http://www.w3.org/2005/Atom"><title>Product Hunt</title>${entry(120)}${entry(121)}</feed>`;
  const result = await read("producthunt", "latest", body);
  assert.equal(result.address, "https://www.producthunt.com/feed");
  assert.deepEqual(
    result.items.map((e) => e.externalId),
    ["120", "121"],
  );
  assert.ok(
    result.items.every((e) => e.authorKey === null && e.text === "Edit faster" && e.title === "Product Hunt · Notes & Tags"),
  );
  assert.equal(result.items[0].url, "https://www.producthunt.com/products/demo");
  assert.equal(result.items[0].publishedAt, "2026-12-25T13:00:00.000Z");
  const next = await read("producthunt", "latest", body.replace(entry(120), ""), "", result.cursor);
  assert.equal(next.items.length, 1);
  assert.equal(next.items[0].externalId, "121");
});

test("添加页识别公开链接，区分视频和频道，不能误认相似域名或泄漏查询参数", async () => {
  const { sourceFromLink, existingSource } = await import("../source-input.ts");
  assert.deepEqual(sourceFromLink("https://github.com/Team/Repo/issues/19?tab=comments#abc"), {
    kind: "github",
    target: "Team/Repo#19",
  });
  assert.deepEqual(sourceFromLink("https://apps.apple.com/us/app/pages/id361309726?ref=example"), {
    kind: "appstore",
    target: "us:361309726",
  });
  assert.deepEqual(sourceFromLink("https://youtu.be/H123456789x?t=1"), { kind: "youtube", target: "H123456789x" });
  const channel = "UC" + "a".repeat(22);
  assert.deepEqual(sourceFromLink("https://www.youtube.com/channel/" + channel), { kind: "ytfeed", target: channel });
  assert.deepEqual(sourceFromLink("https://wordpress.org/plugins/demo/"), { kind: "wordpress", target: "demo" });
  assert.deepEqual(sourceFromLink("https://addons.mozilla.org/en-US/firefox/addon/demo/"), {
    kind: "firefox",
    target: "demo",
  });
  assert.deepEqual(sourceFromLink("https://www.v2ex.com/t/99"), { kind: "v2ex", target: "topic:99" });
  assert.deepEqual(sourceFromLink("https://bsky.app/profile/bsky.app"), { kind: "bluesky", target: "bsky.app" });
  for (const u of [
    "https://github.com.evil.test/a/b",
    "http://github.com/a/b",
    "https://user@github.com/a/b",
    "https://github.com:9999/a/b",
    "https://github.com/a/b/pull/3",
  ])
    assert.equal(sourceFromLink(u), null);
  const feeds = [{ kind: "github", target: "team/repo", query: "export", archived: true }] as import("../types.ts").Source[];
  assert.equal(existingSource(feeds, "github", "Team/Repo", "export"), feeds[0]);
  assert.equal(existingSource(feeds, "github", "Team/Repo", "other"), undefined);
  assert.equal(existingSource(feeds, "hn", "team/repo", "export"), undefined);
});
