import assert from "node:assert/strict";
import { test } from "node:test";
import { collectPage, CollectError, validateSource } from "../backend/collect.ts";

const date = "2026-10-01T00:00:00Z";
const now = new Date("2026-10-02T00:00:00Z");
const target = "Example/Work#13";
const common = {
  created_at: date,
  updated_at: date,
  user: { id: 123, login: "sample" },
  body: "I spent two hours reviewing a file",
};
const issue = { ...common, number: 13, title: "Check my captions", comments: 2, state: "closed", state_reason: "not_planned" };
const answer = (id: number) => ({ ...common, id, body: "another line" });
const gh = { kind: "github" as const, target, query: "", cursor: {} };
const hn = { kind: "hn" as const, target: "subtitles", query: "review", cursor: {} };
const yt = { kind: "youtube" as const, target: "1234567890a", query: "", cursor: {} };

async function read(source: Parameters<typeof collectPage>[0], reply: unknown, check?: (url: URL, headers: Headers) => void) {
  const before = structuredClone(source.cursor);
  let calls = 0;
  const result = await collectPage(source, {
    now,
    youtubeKey: "unit-test-only",
    fetcher: async (url, init) => {
      calls++;
      assert.equal(init?.redirect, "manual");
      check?.(new URL(String(url)), new Headers(init?.headers));
      return reply instanceof Response ? reply : Response.json(reply);
    },
  });
  assert.equal(result.requests, 1);
  assert.equal(calls, 1);
  assert.deepEqual(source.cursor, before);
  return result;
}

test("validation blocks alternate hosts, path escapes, search syntax and missing video keys before any request", async () => {
  for (const id of ["other/..", "user/project#0", "https://example.com", "test/evil?x", "x/x/../../foo"]) {
    assert.ok(validateSource("github", id, ""));
  }
  assert.ok(validateSource("github", "thing/code", 'bug" repo:example/other'));
  assert.ok(validateSource("github", target, "query"));
  assert.ok(validateSource("hn", "https://some.host", ""));
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return Response.json({});
  };
  await assert.rejects(collectPage(gh, { fetcher, now }), { kind: "invalid" });
  assert.equal(calls, 1);
  await assert.rejects(collectPage(yt, { fetcher }), { kind: "permission" });
  await assert.rejects(collectPage({ ...hn, target: "" }, { fetcher }), { kind: "invalid" });
  assert.equal(calls, 1);
});

test("GitHub comment IDs survive URL fragments, repeated reads, edits and confirmed removals", async () => {
  const first = await read(gh, issue, (url) => assert.equal(url.href, "https://api.github.com/repos/example/work/issues/13"));
  assert.equal(first.more, true);
  assert.equal(first.items[0].resolved, false);
  const next = { ...gh, cursor: first.cursor };
  const replies = [answer(101), answer(102)];
  const second = await read(next, replies, (url) => assert.equal(url.pathname, "/repos/example/work/issues/13/comments"));
  assert.equal(second.more, false);
  assert.deepEqual(
    second.items.map((x) => x.externalId),
    ["example/work#13:101", "example/work#13:102"],
  );
  assert.deepEqual(
    second.items.map((x) => x.url.split("#")[1]),
    ["issuecomment-101", "issuecomment-102"],
  );
  assert.equal(first.items[0].authorKey, second.items[1].authorKey);
  assert.ok(!JSON.stringify(second.items).includes('"sample"'));
  assert.deepEqual(await read(next, replies), second);
  const third = await read({ ...gh, cursor: second.cursor }, { ...issue, comments: 1, state_reason: "completed" });
  assert.equal(third.items[0].resolved, true);
  assert.deepEqual(
    third.items.map((x) => x.type),
    ["post"],
  );
  const fourth = await read({ ...gh, cursor: third.cursor }, [{ ...answer(102), body: "edited" }]);
  assert.equal(fourth.items[0].text, "edited");
  assert.equal(fourth.items[1].externalId, "example/work#13:101");
  assert.equal(fourth.items[1].withdrawn, true);
  await assert.rejects(read({ ...gh, cursor: fourth.cursor }, new Response(null, { status: 403 })), { kind: "permission" });
  const gone = await read({ ...gh, cursor: fourth.cursor }, new Response(null, { status: 404 }));
  assert.deepEqual(
    gone.items.map((x) => x.externalId),
    ["example/work#13:102", "example/work#13"],
  );
  assert.ok(gone.items.every((x) => x.withdrawn && !x.text));
  const reopened = await read({ ...gh, cursor: gone.cursor }, { ...issue, comments: 0 });
  assert.equal(reopened.items[0].withdrawn, false);
  await assert.rejects(read(gh, new Response(null, { status: 404 })), { kind: "permission" });
});

