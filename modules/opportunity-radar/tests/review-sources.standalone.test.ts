import assert from "node:assert/strict";
import test from "node:test";
import type { Source } from "../backend/collect.ts";
import { collectReviews, parseReviewQuery, validateReview } from "../backend/review-sources.ts";

const ff: Source = { kind: "firefox", target: "ublock-origin", query: "<=3:sync", cursor: {} };
const wp: Source = { kind: "wordpress", target: "woocommerce", query: "<=3:", cursor: {} };

async function read(source: Source, data: unknown) {
  let calls = 0;
  let address = "";
  const initial = structuredClone(source.cursor);
  const result = await collectReviews(source, {
    youtubeKey: "never-forward",
    fetcher: async (url, init) => {
      calls++;
      address = String(url);
      const headers = new Headers(init?.headers);
      assert.equal(init?.redirect, "manual");
      assert.equal(init?.credentials, "omit");
      for (const key of ["authorization", "cookie", "x-goog-api-key"]) assert.ok(!headers.has(key));
      if (data instanceof Response) return data;
      return typeof data === "string" ? new Response(data) : Response.json(data);
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.requests, 1);
  assert.deepEqual(source.cursor, initial);
  return { ...result, address: new URL(address) };
}

test("only plug-in slugs and bounded rating/keyword filters, never URLs or alternate credentials", async () => {
  assert.deepEqual(parseReviewQuery(""), { maxStars: 5, keyword: "" });
  assert.deepEqual(parseReviewQuery("<=3:"), { maxStars: 3, keyword: "" });
  assert.deepEqual(parseReviewQuery("<=2: 字幕"), { maxStars: 2, keyword: "字幕" });
  assert.deepEqual(parseReviewQuery("pricing"), { maxStars: 5, keyword: "pricing" });
  for (const q of ["<=0:", "<=6:", "<=4", "<=2:<=3:", ">=1", "https://example.org", "a\nb"])
    assert.equal(parseReviewQuery(q), null);
  for (const target of ["../evil", "a?q=x", "x#y", "https://example.org", "test/", " bad", "%2f"])
    assert.ok(validateReview("firefox", target, ""));
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return new Response();
  };
  await assert.rejects(collectReviews({ ...wp, cursor: { key: "other", page: 2 } }, { fetcher }), { kind: "invalid" });
  await assert.rejects(collectReviews({ ...wp, query: "<=9:" }, { fetcher }), { kind: "invalid" });
  assert.equal(calls, 0);
});

const row = {
  id: 44,
  score: 2,
  addon: { slug: ff.target },
  user: { id: 13, name: "private-name" },
  body: "<p>Sync failed</p>",
  created: "2026-11-11T05:00:00Z",
  is_deleted: false,
  is_developer_reply: false,
};
const page = (results: unknown[]) => ({ results, count: 111, page_count: 3, next: "https://example.org/never" });

test("Firefox uses the official text filter, skips developer replies and repeats at most two fixed pages", async () => {
  const first = await read(
    ff,
    page([
      row,
      row,
      { ...row, id: 45, score: 5 },
      { ...row, id: 46, body: "other" },
      { ...row, id: 47, body: null },
      { ...row, id: 48, is_developer_reply: true },
    ]),
  );
  const url = first.address;
  assert.equal(url.origin + url.pathname, "https://addons.mozilla.org/api/v5/ratings/rating/");
  assert.equal(url.searchParams.get("score"), "1,2,3");
  assert.equal(url.searchParams.get("filter"), "without_empty_body");
  assert.equal(url.searchParams.get("addon"), "ublock-origin");
  assert.equal(url.searchParams.get("page_size"), "50");
  assert.ok(first.more);
  assert.equal(first.items.length, 1);
  const [review] = first.items;
  assert.equal(review.url, "https://addons.mozilla.org/en-US/firefox/addon/ublock-origin/reviews/44/");
  assert.equal(review.text, "Sync failed");
  assert.equal(review.threadId, "44");
  assert.match(review.title, /2\/5/);
  assert.ok(review.authorKey && !JSON.stringify(review).includes("private-name"));
  const second = await read({ ...ff, cursor: first.cursor }, page([{ ...row, id: 50, body: "sync " + "a".repeat(900) }]));
  assert.equal(second.address.hostname, url.hostname);
  assert.equal(second.address.searchParams.get("page"), "2");
  assert.equal(second.more, false);
  assert.equal(second.items[0].authorKey, review.authorKey);
  assert.equal(second.items[0].text.length, 500);
  const again = await read({ ...ff, cursor: second.cursor }, page([{ ...row, body: "Sync still fails" }]));
  assert.equal(again.address.searchParams.get("page"), "1");
  assert.equal(again.items[0].externalId, review.externalId);
  assert.equal(again.items[0].text, "Sync still fails");
  const removed = await read(ff, page([{ ...row, body: null, is_deleted: true }]));
  assert.ok(removed.items[0].withdrawn && !removed.items[0].text && !removed.items[0].authorKey);
  assert.equal((await read(ff, { count: 0, page_count: 0, results: [] })).items.length, 0);
  await assert.rejects(read(ff, page([])), { kind: "invalid" });
  await assert.rejects(read(ff, page([{ ...row, addon: { slug: "other" } }])), { kind: "invalid" });
  await assert.rejects(read(ff, new Response(null, { status: 429 })), { kind: "rate" });
});

const root = "https://wordpress.org/support/plugin/woocommerce/reviews/feed/";
const topic = "https://wordpress.org/support/topic/asked-for-sync/";
const item =
  "<item><guid>" +
  topic +
  "</guid><link>" +
  topic +
  "</link><title>[Shop] Sync</title>" +
  "<dc:creator>private-writer</dc:creator><pubDate>Tue, 01 Dec 2026 13:00:00 GMT</pubDate>" +
  "<description><![CDATA[<p>Replies: 2</p><p>Rating: 1 star</p><p>Needs a <b>fix</b>.</p>]]></description></item>";
const rss = (items: string) =>
  '<rss xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>Reviews</title><link>' +
  root +
  "</link>" +
  items +
  "</channel></rss>";

test("WordPress uses topic permalinks, not titles; untrusted links and missing stars fail visibly", async () => {
  const higher = item.replaceAll("asked-for-sync", "good").replace("1 star", "4 stars");
  const feed = await read(wp, rss(item + item + higher));
  assert.equal(feed.address.href, root);
  assert.ok(!feed.more);
  assert.equal(feed.items.length, 1);
  const [review] = feed.items;
  assert.equal(review.url, topic);
  assert.equal(review.externalId, "asked-for-sync");
  assert.equal(review.threadId, review.externalId);
  assert.equal(review.publishedAt, "2026-12-01T13:00:00.000Z");
  assert.equal(review.text, "Needs a fix.");
  assert.match(review.title, /1\/5/);
  assert.ok(review.authorKey && !JSON.stringify(review).includes("private-writer"));
  const edit = await read({ ...wp, cursor: feed.cursor }, rss(item.replace("1 star", "3 stars")));
  assert.equal(edit.items[0].externalId, review.externalId);
  assert.match(edit.items[0].title, /3\/5/);
  assert.deepEqual((await read(wp, rss(higher))).items, []);
  assert.deepEqual((await read({ ...wp, query: "none" }, rss(item))).items, []);
  for (const broken of [
    rss(item.replace("Rating:", "Unknown:")),
    rss(item.replaceAll("wordpress.org", "evil.test")),
    rss(item).replace("woocommerce", "another"),
    "<html>Login</html>",
    "<!DOCTYPE rss>" + rss(item),
  ])
    await assert.rejects(read(wp, broken), { kind: "invalid" });
});
