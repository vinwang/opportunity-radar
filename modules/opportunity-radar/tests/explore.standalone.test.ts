import assert from "node:assert/strict";
import test from "node:test";
import { collectPage, type Source } from "../backend/collect.ts";
import { validateExplore, type ExplorePage } from "../backend/explore.ts";
import { checkedSource } from "../backend/worker.ts";

const date = "2026-11-28T02:30:00.000Z";
const now = new Date("2026-11-28T03:30:00.000Z");
const source = (target: string, cursor: Source["cursor"] = {}): Source => ({
  kind: "explore",
  target,
  query: "",
  cursor,
});
const hn = (hits: unknown[] = []) => ({ nbHits: hits.length, hits });
const gh = (items: unknown[] = []) => ({ total_count: items.length, incomplete_results: false, items });
const comment = {
  objectID: "17",
  story_id: 12,
  created_at: date,
  author: "not-retained",
  comment_text: 'I manually edit a <a href="https://x.com/abc/status/456">spreadsheet</a>.',
};
const issue = {
  number: 7,
  state: "open",
  user: { id: 433 },
  created_at: date,
  updated_at: date,
  title: "Reconciliation",
  body: "I have to manually copy totals",
  comments: 3,
  repository_url: "https://api.github.com/repos/Team/Calc",
  html_url: "https://github.com/Team/Calc/issues/7",
};

async function read(s: Source, payload: unknown, when = now) {
  let url: URL | undefined;
  const before = structuredClone(s);
  const page = await collectPage(s, {
    now: when,
    youtubeKey: "fake-google",
    reddit: { accessToken: "fake-reddit", userAgent: "test" },
    fetcher: async (input, init) => {
      assert.equal(url, undefined);
      url = new URL(String(input));
      assert.equal(url.protocol, "https:");
      assert.ok(["hn.algolia.com", "api.github.com"].includes(url.host));
      assert.equal(init?.redirect, "manual");
      assert.equal(init?.credentials, "omit");
      for (const h of ["authorization", "x-goog-api-key", "cookie"])
        assert.equal(new Headers(init?.headers).has(h), false);
      return payload instanceof Response ? payload : Response.json(payload);
    },
  });
  assert.deepEqual(s, before);
  assert.equal(page.requests, 1);
  assert.ok(url);
  return { ...page, url, next: { ...s, cursor: JSON.parse(JSON.stringify(page.cursor)) } };
}

test("只接受固定平台与自身断点，伪造地址、错平台和多余查询不得请求", async () => {
  assert.equal(validateExplore("hn", ""), null);
  assert.equal(validateExplore("github", ""), null);
  for (const target of ["https://example.org/", "__proto__", "hn?x=1", "github/..", "", "GH"])
    assert.ok(validateExplore(target, ""));
  assert.ok(validateExplore("hn", "api_key=secret"));
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return Response.json(hn());
  };
  const key = JSON.stringify(["explore", "github", ""]);
  for (const s of [
    source("other"),
    { ...source("github"), query: "manually" },
    source("hn", { key, known: {} }),
    source("github", { key, known: { "test/..#42": "test/..#42" } }),
    source("github", { key, known: {}, step: 3, check: "test/test#7", until: 1 }),
  ])
    await assert.rejects(collectPage(s, { fetcher }), { kind: "invalid" });
  assert.equal(calls, 0);
});

test("HN 三个行为窗口、短摘与原生 ID、分页限流恢复、下一批抽查修订及撤回", async () => {
  const a = await read(
    source("hn"),
    hn([
      comment,
      { ...comment, objectID: "18", created_at: "2025-01-01T00:00:00Z" },
      { ...comment, objectID: "19", comment_text: "No matching signal." },
    ]),
  );
  assert.equal(a.items.length, 1);
  assert.equal(a.url.searchParams.get("tags"), "comment");
  assert.deepEqual(a.items[0].mentionedUrls, ["https://x.com/i/status/456"]);
  const ordinary = await read({ kind: "hn", target: "manually", query: "", cursor: {} }, hn([comment]));
  assert.deepEqual(a.items[0], ordinary.items[0]);
  assert.ok(a.more);
  const before = structuredClone(a.next);
  await assert.rejects(read(a.next, new Response("not-retained", { status: 429, headers: { "retry-after": "60" } })), {
    kind: "rate",
    retryAt: "2026-11-28T03:31:00.000Z",
  });
  assert.deepEqual(a.next, before);
  const b = await read(a.next, hn([comment]), new Date("2026-11-29T03:30:00Z"));
  assert.equal(a.url.searchParams.get("numericFilters"), b.url.searchParams.get("numericFilters"));
  assert.equal(b.items.length, 0);
  const c = await read(b.next, hn());
  assert.equal(c.more, false);
  assert.doesNotMatch(JSON.stringify(c.cursor), /not-retained|spreadsheet|x\.com|fake-google/);
  const searches = new Set([a, b, c].map((p) => p.url.searchParams.get("query")));
  let next = c.next;
  for (const deleted of [false, true]) {
    for (let n = 0; n < 3; n++) {
      const p = await read(next, hn());
      assert.ok(p.more);
      searches.add(p.url.searchParams.get("query"));
      next = p.next;
    }
    const p = await read(next, { id: 17, story_id: 12, created_at: date, type: "comment", text: "Updated", deleted });
    assert.equal(p.url.href, "https://hn.algolia.com/api/v1/items/17");
    assert.equal(p.more, false);
    assert.equal(p.items[0].externalId, "17");
    assert.equal(p.items[0].text, deleted ? "" : "Updated");
    assert.equal(!!p.items[0].withdrawn, deleted);
    next = p.next;
  }
  assert.equal(searches.size, 9);
});

