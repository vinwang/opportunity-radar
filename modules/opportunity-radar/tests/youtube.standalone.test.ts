import { test } from "node:test";
import assert from "node:assert/strict";
import type { Source } from "../backend/collect.ts";
import { collectYoutube, validateYoutube } from "../backend/youtube.ts";

const video = "A1234567890";
const second = "B9876543210";
const channel = "UC" + "a".repeat(22);
const date = "2026-12-26T18:00:00Z";
const comment = (id: string, videoId?: string, parentId?: string, text = "字幕同步") => ({
  id,
  snippet: {
    publishedAt: date,
    updatedAt: date,
    videoId,
    parentId,
    textDisplay: text,
    authorChannelId: { value: "anonymous-author" },
  },
});
const thread = (id: string, videoId?: string, total = 0, replies: ReturnType<typeof comment>[] = []) => ({
  id: "thread-wrapper",
  snippet: { topLevelComment: comment(id), videoId, totalReplyCount: total },
  replies: { comments: replies },
});
const source = (target: string, cursor: Source["cursor"] = {}, query = ""): Source => ({
  kind: "youtube",
  target,
  cursor,
  query,
});
async function read(s: Source, body: unknown) {
  const before = structuredClone(s.cursor);
  const urls: URL[] = [];
  const page = await collectYoutube(s, {
    youtubeKey: "offline-test-only",
    fetcher: async (input, init) => {
      assert.equal(init?.redirect, "manual");
      assert.equal(new Headers(init?.headers).get("x-goog-api-key"), "offline-test-only");
      assert.ok(!String(input).includes("offline-test-only"));
      const url = new URL(String(input));
      assert.equal(url.origin, "https://www.googleapis.com");
      assert.equal(url.searchParams.get("textFormat"), "plainText");
      assert.equal(url.searchParams.get("maxResults"), "100");
      urls.push(url);
      return body instanceof Response ? body : Response.json(body);
    },
  });
  assert.deepEqual(s.cursor, before);
  assert.equal(urls.length, 1);
  assert.equal(page.requests, 1);
  assert.doesNotMatch(JSON.stringify(page), /anonymous-author|offline-test-only/);
  return { ...page, url: urls[0] };
}

test("YouTube target accepts only raw video or UC channel IDs and refuses missing key before dispatch", async () => {
  assert.equal(validateYoutube(video), null);
  assert.equal(validateYoutube(channel), null);
  for (const bad of [
    "",
    " a1234567890",
    "@account",
    "https://youtube.com/shorts/" + video,
    "x".repeat(24),
    channel + "X",
    "UC" + "/".repeat(22),
  ]) {
    assert.ok(validateYoutube(bad));
  }
  let called = false;
  await assert.rejects(
    collectYoutube(source(channel), {
      fetcher: async () => {
        called = true;
        return Response.json({ items: [] });
      },
    }),
    { kind: "permission" },
  );
  assert.equal(called, false);
});

test("a channel reads one recent window, anchors comments to their own videos, and never retracts absent threads", async () => {
  const one = thread("top_A", video, 1, [comment("top_A.reply-1", video, "top_A")]);
  const two = { snippet: { topLevelComment: comment("top_B", second), totalReplyCount: 0 } };
  const result = await read(source(channel), { items: [one, two], nextPageToken: "not-in-this-window" });
  assert.equal(result.url.pathname, "/youtube/v3/commentThreads");
  assert.equal(result.url.searchParams.get("allThreadsRelatedToChannelId"), channel);
  assert.equal(result.url.searchParams.get("order"), "time");
  assert.equal(result.url.searchParams.has("videoId"), false);
  assert.equal(result.more, false);
  assert.deepEqual(
    result.items.map((t) => [t.externalId, t.threadId, t.url]),
    [
      ["top_A", "top_A", "https://www.youtube.com/watch?v=" + video + "&lc=top_A"],
      ["top_A.reply-1", "top_A", "https://www.youtube.com/watch?v=" + video + "&lc=top_A.reply-1"],
      ["top_B", "top_B", "https://www.youtube.com/watch?v=" + second + "&lc=top_B"],
    ],
  );
  const same = await read(source(video), { items: [one] });
  assert.deepEqual(result.items.slice(0, 2), same.items);
  const next = await read(source(channel, result.cursor), { items: [thread("top_C", second)] });
  assert.equal(next.url.searchParams.has("pageToken"), false);
  assert.deepEqual(
    next.items.map((i) => i.externalId),
    ["top_C"],
  );
  assert.equal(next.items[0].withdrawn, false);
});

