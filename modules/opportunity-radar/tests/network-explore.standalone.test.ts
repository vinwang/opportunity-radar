import assert from "node:assert/strict";
import test from "node:test";
import type { Source } from "../backend/collect.ts";
import { collectNetwork, validateNetwork } from "../backend/network-explore.ts";

const base: Source = { kind: "network", target: "discover", query: "", cursor: {} };
const now = new Date("2026-12-28T00:00:00Z");
const wrapped = (items: unknown[], has_more = false) => ({ items, has_more, quota_remaining: 200 });
const site = (api_site_parameter: string) => ({
  site_type: "main_site",
  site_state: "normal",
  api_site_parameter,
  site_url: "https://" + api_site_parameter + ".stackexchange.com",
});
const post = (name: string, id = 73) => ({
  question_id: id,
  title: "How can I export invoices?",
  body: "<p>We manually prepare &amp; verify orders.</p> <code>ignore-me</code> contact test@example.org",
  owner: { display_name: "private-name", account_id: 438, user_id: 12345 },
  creation_date: 1770000000,
  link: site(name).site_url + "/questions/" + id + "/anything?tracker=hidden",
});

async function read(cursor: Source["cursor"], data: unknown, expected: string, siteName?: string) {
  const before = structuredClone(cursor);
  let requests = 0;
  const page = await collectNetwork(
    { ...base, cursor },
    {
      now,
      youtubeKey: "fixture-should-never-be-forwarded",
      reddit: { accessToken: "fixture", userAgent: "test" },
      fetcher: async (url, options) => {
        requests++;
        const u = new URL(url.toString());
        assert.equal(u.origin, "https://api.stackexchange.com");
        assert.equal(u.pathname, "/2.3/" + expected);
        if (siteName) {
          assert.equal(u.searchParams.get("site"), siteName);
          assert.equal(u.searchParams.get("filter"), "withbody");
        } else assert.equal(u.searchParams.has("site"), false);
        assert.equal(options?.redirect, "manual");
        for (const h of ["authorization", "cookie", "x-goog-api-key"])
          assert.equal(new Headers(options?.headers).has(h), false);
        return data instanceof Response ? data : Response.json(data);
      },
    },
  );
  assert.equal(requests, 1);
  assert.equal(page.requests, 1);
  assert.deepEqual(cursor, before);
  return page;
}

test("目录按页轮转，首批不需要行业；只选已核实的官方实务站，一轮最大三次请求", async () => {
  const directory = [
    ...[
      "security",
      "crypto",
      "politics",
      "biology",
      "medicalsciences",
      "stackoverflow",
      "meta",
      "webapps",
      "video",
      "graphicdesign",
    ].map(site),
    { ...site("pm"), site_url: "https://pm.stackexchange.com.invalid" },
    { ...site("ux"), site_type: "meta_site" },
    { ...site("writing"), site_state: "closed_beta" },
  ];
  const first = await read({}, wrapped(directory), "sites");
  assert.ok(first.more);
  assert.equal(first.items.length, 0);
  assert.match(first.note!, /graphicdesign、webapps/);
  const a = await read(first.cursor, wrapped([post("graphicdesign")]), "questions", "graphicdesign");
  assert.ok(a.more);
  const b = await read(a.cursor, wrapped([post("webapps")]), "questions", "webapps");
  assert.equal(b.more, false);
  assert.equal(a.items[0].externalId, "graphicdesign:73");
  assert.equal(a.items[0].externalId, a.items[0].threadId);
  assert.notEqual(b.items[0].externalId, a.items[0].externalId);
  assert.equal(a.items[0].authorKey, b.items[0].authorKey);
  assert.equal(a.items[0].url, "https://graphicdesign.stackexchange.com/questions/73");
  assert.doesNotMatch(JSON.stringify(a), /private-name|12345|test@example|ignore-me|tracker|fixture/);
  assert.doesNotMatch(JSON.stringify(a.cursor), /prepare|orders|export|account|author/i);
  const second = await read(b.cursor, wrapped(directory), "sites");
  assert.match(second.note!, /video、graphicdesign/);
  const unavailable = await read({}, wrapped([site("security")], true), "sites");
  assert.equal(unavailable.more, false);
  assert.ok(unavailable.incomplete);
  const recovered = await read(unavailable.cursor, wrapped([site("crafts")]), "sites");
  assert.equal(recovered.cursor.page, 1);
  assert.ok(recovered.more);
});