test("GitHub 跨仓同号不合并，拒绝 PR、私有和伪造地址；主帖更新与原工单一致", async () => {
  const sibling = {
    ...issue,
    repository_url: "https://api.github.com/repos/Team/Other",
    html_url: "https://github.com/Team/Other/issues/7",
  };
  const one = await read(
    source("github"),
    gh([issue, sibling, { pull_request: {} }, { repository: { private: true } }]),
  );
  assert.match(one.url.searchParams.get("q")!, /is:issue is:public in:title,body updated:/);
  assert.equal(one.url.pathname, "/search/issues");
  assert.deepEqual(
    one.items.map((e) => e.externalId),
    ["team/calc#7", "team/other#7"],
  );
  const direct = await read({ kind: "github", target: "Team/Calc#7", query: "", cursor: {} }, issue);
  assert.deepEqual(one.items[0], direct.items[0]);
  assert.equal(one.items[0].updatedAt, date);
  for (const r of [
    { ...issue, html_url: "https://example.org/issues/7" },
    { ...issue, repository_url: "https://api.github.com/repos/Team/.." },
  ])
    await assert.rejects(read(source("github"), gh([r])), { kind: "invalid" });
  await assert.rejects(read(one.next, { ...gh(), incomplete_results: true }), { kind: "temporary" });
  const two = await read(one.next, gh());
  const three = await read(two.next, gh());
  assert.equal(three.more, false);
  let next = three.next;
  for (let i = 0; i < 3; i++) next = (await read(next, gh())).next;
  const closed = await read(next, { ...issue, state: "closed", state_reason: "completed" });
  assert.equal(closed.items[0].resolved, true);
  const missing = await read(next, new Response(null, { status: 404 }));
  assert.equal(missing.items.length, 0);
  assert.ok(missing.more);
  await assert.rejects(read(missing.next, { private: true, full_name: "team/calc" }), { kind: "permission" });
  const project = await read(missing.next, { private: false, full_name: "Team/Calc" });
  assert.equal(project.url.pathname, "/repos/team/calc");
  const gone = await read(project.next, new Response(null, { status: 404 }));
  assert.equal(gone.items[0].externalId, "team/calc#7");
  assert.ok(gone.items[0].withdrawn);
  assert.equal(gone.more, false);
});

const ticket = (number: number, changes: Record<string, unknown> = {}) => ({
  ...issue,
  number,
  html_url: "https://github.com/Team/Calc/issues/" + number,
  ...changes,
});

test("广域搜索只拦新增的自动报告，不误杀用户主诉或由同仓库直接关注的原帖", async () => {
  const bot = ticket(1, { user: { id: 100, type: "Bot" } });
  const rows = [
    bot,
    ticket(2, { user: { id: 101, login: "another-app[bot]" } }),
    ticket(3, { user: { id: 102, login: "renovate-bot" } }),
    ticket(4, { title: "Dependency Dashboard" }),
    ticket(5, { title: "[Renovate] Dependency Dashboard" }),
    ticket(6, { title: "Renovate Dashboard" }),
    ticket(7, { body: "This issue lists Renovate updates and detected dependencies. Check items manually." }),
    ticket(8, { body: "This issue was automatically created by GitHub Actions and I have to manually update this." }),
    ticket(9, { title: "Dependency Dashboard doesn't show my manual changes" }),
    ticket(10, { title: "How to use a bot to automate my work?" }),
  ];
  const data = await read(source("github"), gh(rows));
  assert.deepEqual(
    data.items.map((x) => x.externalId),
    ["team/calc#9", "team/calc#10"],
  );
  assert.match(data.url.searchParams.get("q")!, /-author:app\/renovate/);
  const direct = await read({ kind: "github", target: "Team/Calc#1", query: "", cursor: {} }, bot);
  assert.equal(direct.items.length, 1);
});

test("同作者跨项目复述保留原生 ID；同一工单在同一轮被多组信号命中只入一次", async () => {
  const body = "I have to manually copy a spreadsheet from a workspace to another every month.".repeat(8);
  const original = ticket(1, { title: "potential project", body });
  const other = ticket(2, { title: "potential project9s)", body });
  const a = await read(source("github"), gh([original, original, other, ticket(3, { body, user: { id: 900 } })]));
  assert.deepEqual(
    a.items.map((i) => i.externalId),
    ["team/calc#1", "team/calc#2", "team/calc#3"],
  );
  assert.equal(a.items[0].authorKey, a.items[1].authorKey);
  assert.notEqual(a.items[1].authorKey, a.items[2].authorKey);
  assert.doesNotMatch(JSON.stringify(a.cursor), /spreadsheet|potential|manually|github:/);
  const b = await read(a.next, gh([original, other, ticket(4, { body })]));
  assert.deepEqual(
    b.items.map((i) => i.externalId),
    ["team/calc#4"],
  );
});

