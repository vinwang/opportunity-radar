import assert from "node:assert/strict";
import test from "node:test";
import { checkedAddresses } from "../backend/collect-dns.ts";
import { fetchPublicText, validatePublicUrl } from "../backend/collect-net.ts";
import { checkedSource, limitScope } from "../backend/worker.ts";
import { validLink } from "../backend/schema.ts";

test("自定义来源的授权仅限公开内容，查询键与凭据不可进入链接", () => {
  const s = { kind: "rss", target: "https://www.example.org/feed", name: "示例", query: "" };
  assert.throws(() => checkedSource(s, false), /确认/);
  assert.equal(checkedSource({ ...s, authorized: true }, false).allowPublicDns, false);
  for (const site of [
    "https://x.com/i",
    "https://reddit.com/r/test",
    "https://t.me/s/test",
    "https://localhost/a",
    "https://127.0.0.1/feed",
    "https://abc.test/feed",
    "https://a:password@www.example.org/feed",
    "https://www.example.org:8000/data",
  ])
    assert.ok(validatePublicUrl(new URL(site)), site);
  for (const k of ["client_secret", "refresh_token", "api-token", "x-amz-signature", "cookie"]) {
    const url = "https://www.example.org/feed?" + k + "=x";
    assert.equal(validLink(url), false);
    assert.ok(validatePublicUrl(new URL(url)));
  }
  assert.ok(validLink("https://github.com/owner/repo/issues/1#issuecomment-42"));
  assert.equal(limitScope(s), limitScope({ kind: "json", target: "https://www.example.org/list" }));
  assert.notEqual(limitScope(s), limitScope({ kind: "rss", target: "https://second.example.org/list" }));
});
test("仅显式同意的测试网段可查公开 DNS；任何私网和混合地址必须停止", async () => {
  let lookups = 0;
  const query = async () => {
    lookups++;
    return ["1.1.1.1"];
  };
  for (const records of [
    ["127.0.0.1"],
    ["192.168.1.1"],
    ["198.18.1.1", "1.1.1.1"],
    ["3fff::1"],
    ["fc00::1"],
    ["169.254.169.254"],
  ]) {
    await assert.rejects(checkedAddresses("www.example.org", records, true, query));
  }
  await assert.rejects(checkedAddresses("www.example.org", ["198.18.1.1"], false, query));
  assert.equal(lookups, 0);
  assert.deepEqual(await checkedAddresses("www.example.org", ["198.18.1.1"], true, query), [{ address: "1.1.1.1", family: 4 }]);
  assert.equal(lookups, 1);
  await assert.rejects(checkedAddresses("www.example.org", ["198.18.1.1"], true, async () => ["1.1.1.1", "10.0.0.1"]));
});
test("公开来源不转发凭据或跟随跳转；验证墙不能误判空列表", async () => {
  const url = new URL("https://www.example.org/feed");
  const headers = (init?: RequestInit) => {
    assert.equal(init?.redirect, "manual");
    assert.equal(init?.credentials, "omit");
    const h = new Headers(init?.headers);
    for (const k of ["authorization", "x-goog-api-key", "cookie"]) assert.ok(!h.has(k));
  };
  for (const response of [
    new Response("", { status: 301, headers: { location: "https://www.example.org/final" } }),
    new Response("<title>Just a moment…</title>"),
  ]) {
    await assert.rejects(
      fetchPublicText(url, {
        youtubeKey: "not-a-real-key",
        fetcher: async (_, init) => {
          headers(init);
          return response;
        },
      }),
    );
  }
});
