import assert from "node:assert/strict";
import test from "node:test";
import { collectPage, validateSource, type Source } from "../backend/collect.ts";
import { CollectError, fetchApiJson, fetchRedditJson, redditAccess } from "../backend/collect-net.ts";
import { references } from "../backend/mentions.ts";

const stamp = "2026-12-26T07:00:00Z";
const key = "mock-credential-only";
const access = { accessToken: key, userAgent: "desktop:org.example:v1 (by /u/fixture)" };
const channel = "UC" + "u".repeat(22);
const video = "b1234567890";
const src = (kind: Source["kind"], target: string, query = ""): Source => ({ kind, target, query, cursor: {} });

async function publicPage(source: Source, reply: unknown) {
  const calls: { url: URL; headers: Headers }[] = [];
  const before = structuredClone(source.cursor);
  const page = await collectPage(source, {
    youtubeKey: key,
    reddit: access,
    fetcher: async (input, init) => {
      calls.push({ url: new URL(String(input)), headers: new Headers(init?.headers) });
      return typeof reply === "string" ? new Response(reply) : Response.json(reply);
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(page.requests, 1);
  assert.equal(calls[0].headers.get("authorization"), null);
  assert.equal(calls[0].headers.get("x-goog-api-key"), null);
  assert.ok(!JSON.stringify([calls, page]).includes(key));
  assert.deepEqual(source.cursor, before);
  return { ...page, url: calls[0].url };
}

test("App Store: reject a mismatched storefront; distinguish empty feeds from malformed records and preserve review IDs", async () => {
  const s = src("appstore", "us:544007664", "<=3:CAPTIONS");
  for (const bad of ["us/12345", "us:0", "../../reviews", "us:544007664?x=1"])
    assert.ok(validateSource("appstore", bad, ""));
  assert.ok(validateSource("appstore", s.target, "<=0:captions"));
  const href = "https://itunes.apple.com/us/rss/customerreviews/page=1/id=544007664/sortby=mostrecent/json";
  const link = [{ attributes: { rel: "self", href } }];
  const review = {
    id: { label: "18000000000000000123" },
    "im:rating": { label: "3" },
    "im:version": { label: "7.2" },
    title: { label: "Playback" },
    content: { label: "hard to read captions" },
    updated: { label: stamp },
    author: { uri: { label: "https://example.org/author-private" } },
  };
  const result = await publicPage(s, {
    feed: {
      link,
      entry: [
        review,
        review,
        { ...review, id: { label: "7" }, content: { label: "other task" } },
        { ...review, id: { label: "8" }, "im:rating": { label: "4" } },
      ],
    },
  });
  assert.equal(result.url.href, href);
  assert.deepEqual(
    result.items.map((e) => e.externalId),
    ["544007664:18000000000000000123"],
  );
  assert.equal(
    result.items[0].url,
    "https://apps.apple.com/us/app/id544007664?see-all=reviews&reviewId=18000000000000000123",
  );
  assert.equal(result.items[0].updatedAt, stamp);
  assert.match(result.items[0].title, /US.*3 星.*7\.2/);
  assert.doesNotMatch(JSON.stringify(result), /author-private/);
  assert.equal((await publicPage(s, { feed: { link } })).items.length, 0);
  for (const wrong of [href.replace("/us/", "/uk/"), href.replace("itunes.apple.com", "example.org")]) {
    await assert.rejects(
      publicPage(s, { feed: { link: [{ attributes: { rel: "self", href: wrong } }], entry: [review] } }),
      { kind: "invalid" },
    );
  }
  await assert.rejects(publicPage(s, { feed: { link, entry: [{ ...review, "im:rating": { label: "6" } }] } }), {
    kind: "invalid",
  });
});

test("YouTube public Atom: no comments key, dedup by video, check channel on both feed and entry", async () => {
  const s = src("ytfeed", channel, "subtitle");
  const entry = (
    owner: string,
    id: string,
    text: string,
  ) => `<entry><yt:videoId>${id}</yt:videoId><yt:channelId>${owner}</yt:channelId>
    <title>Demo</title><published>${stamp}</published><updated>${stamp}</updated>
    <link href="https://example.org/spoof"/><media:group><media:description>${text}</media:description></media:group></entry>`;
  const feed = (owner: string, entries: string) => `<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015"
    xmlns:media="http://search.yahoo.com/mrss/"><yt:channelId>${owner}</yt:channelId>${entries}</feed>`;
  const one = entry(channel, video, "Subtitle tutorial");
  const result = await publicPage(s, feed(channel.slice(2), one + one + entry(channel, "a1234567890", "something else")));
  assert.equal(result.url.href, "https://www.youtube.com/feeds/videos.xml?channel_id=" + channel);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].url, "https://www.youtube.com/watch?v=" + video);
  assert.equal(result.items[0].authorKey, null);
  assert.equal(result.items[0].kind, "supply");
  assert.ok(validateSource("ytfeed", video, ""));
  for (const bad of [
    feed("other", one),
    feed(channel, entry("other", video, "subtitle")),
    feed(channel, entry(channel, "abc", "subtitle")),
    "<!DOCTYPE feed>" + feed(channel, one),
    "<html>not a feed</html>",
  ]) {
    await assert.rejects(publicPage(s, bad), { kind: "invalid" });
  }
});

test("HN: encoded anchors retain canonical external IDs, never switch host or store tracking or link text as provenance", async () => {
  const anchor = (href: string) => `<a href="${href}">label</a>`;
  const txt =
    "captions " +
    anchor("https:&#x2F;&#x2F;x.com&#x2F;tester&#x2F;status&#x2F;1234#fragment") +
    anchor("https://twitter.com/other/status/1234?utm_source=ignored") +
    anchor("https://www.youtube.com/watch?v=" + video + "&amp;lc=Top.123&amp;feature=ignored") +
    anchor("https://old.reddit.com/r/tests/comments/abc/topic/def/?context=2");
  const urls = [
    "https://x.com/i/status/1234",
    "https://www.youtube.com/watch?v=" + video + "&lc=Top.123",
    "https://www.reddit.com/r/tests/comments/abc/_/def/",
  ];
  assert.deepEqual(references(txt), urls);
  assert.deepEqual(
    references(
      [
        anchor("https://x.com.other.org/tester/status/1234"),
        anchor("https://other.org/x.com/tester/status/12"),
        anchor("https://user@www.youtube.com/watch?v=" + video),
        anchor("https://x.com:9000/name/status/1234"),
        anchor("https://reddit.com.fake.org/comments/abc/"),
        "https://x.com/tester/status/1234",
      ].join(" "),
    ),
    [],
  );
  const hit = { objectID: "303", story_id: 9, created_at: stamp, comment_text: txt };
  const page = await publicPage(src("hnlinks", "x", "CAPTIONS"), {
    nbHits: 2,
    hits: [hit, { ...hit, objectID: "304", comment_text: "captions " + anchor("https://example.org/x.com/status/1234") }],
  });
  assert.equal(page.url.hostname, "hn.algolia.com");
  assert.equal(page.url.searchParams.get("query"), "x.com");
  assert.deepEqual(
    page.items.map((x) => x.url),
    ["https://news.ycombinator.com/item?id=303"],
  );
  assert.deepEqual(page.items[0].mentionedUrls, urls);
  assert.ok(validateSource("hnlinks", "__proto__", ""));
  assert.equal(
    references(Array.from({ length: 12 }, (_, i) => anchor("https://x.com/name/status/" + (i + 1))).join("")).length,
    8,
  );
});

const post = {
  id: "1933445566778899001",
  conversation_id: "1933445566778899001",
  author_id: "1234567899988776",
  text: "Captions please",
};
test("X: preserve long string IDs, conversation ownership and full note text, no private metadata or implicit paid paging", async () => {
  const second = {
    ...post,
    id: "1933445566778899002",
    text: "short",
    note_tweet: { text: "My CAPTIONS are cut off" },
    referenced_tweets: [{ type: "replied_to", id: post.id }],
  };
  const third = { ...post, id: "1933445566778899003", conversation_id: "1933445566778899003" };
  const data = [post, second, third, post, { ...post, id: "4", referenced_tweets: [{ type: "retweeted", id: post.id }] }];
  const page = await publicPage(src("x", "https://example.org/authorized/posts.json", "captions"), {
    data,
    meta: { result_count: data.length, next_token: "private-pagination" },
  });
  assert.equal(page.url.hostname, "example.org");
  assert.equal(page.incomplete, true);
  assert.equal(page.more, false);
  assert.deepEqual(
    page.items.map((r) => [r.externalId, r.threadId, r.type]),
    [
      [post.id, post.id, "post"],
      [second.id, post.id, "comment"],
      [third.id, third.id, "post"],
    ],
  );
  assert.equal(page.items[1].text, second.note_tweet.text);
  assert.equal(page.items[1].url, "https://x.com/i/status/" + second.id);
  assert.ok(page.items[0].authorKey && page.items[0].authorKey === page.items[2].authorKey);
  assert.doesNotMatch(JSON.stringify(page), new RegExp(post.author_id + "|private-pagination"));
  for (const name of [
    "../file.json",
    "./secret.json",
    "http://example.org/data.json",
    "https://x.com/api/data.json",
    "https://api.x.com/2/tweets.json",
    "https://example.org/data.json?key=credential",
  ]) {
    assert.ok(validateSource("x", name, ""));
  }
});

test("X: never ingest conflicting IDs, errors, DM exports, account secrets, unsafe integers or mismatched metadata", async () => {
  const local = src("x", "preview.json");
  for (const obj of [
    { data: [{ ...post, id: Number(post.id) }] },
    { data: [{ ...post, conversation_id: undefined }] },
    { data: [post, { ...post, text: "different content" }] },
    { data: [post, { ...post, conversation_id: "19" }] },
    { data: [{ ...post, referenced_tweets: [{ id: "21", type: "replied_to" }] }] },
    { data: [post], errors: [{ detail: key }] },
    { data: [post], meta: { result_count: 0 } },
    { data: [{ ...post, dm_conversation_id: "22" }] },
    { data: [post], dm_events: [{ text: key }] },
    { data: [post], direct_messages: [{ text: key }] },
    { data: [post], meta: { access_token: key } },
    { data: [post], directMessages: [{ text: key }] },
    { data: [post], privateMessages: [{ text: key }] },
    { data: [post], dm: { text: key } },
    { data: [{ ...post, dmConversationId: "88" }] },
    { data: [post], data_type: "Direct Message" },
    { data: [post], meta: { accessToken: key } },
    { data: [post], account: { cookie: key } },
    { data: Array.from({ length: 101 }, () => post) },
    { data: [{ ...post, text: "a".repeat(1048576) }] },
  ]) {
    await assert.rejects(
      collectPage(local, {
        readX: async () => JSON.stringify(obj),
        fetcher: async () => {
          throw new Error("no HTTP expected");
        },
      }),
      (e: unknown) => e instanceof CollectError && e.kind === "invalid" && !e.message.includes(key),
    );
  }
  for (const rows of [
    [post, { ...post, conversation_id: "9", text: "other" }],
    [{ ...post, conversation_id: "9", text: "other" }, post],
    [post, { ...post, referenced_tweets: [{ type: "retweeted", id: "9" }] }],
    [
      { ...post, text: "captions".repeat(80) + "1" },
      { ...post, text: "captions".repeat(80) + "2" },
    ],
  ]) {
    await assert.rejects(
      collectPage({ ...local, query: "captions" }, { readX: async () => JSON.stringify({ data: rows }) }),
      { kind: "invalid" },
    );
  }
  await assert.rejects(
    collectPage(local, {
      fetcher: async () => {
        throw new Error("no HTTP expected");
      },
    }),
    { kind: "permission" },
  );
});

test("private keys are fixed to approved API paths; wrong domain, private endpoints or redirects never receive credentials", async () => {
  const options = {
    youtubeKey: key,
    reddit: access,
    fetcher: async () => {
      throw new Error("no HTTP expected");
    },
  };
  for (const bad of [
    "https://www.googleapis.com.other.org/youtube/v3/commentThreads",
    "https://www.googleapis.com/youtube/v3/subscriptions",
    "https://www.googleapis.com/youtube/v3/comments?key=unsolicited",
    "https://www.youtube.com/youtube/v3/comments",
  ]) {
    await assert.rejects(fetchApiJson(new URL(bad), options), { kind: "invalid" });
  }
  for (const bad of [
    "https://oauth.reddit.com/message/inbox?limit=100&raw_json=1",
    "https://evil.org/r/test/comments?limit=100&raw_json=1",
    "https://oauth.reddit.com/r/test/new?limit=100&raw_json=1&redirect=elsewhere",
  ]) {
    await assert.rejects(fetchRedditJson(new URL(bad), options), { kind: "invalid" });
  }
  const targets: string[] = [];
  const redirect: typeof fetch = async (raw, init) => {
    const u = new URL(String(raw));
    targets.push(u.hostname);
    assert.equal(init?.redirect, "manual");
    assert.equal(init?.credentials, "omit");
    const h = new Headers(init?.headers);
    if (u.hostname === "www.googleapis.com") {
      assert.equal(h.get("x-goog-api-key"), key);
      assert.equal(h.has("authorization"), false);
    } else {
      assert.equal(h.has("x-goog-api-key"), false);
      if (u.hostname === "www.reddit.com") assert.ok(h.get("authorization")?.startsWith("Basic "));
      else assert.equal(h.get("authorization"), "Bearer " + key);
    }
    return new Response(null, { status: 307, headers: { location: "https://example.org/redirect" } });
  };
  await assert.rejects(
    fetchApiJson(new URL("https://www.googleapis.com/youtube/v3/comments"), { ...options, fetcher: redirect }),
    { kind: "invalid" },
  );
  await assert.rejects(
    fetchRedditJson(new URL("https://oauth.reddit.com/r/test/new?limit=100&raw_json=1"), { ...options, fetcher: redirect }),
    { kind: "invalid" },
  );
  await assert.rejects(
    redditAccess({ clientId: "fixture", clientSecret: key, userAgent: access.userAgent }, { fetcher: redirect }),
    { kind: "invalid" },
  );
  assert.deepEqual(targets, ["www.googleapis.com", "oauth.reddit.com", "www.reddit.com"]);
});

test("YouTube: isolate a single disabled discussion from credential refusal and recoverable shared quota", async () => {
  const endpoint = src("youtube", video);
  const now = new Date(stamp);
  async function refusal(status: number, reason: string, expect: "resource" | "credential" | "rate", details = false) {
    const before = structuredClone(endpoint.cursor);
    const error = { message: key, ...(details ? { details: [{ reason }] } : { errors: [{ reason }] }) };
    await assert.rejects(
      collectPage(endpoint, { now, youtubeKey: key, fetcher: async () => Response.json({ error }, { status }) }),
      (e: unknown) => {
        if (!(e instanceof CollectError)) return false;
        assert.equal(e.kind, expect === "rate" ? "rate" : "permission");
        assert.equal(e.credential, expect === "credential");
        assert.ok(!e.message.includes(key));
        if (expect === "rate") assert.ok(Date.parse(e.retryAt!) > now.getTime());
        if (reason === "commentsDisabled") assert.match(e.message, /评论/);
        return true;
      },
    );
    assert.deepEqual(endpoint.cursor, before);
  }
  await refusal(403, "commentsDisabled", "resource");
  await refusal(403, "forbidden", "resource");
  await refusal(401, "authError", "credential");
  await refusal(400, "API_KEY_INVALID", "credential", true);
  await refusal(403, "accessNotConfigured", "credential");
  await refusal(403, "quotaExceeded", "rate");
  await refusal(403, "userRateLimitExceeded", "rate");
});