test("GitHub multi-page comment pass can resume at the same page without withdrawing unseen rows", async () => {
  const first = await read(gh, { ...issue, comments: 102 });
  const part = await read(
    { ...gh, cursor: first.cursor },
    Array.from({ length: 100 }, (_, i) => answer(i + 1)),
  );
  assert.ok(part.more);
  const unstable = { ...gh, cursor: JSON.parse(JSON.stringify(part.cursor)) };
  const cursor = structuredClone(unstable.cursor);
  await assert.rejects(read(unstable, new Response(null, { status: 429, headers: { "Retry-After": "240" } })), {
    kind: "rate",
    retryAt: "2026-10-02T00:04:00.000Z",
  });
  assert.deepEqual(unstable.cursor, cursor);
  const end = await read(unstable, [answer(101), answer(102)], (url) => assert.equal(url.searchParams.get("page"), "2"));
  assert.equal(end.more, false);
  const changed = await read({ ...gh, cursor: end.cursor }, { ...issue, comments: 101 });
  const partial = await read({ ...gh, cursor: changed.cursor }, [answer(1)]);
  assert.ok(!partial.items.some((t) => t.withdrawn));
});

test("GitHub fixed search window, filters PRs and refreshes known threads independently", async () => {
  const repo = { ...gh, target: "Example/Work", query: "batch sync" };
  const search = { total_count: 2, incomplete_results: false, items: [issue, { ...issue, number: 4, pull_request: {} }] };
  const result = await read(repo, search, (url) => {
    assert.match(url.searchParams.get("q")!, /repo:example\/work is:issue .*in:title,body,comments "batch sync"/);
  });
  assert.equal(result.items.length, 1);
  const finished = await read({ ...repo, cursor: result.cursor }, [answer(101), answer(102)]);
  assert.equal(finished.more, false);
  const resume = { ...repo, cursor: finished.cursor };
  const next = await read(resume, { total_count: 0, incomplete_results: false, items: [] }, (url) => {
    assert.match(url.searchParams.get("q")!, /updated:2026-10-01T23:58:00Z/);
  });
  assert.equal(next.more, true);
  const check = await read({ ...repo, cursor: next.cursor }, { ...issue, comments: 0 });
  assert.equal(check.more, false);
  assert.equal(check.items.filter((x) => x.withdrawn).length, 2);
  await assert.rejects(read(gh, search.items[1]), { kind: "invalid" });
  await assert.rejects(read(repo, { ...search, incomplete_results: true }), { kind: "temporary" });
  await assert.rejects(read({ ...resume, target: "a/different" }, search), { kind: "invalid" });
});

test("Hacker News uses a bounded date range, filters per reply, revisits deleted hits, and narrows capped searches", async () => {
  const large = await read(hn, { nbHits: 1001, hits: [] });
  assert.equal(large.more, true);
  const hit = { objectID: "201", story_id: 107, created_at: date, author: "tester", comment_text: "<p>Review &amp; fix</p>" };
  const first = await read(
    { ...hn, cursor: large.cursor },
    { nbHits: 2, hits: [hit, { ...hit, objectID: "39", comment_text: "spam" }] },
    (url) => {
      assert.equal(url.hostname, "hn.algolia.com");
      assert.equal(url.searchParams.get("tags"), "comment");
      assert.equal(
        url.searchParams.get("numericFilters"),
        `created_at_i>=${now.getTime() / 1000 - 45 * 86400},created_at_i<${now.getTime() / 1000}`,
      );
    },
  );
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].text, "Review & fix");
  assert.equal(first.items[0].threadId, "107");
  const older = await read({ ...hn, cursor: first.cursor }, { nbHits: 0, hits: [] });
  assert.equal(older.more, true);
  const updated = await read({ ...hn, cursor: older.cursor }, { id: 201, deleted: true }, (url) => {
    assert.equal(url.href, "https://hacker-news.firebaseio.com/v0/item/201.json");
  });
  assert.equal(updated.items[0].externalId, "201");
  assert.equal(updated.items[0].withdrawn, true);
  assert.equal(updated.more, false);
});