test("已知工单改成自动报告、关键词消失或明确撤回时仍同步，不新建重复证据", async () => {
  const initial = await read(
    source("github"),
    gh([ticket(7, { title: "Potential Project", body: "Manually reconcile invoices" })]),
  );
  const after = await read((await read(initial.next, gh())).next, gh());
  const changed = ticket(7, {
    title: "Dependency Dashboard",
    body: "Already completed",
    user: { id: 100, type: "Bot" },
    state: "closed",
    state_reason: "completed",
  });
  const edited = await read(after.next, gh([changed]));
  assert.equal(edited.items.length, 1);
  assert.equal(edited.items[0].text, "Already completed");
  assert.equal(edited.items[0].externalId, "team/calc#7");
  assert.equal(edited.items[0].resolved, true);
  let next = (await read((await read(edited.next, gh())).next, gh())).next;
  for (let i = 0; i < 3; i++) next = (await read(next, gh())).next;
  const first404 = await read(next, new Response(null, { status: 404 }));
  const publicRepo = await read(first404.next, { private: false, full_name: "Team/Calc" });
  const removed = await read(publicRepo.next, new Response(null, { status: 404 }));
  assert.equal(removed.items[0].withdrawn, true);
  assert.deepEqual(removed.cursor.known, {});
});

test("跨仓抽检遇到不可见仓库，仅隔离该仓的广域关联并继续下一组；权限拒绝仍停派", async () => {
  const other = {
    ...issue,
    repository_url: "https://api.github.com/repos/Team/CalcTools",
    html_url: "https://github.com/Team/CalcTools/issues/7",
  };
  let next = (await read(source("github"), gh([issue, ticket(8), other]))).next;
  for (let i = 0; i < 5; i++) next = (await read(next, gh())).next;
  const first = await read(next, new Response(null, { status: 404 }));
  assert.equal(first.url.pathname, "/repos/team/calc/issues/7");
  assert.equal(first.more, true);
  for (const payload of [new Response(null, { status: 403 }), { private: true, full_name: "Team/Calc" }]) {
    await assert.rejects(read(first.next, payload), { kind: "permission" });
  }
  const second = await read(first.next, new Response(null, { status: 404 }));
  assert.equal(second.url.pathname, "/repos/team/calc");
  assert.ok(second.incomplete && !second.more);
  assert.deepEqual((second as ExplorePage).unavailable?.toSorted(), ["team/calc#7", "team/calc#8"]);
  assert.deepEqual(second.items, []);
  assert.deepEqual(second.cursor.known, { "team/calctools#7": "team/calctools#7" });
  const resumed = await read(second.next, gh());
  assert.match(resumed.url.searchParams.get("q")!, /too expensive/);
});

test("HN 暂时空正文二次复核，恢复则保留；连续不可见不撤回，下一组仍可轮查", async () => {
  const a = await read(source("hn"), hn([comment]));
  let next = a.next;
  for (let i = 0; i < 5; i++) next = (await read(next, hn())).next;
  const unavailable = { id: 17, story_id: 12, type: "comment", created_at: date, text: null };
  const first = await read(next, unavailable);
  assert.ok(first.more && !first.items.length);
  const restored = await read(first.next, { ...unavailable, text: "Restored example" });
  assert.equal(restored.items[0].text, "Restored example");
  assert.ok(!restored.items[0].withdrawn && !restored.more);
  const removed = await read(first.next, { ...unavailable, deleted: true });
  assert.equal(removed.items[0].withdrawn, true);
  for (const response of [unavailable, new Response(null, { status: 404 })]) {
    const second = await read(first.next, response);
    assert.deepEqual((second as ExplorePage).unavailable, ["17"]);
    assert.ok(!second.more && second.incomplete);
    assert.deepEqual(second.items, []);
    assert.deepEqual(second.cursor.known, { "17": "12" });
    const following = await read(second.next, hn());
    assert.equal(following.url.searchParams.get("query"), "too expensive");
  }
});

test("广域任务源不能设为供给专用，避免误锁共用同一原文的其他来源", () => {
  for (const [kind, target] of [
    ["network", "discover"],
    ["explore", "github"],
    ["explore", "hn"],
  ]) {
    const config = { kind, target, name: "行为探索" };
    assert.equal(checkedSource(config, false).supplyOnly, false);
    assert.throws(() => checkedSource({ ...config, supplyOnly: true }, false), /供给/);
  }
  assert.ok(
    checkedSource(
      { kind: "rss", target: "https://example.org/feed", name: "发布动态", authorized: true, supplyOnly: true },
      false,
    ).supplyOnly,
  );
});