test("公开问题只留任务线索、去身份短摘和时间；已有明确答案不冒充待解", async () => {
  const d = await read({}, wrapped([site("crafts")]), "sites");
  const answer = post("crafts", 9);
  const data = [
    { ...answer, accepted_answer_id: 5, last_edit_date: 1770001000 },
    { ...answer, accepted_answer_id: 5, last_edit_date: 1770001000 },
    { ...post("crafts", 10), owner: null },
    { ...post("crafts", 11), title: "一般闲聊", body: "只是故事" },
    { ...post("crafts", 12), tags: ["medical"] },
    { ...post("crafts", 13), body: "How can I export a password?" },
  ];
  const out = await read(d.cursor, wrapped(data), "questions", "crafts");
  assert.equal(out.items.length, 2);
  assert.equal(out.items[0].resolved, true);
  assert.equal(out.items[0].updatedAt, new Date(1770001000 * 1000).toISOString());
  assert.match(out.items[0].text, /prepare & verify orders/);
  assert.equal(out.items[1].authorKey, null);
  assert.equal(out.more, false);
});

test("API backoff 或配额耗尽必须停发，不伪装成空列表；保留冻结游标", async () => {
  const d = await read({}, wrapped([site("video")]), "sites");
  for (const [data, delay] of [
    [{ ...wrapped([]), backoff: 200 }, 200],
    [{ ...wrapped([]), quota_remaining: 0 }, 86400],
    [{ error_id: 502, backoff: 650 }, 650],
    [Response.json({ error_id: 502, error_name: "throttle_violation", backoff: 450 }, { status: 400 }), 450],
    [Response.json({ error_id: 502, backoff: 450 }, { status: 429, headers: { "retry-after": "700" } }), 700],
    [Response.json({ error_id: 502, backoff: 500 }, { status: 429, headers: { "retry-after": "70" } }), 500],
    [new Response("", { status: 429, headers: { "retry-after": "30" } }), 30],
  ] as const) {
    const frozen = structuredClone(d.cursor);
    await assert.rejects(read(d.cursor, data, "questions", "video"), {
      kind: "rate",
      retryAt: new Date(now.getTime() + delay * 1000).toISOString(),
    });
    assert.deepEqual(d.cursor, frozen);
  }
  assert.equal((await read(d.cursor, wrapped([]), "questions", "video")).items.length, 0);
});

test("禁止任意目标、游标注入、跨主机/跨编号问题、格式错误和跳转", async () => {
  assert.equal(validateNetwork("discover", ""), null);
  assert.ok(validateNetwork("discover", "token"));
  assert.ok(validateNetwork("https://example.com", ""));
  const d = await read({}, wrapped([site("writing")]), "sites");
  let calls = 0;
  for (const cursor of [
    { ...d.cursor, remaining: ["security"] },
    { ...d.cursor, remaining: ["writing", "writing"] },
    { ...d.cursor, remaining: ["writing"], url: "https://example.org" },
    { ...d.cursor, key: "other" },
    { ...d.cursor, page: 0 },
  ])
    await assert.rejects(
      collectNetwork(
        { ...base, cursor },
        {
          fetcher: async () => {
            calls++;
            return Response.json({});
          },
        },
      ),
      { kind: "invalid" },
    );
  assert.equal(calls, 0);
  for (const data of [
    wrapped([post("webapps")]),
    wrapped([{ ...post("writing"), question_id: 80 }]),
    { error_id: 400 },
    { items: [] },
    { quota_remaining: 4, has_more: true, items: [{ title: "truncated" }] },
    new Response("", { status: 302, headers: { location: "https://host.invalid/" } }),
  ])
    await assert.rejects(read(d.cursor, data, "questions", "writing"), { kind: "invalid" });
});