test("YouTube follows incomplete reply trees and resumes the outer page without disclosing credentials", async () => {
  const item = (id: string) => ({ id, snippet: { publishedAt: date, updatedAt: date, textDisplay: id + " sample" } });
  const thread = { snippet: { topLevelComment: item("T1"), totalReplyCount: 2 }, replies: { comments: [item("C1")] } };
  const first = await read(yt, { items: [thread], nextPageToken: "next" }, (url, headers) => {
    assert.equal(url.searchParams.get("videoId"), yt.target);
    assert.equal(headers.get("X-Goog-Api-Key"), "unit-test-only");
    assert.ok(!url.href.includes("unit-test-only"));
  });
  assert.deepEqual(
    first.items.map((x) => x.externalId),
    ["T1"],
  );
  assert.ok(!JSON.stringify(first).includes("unit-test-only"));
  const replies = await read({ ...yt, cursor: first.cursor }, { items: [item("C1")], nextPageToken: "replies" }, (u) => {
    assert.equal(u.searchParams.get("parentId"), "T1");
  });
  const last = await read({ ...yt, cursor: replies.cursor }, { items: [item("C2")] }, (u) => {
    assert.equal(u.searchParams.get("pageToken"), "replies");
  });
  assert.equal(last.items[0].threadId, "T1");
  const done = await read({ ...yt, cursor: last.cursor }, { items: [] }, (url) => {
    assert.equal(url.searchParams.get("pageToken"), "next");
  });
  assert.equal(done.more, false);
  const changed = await read(
    { ...yt, cursor: done.cursor },
    { items: [{ snippet: { ...thread.snippet, totalReplyCount: 1 }, replies: thread.replies }] },
  );
  assert.deepEqual(
    changed.items.filter((t) => t.withdrawn).map((x) => x.externalId),
    ["C2"],
  );
});

test("redirects, oversized pages, network failures, hidden response text and GitHub rate limits", async () => {
  const secret = "sentinel-that-never-goes-to-output";
  await assert.rejects(read(hn, new Response(secret, { status: 302, headers: { Location: "http://127.0.0.1" } })), {
    kind: "invalid",
  });
  await assert.rejects(read(hn, new Response("{}", { headers: { "Content-Length": "99000000" } })), { kind: "invalid" });
  await assert.rejects(read(hn, new Response("not JSON")), { kind: "invalid" });
  await assert.rejects(
    read(
      gh,
      new Response(secret, {
        status: 403,
        headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(now.getTime() / 1000 + 120) },
      }),
    ),
    { kind: "rate", retryAt: "2026-10-02T00:02:00.000Z" },
  );
  await assert.rejects(
    collectPage(hn, {
      fetcher: async () => {
        throw new Error(secret);
      },
    }),
    (e) => e instanceof CollectError && e.kind === "temporary" && !e.message.includes(secret),
  );
});