test("filtered-out parent preserves child pagination and video identity across videos and replay", async () => {
  const s = (cursor: Source["cursor"] = {}) => source(channel, cursor, "needle");
  const initial = await read(s(), { items: [thread("t", video, 2), thread("s", second, 1)], nextPageToken: "newer-only" });
  assert.deepEqual(initial.items, []);
  assert.equal(initial.more, true);
  const a = await read(s(initial.cursor), { items: [comment("t.1", video, "t", "Needle")], nextPageToken: "next-replies" });
  assert.equal(a.url.pathname, "/youtube/v3/comments");
  assert.equal(a.url.searchParams.get("parentId"), "t");
  assert.equal(a.url.searchParams.has("videoId"), false);
  assert.equal(a.url.searchParams.has("allThreadsRelatedToChannelId"), false);
  const before = structuredClone(a.cursor);
  await assert.rejects(read(s(a.cursor), new Response(null, { status: 429, headers: { "retry-after": "60" } })), {
    kind: "rate",
  });
  assert.deepEqual(a.cursor, before);
  const b = await read(s(a.cursor), { items: [comment("t.2", undefined, "t", "second needle")] });
  assert.equal(b.url.searchParams.get("pageToken"), "next-replies");
  assert.equal(b.more, true);
  assert.equal(b.items[0].url, "https://www.youtube.com/watch?v=" + video + "&lc=t.2");
  const c = await read(s(b.cursor), { items: [comment("s.1", undefined, "s", "needle")] });
  assert.equal(c.url.searchParams.get("parentId"), "s");
  assert.equal(c.url.searchParams.has("pageToken"), false);
  assert.equal(c.items[0].url, "https://www.youtube.com/watch?v=" + second + "&lc=s.1");
  assert.equal(c.items[0].threadId, "s");
  assert.equal(c.more, false);
});

test("existing video cursor can finish reply and thread pages, including dotted IDs; unstable snapshots preserve old replies", async () => {
  const cursor = {
    key: JSON.stringify(["youtube", video, ""]),
    known: { top: ["top"], old: ["top"] },
    current: { top: ["top"] },
    token: "next-page",
    threads: [["top", 3]],
    replyToken: "next-reply",
    seen: ["other"],
  };
  const replies = await read(source(video, cursor), { items: [comment("top.with-dot", video, "top")] });
  assert.equal(replies.url.searchParams.get("pageToken"), "next-reply");
  assert.equal(replies.more, true);
  const last = await read(source(video, replies.cursor), { items: [] });
  assert.equal(last.url.searchParams.get("pageToken"), "next-page");
  assert.equal(last.items.length, 0);
  const stable = await read(source(video, last.cursor), {
    items: [thread("top", video, 1, [comment("top.with-dot", video, "top")])],
  });
  assert.deepEqual(
    stable.items.filter((x) => x.withdrawn).map((x) => x.externalId),
    ["old"],
  );
  await assert.rejects(read(source(channel, cursor), { items: [] }), { kind: "invalid" });
});

test("invalid parent, protected property names and inconsistent video metadata never emit a forged link", async () => {
  for (const t of [
    thread("__proto__", video),
    thread("constructor", video),
    thread("bad&key", video),
    thread("missing"),
    thread("t", video, 1, [comment("t.1", second, "t")]),
    thread("t", video, 1, [comment("t.1", video, "other")]),
  ]) {
    await assert.rejects(read(source(channel), { items: [t] }));
  }
  await assert.rejects(read(source(video), { items: [thread("top", second)] }), { kind: "invalid" });
  const first = await read(source(video), { items: [thread("top", video, 2)], nextPageToken: "outer" });
  await assert.rejects(read(source(video, first.cursor), { items: [comment("reply", second, "top")] }), { kind: "invalid" });
  const one = await read(source(video, first.cursor), { items: [], nextPageToken: "replay" });
  await assert.rejects(read(source(video, one.cursor), { items: [], nextPageToken: "replay" }), { kind: "invalid" });
});