test("only reserved benchmark answers for fixed public hosts can be replaced with checked public A records", async () => {
  const { resolveBenchmark } = await import("../backend/collect-dns.ts");
  let calls = 0;
  const query = async (host: string) => {
    calls++;
    assert.equal(host, "hn.algolia.com");
    return ["1.1.1.1"];
  };
  for (const addresses of [[], ["127.0.0.1"], ["::1"], ["198.18.1.1", "10.0.0.1"], ["198.19.2.1", "8.8.8.8"], ["2001:2:1::2"]]) {
    await assert.rejects(resolveBenchmark("hn.algolia.com", addresses, query), { code: "EBLOCKED" });
  }
  for (const host of ["private", "www.googleapis.com", "api.github.com.invalid", "api.github.com?sentinel=1"]) {
    await assert.rejects(resolveBenchmark(host, ["198.18.1.1"], query), { code: "EBLOCKED" });
  }
  assert.equal(calls, 0);
  for (const addresses of [[], ["127.0.0.1"], ["2001:2::1"], ["1.1.1.1", "10.0.0.2"], ["198.18.10.2"]]) {
    await assert.rejects(
      resolveBenchmark("api.github.com", ["198.18.1.1"], async () => addresses),
      { code: "EBLOCKED" },
    );
  }
  assert.deepEqual(await resolveBenchmark("hn.algolia.com", ["198.19.1.1", "2001:2::1"], query), [
    { family: 4, address: "1.1.1.1" },
  ]);
  assert.equal(calls, 1);
});

test("an incomplete YouTube reply snapshot or malformed GitHub response must not delete existing evidence", async () => {
  const top = { id: "top", snippet: { publishedAt: date, updatedAt: date, textDisplay: "subject" } };
  const reply = { ...top, id: "reply" };
  const one = { snippet: { topLevelComment: top, totalReplyCount: 1 } };
  const initial = await read(yt, { items: [{ ...one, replies: { comments: [reply] } }] });
  const follow = await read({ ...yt, cursor: initial.cursor }, { items: [one] });
  const omitted = await read({ ...yt, cursor: follow.cursor }, { items: [] });
  assert.equal(omitted.items.length, 0);
  const gone = await read({ ...yt, cursor: omitted.cursor }, { items: [] });
  assert.equal(gone.items.filter((t) => t.withdrawn).length, 2);
  const known = await read(gh, { ...issue, comments: 0 });
  await assert.rejects(read({ ...gh, cursor: known.cursor }, null), { kind: "invalid" });
});

test("stop cancels the current request; a local query searches beyond the stored excerpt", async () => {
  const abort = new AbortController();
  await assert.rejects(
    collectPage(hn, {
      signal: abort.signal,
      fetcher: async (_u, init) => {
        abort.abort();
        assert.equal(init?.signal?.aborted, true);
        init!.signal!.throwIfAborted();
        return Response.json({});
      },
    }),
    { kind: "temporary", message: "已停止，保留进度" },
  );
  const sample = { objectID: "235", story_id: 1, created_at: date, comment_text: "before ".repeat(120) + "review" };
  const page = await read(hn, { nbHits: 1, hits: [sample] });
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].text.length, 500);
});

test("a hidden repository cannot masquerade as a deleted post; a restored issue is read again", async () => {
  const repo = { ...gh, target: "Example/Work" };
  const first = await read(repo, { total_count: 1, incomplete_results: false, items: [{ ...issue, comments: 0 }] });
  const prior = { ...repo, cursor: first.cursor };
  await assert.rejects(read(prior, new Response(null, { status: 422 })), { kind: "permission" });
  const check = await read(prior, { total_count: 0, incomplete_results: false, items: [] });
  const pending = await read({ ...repo, cursor: check.cursor }, new Response(null, { status: 404 }));
  assert.equal(pending.more, true);
  assert.deepEqual(pending.items, []);
  const verifying = { ...repo, cursor: pending.cursor };
  await assert.rejects(read(verifying, new Response(null, { status: 404 })), { kind: "permission" });
  await assert.rejects(read(verifying, { private: true, full_name: repo.target }), { kind: "permission" });
  const visible = await read(verifying, { private: false, full_name: repo.target }, (u) =>
    assert.equal(u.pathname, "/repos/example/work"),
  );
  assert.equal(visible.more, true);
  const verifyIssue = { ...repo, cursor: visible.cursor };
  const restored = await read(verifyIssue, { ...issue, comments: 0 });
  assert.equal(restored.items[0].withdrawn, false);
  const removed = await read(verifyIssue, new Response(null, { status: 410 }));
  assert.equal(removed.items[0].withdrawn, true);
  assert.equal(removed.more, false);
});
