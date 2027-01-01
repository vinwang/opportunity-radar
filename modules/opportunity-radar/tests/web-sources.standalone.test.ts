import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { isScraplingReady, hasOldForumFooter } from "../backend/web-sources.ts";
import { collectPage, validateSource, type Source } from "../backend/collect.ts";

const target = "https://example.org/updates/feed";
const html = { item: "article.product_pod", title: "h3 a", url: "h3 a", text: ".price_color", date: "time" };
const source = (kind: Source["kind"], query = ""): Source => ({ kind, target, query, cursor: {} });
const hasPython = existsSync(new URL("../../../.data/opportunity-radar/python/bin/python3", import.meta.url));

async function read(s: Source, body: string) {
  let requests = 0;
  const page = await collectPage(s, {
    youtubeKey: "never-forward",
    fetcher: async (input, opts) => {
      assert.equal(input.toString(), s.target);
      assert.equal(opts?.redirect, "manual");
      const headers = new Headers(opts?.headers);
      for (const name of ["x-goog-api-key", "authorization", "cookie"]) assert.equal(headers.has(name), false);
      requests++;
      return new Response(body);
    },
  });
  assert.equal(requests, 1);
  assert.equal(page.requests, 1);
  assert.equal(page.more, false);
  return page.items;
}

test("web sources reject unsafe URLs, mapping paths and CSS expressions before fetching", async () => {
  for (const url of [
    "http://example.org/",
    "https://127.0.0.1/",
    "https://a:b@example.org/",
    "https://example.org/?api_key=test",
  ])
    assert.ok(validateSource("rss", url, ""));
  for (const q of ["{", '{"items":"__proto__.list"}', '{"url":"constructor.name"}', '{"headers":{"x":"y"}}'])
    assert.ok(validateSource("json", target, q));
  for (const item of [":has(a)", "//item", "script|a", "a[attr=secret]", "a + a", "div > > span", "div *", ""]) {
    const config = JSON.stringify({ ...html, item });
    assert.ok(validateSource("html", target, config));
  }
  let hit = false;
  await assert.rejects(
    collectPage(source("html", "{}"), {
      fetcher: async () => {
        hit = true;
        return new Response("");
      },
    }),
  );
  assert.equal(hit, false);
});

test("RSS and Atom: relative paths, alternate link selection, bounded excerpts, unknown publication and stable GUID", async () => {
  const feed = `<rss version="2.0"><channel>
    <item><title>Hello &amp; world</title><link>../one</link><guid>123</guid>
    <pubDate>Tue, 01 Dec 2026 13:00:00 GMT</pubDate><author>private-byline</author>
    <description><![CDATA[<script>never-execute()</script><p>First <a href='/bad'>entry</a></p>]]></description></item>
    </channel></rss>`;
  const [first] = await read(source("rss"), feed);
  assert.equal(first.title, "Hello & world");
  assert.equal(first.url, "https://example.org/one");
  assert.equal(first.text, "First entry");
  assert.equal(first.publishedAt, "2026-12-01T13:00:00.000Z");
  assert.ok(first.authorKey && !first.authorKey.includes("private-byline"));
  assert.equal((await read(source("rss", "first"), feed.replace("../one", "../two")))[0].externalId, first.externalId);
  assert.deepEqual(await read(source("rss", "unmatched"), feed), []);
  const [post] = await read(
    source("rss"),
    `<feed xml:base="https://example.org/news/"><entry>
    <id>abc</id><title>News</title><link rel="self" href="/api"/><link rel="alternate" href="new"/>
    <updated>2026-12-01T11:30:00Z</updated><summary>Details</summary>
    </entry></feed>`,
  );
  assert.equal(post.url, "https://example.org/news/new");
  assert.equal(post.publishedAt, null);
  assert.equal(post.updatedAt, "2026-12-01T11:30:00.000Z");
});
test("invalid XML or a non-empty feed with no usable entries is not successful zero demand", async () => {
  for (const body of [
    "<html>login</html>",
    "<!DOCTYPE foo><rss><channel><title>x</title></channel></rss>",
    "<rss><channel><item><title>x</title></item></channel></rss>",
    "<rss><channel>",
  ]) {
    await assert.rejects(read(source("rss"), body), { kind: "invalid" });
  }
});

test("JSON maps nested arrays, same-origin comments keep individual identities without leaking author identifiers", async () => {
  const s = source(
    "json",
    JSON.stringify({
      items: "data.list",
      thread: "topic",
      title: "name",
      date: "created",
      author: "member.id",
      keyword: "tool",
    }),
  );
  const row = {
    topic: "p1",
    id: 111,
    name: "A Tool",
    url: "/thread#one",
    created: 1790467200,
    member: { id: 199833 },
    text: "<b>Please</b> help",
  };
  const items = await read(s, JSON.stringify({ data: { list: [row, { ...row, id: 112, url: "/thread#two" }, row] } }));
  assert.equal(items.length, 2);
  assert.equal(items[0].type, "comment");
  assert.notEqual(items[0].externalId, items[1].externalId);
  assert.equal(items[0].threadId, items[1].threadId);
  assert.equal(items[0].publishedAt, "2026-09-27T00:00:00.000Z");
  assert.equal(items[0].text, "Please help");
  assert.ok(items[0].authorKey && items[0].authorKey !== "199833");
  assert.equal(items[0].url, "https://example.org/thread#one");
  assert.deepEqual(await read(source("json"), "[]"), []);
  const [plain] = await read(source("json"), '[{"title":"A","url":"/abc","publishedAt":"invalid"}]');
  assert.equal(plain.publishedAt, null);
  for (const body of [
    "{}",
    "not-json",
    '[{"title":"login","url":"https://others.example.org/path"}]',
    '[{"title":"x","url":"https://example.org/a?token=hidden"}]',
  ])
    await assert.rejects(read(source("json"), body), { kind: "invalid" });
});

test("同站不同目录共享身份，改价保留原生 ID，不把编辑时间冒充发布时间", async () => {
  const q = source("json", JSON.stringify({ price: "price", updated: "modified" }));
  const row = { title: "Starter", url: "/pricing", id: "starter", price: "$12", modified: "2026-09-01T03:05:00Z" };
  const [offer] = await read(q, JSON.stringify([row]));
  const [newer] = await read(
    { ...q, target: "https://example.org/offers" },
    JSON.stringify([{ ...row, price: "$15", modified: "2026-12-26T01:00:00Z" }]),
  );
  assert.equal(newer.externalId, offer.externalId);
  assert.equal(newer.updatedAt, "2026-12-26T01:00:00.000Z");
  assert.equal(newer.publishedAt, null);
  assert.equal(newer.text, "价格：$15");
  assert.equal(newer.kind, "supply");
  const [decimal] = await read(q, JSON.stringify([{ ...row, price: 12.95 }]));
  assert.equal(decimal.text, "价格：12.95");
  const [free] = await read(q, JSON.stringify([{ ...row, price: 0 }]));
  assert.equal(free.text, "价格：0");
  await assert.rejects(read(q, JSON.stringify([{ ...row, price: null }])), /价格字段/);
  await assert.rejects(read(q, JSON.stringify([row, { ...row, url: "/another" }])), /不同原文/);
});

test("同页评论锚点不合并评论，父页仍只算一个讨论", async () => {
  const rows = await read(
    source("json"),
    JSON.stringify([
      { title: "甲", url: "/topic#1" },
      { title: "乙", url: "/topic#2" },
    ]),
  );
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].externalId, rows[1].externalId);
  assert.equal(rows[0].threadId, rows[1].threadId);
});

test("HTML 单产品页 @page 不要求自链接，读错多个条目时停止", { skip: !hasPython }, async () => {
  const cfg = source(
    "html",
    JSON.stringify({ item: "article", title: "h1", url: "@page", price: ".cost", updated: "time" }),
  );
  const page = `<article><h1>Trial</h1><b class="cost">19.95<noscript>ignore</noscript></b>
     <time datetime="2026-10-31T16:30:00Z">yesterday</time></article>`;
  const [first] = await read(cfg, page);
  assert.equal(first.url, target);
  assert.equal(first.text, "价格：19.95");
  assert.equal(first.kind, "supply");
  assert.equal(first.updatedAt, "2026-10-31T16:30:00.000Z");
  const [second] = await read(cfg, page.replace("19.95", "12.00"));
  assert.equal(second.externalId, first.externalId);
  assert.equal(second.text, "价格：12.00");
  await assert.rejects(read(cfg, page + page), /恰好匹配一条/);
});

test(
  "HTML uses the real local Scrapling parser without extra requests or script content",
  { skip: !hasPython },
  async () => {
    assert.equal(isScraplingReady(), true);
    const s = source("html", JSON.stringify(html));
    const page = `<html><body>
   <article class="product_pod" id="one"><h3><a href="../book" title="Long title">Short</a></h3>
    <p class="price_color">$19<script>secret</script> monthly</p>
    <time datetime="2026-12-01T09:00:00+08:00">today</time></article>
   <article class="product_pod"><h3><a href="https://other.example.org/book">not allowed</a></h3></article>
  </body></html>`;
    const items = await read(s, page);
    assert.equal(items.length, 1);
    const pricing = source("html", JSON.stringify({ ...html, text: undefined, price: ".price_color" }));
    const [offer] = await read(pricing, page);
    assert.equal(offer.kind, "supply");
    assert.equal(offer.text, "价格：$19 monthly");
    const [revised] = await read(
      { ...pricing, target: "https://example.org/category" },
      page.replace("$19", "$29").replace("../book", "/book"),
    );
    assert.equal(revised.externalId, offer.externalId);
    assert.equal(revised.text, "价格：$29 monthly");
    assert.equal(items[0].url, "https://example.org/book");
    assert.equal(items[0].title, "Long title");
    assert.equal(items[0].text, "$19 monthly");
    assert.equal(items[0].publishedAt, "2026-12-01T01:00:00.000Z");
    await assert.rejects(read(s, "<html><p>updated markup</p></html>"), { kind: "invalid" });
    await assert.rejects(read(s, "<title>Just a moment...</title>"), { kind: "permission" });
  },
);
test("missing Scrapling is reported before requesting any remote page", { skip: hasPython }, async () => {
  let hits = 0;
  await assert.rejects(
    collectPage(source("html", JSON.stringify(html)), {
      fetcher: async () => {
        hits++;
        return new Response("");
      },
    }),
    /Scrapling/,
  );
  assert.equal(hits, 0);
});

test("Discourse 只忽略尾部结构和当前永久链接都匹配的计数，文章正文和外部引用必须保留", async () => {
  const url = "https://example.org/t/sample/715";
  const footer = '<p><small>4 posts - 3 participants</small></p> <p><a href="' + url + '">Read full topic</a></p>';
  const rss = async (raw: string, href = url) =>
    (
      await read(
        source("rss"),
        "<rss><channel><item><title>topic</title><link>" +
          href +
          "</link><description><![CDATA[" +
          raw +
          "]]></description></item></channel></rss>",
      )
    )[0];
  const cleaned = await rss("<p>a meaningful opener</p>" + footer);
  assert.equal(cleaned.text, "a meaningful opener");
  assert.equal(cleaned.discourseFooter, "after-text");
  const imageOnly = await rss('<p><img alt="sample"></p>' + footer);
  assert.equal(imageOnly.text, "topic");
  assert.equal(imageOnly.discourseFooter, "only");
  assert.equal(hasOldForumFooter("3 posts - 2 participants Read full topic", ""), true);
  assert.equal(hasOldForumFooter("This is a message 3 posts - 2 participants Read full topic", ""), false);
  for (const row of [
    await rss("a meaningful opener " + footer + "<p>more details</p>"),
    await rss("a meaningful opener " + footer.replace("715", "716")),
    await rss("a meaningful opener 4 posts - 3 participants Read full topic"),
    await rss("a meaningful opener " + footer, "https://example.org/about"),
    await rss(
      "a meaningful opener " + footer.replaceAll("example.org", "secondary.org"),
      "https://secondary.org/t/sample/715",
    ),
  ]) {
    assert.match(row.text, /4 posts - 3 participants/);
    assert.ok(!row.discourseFooter);
  }
  assert.ok(hasOldForumFooter("a meaningful opener 1 post - 1 participant Read full topic", cleaned.text));
  assert.ok(hasOldForumFooter("a".repeat(464) + " 5 posts - 3 participants Read full…", "a".repeat(464)));
  assert.ok(hasOldForumFooter("a".repeat(480) + " 3 posts - 2 partic…", "a".repeat(480)));
  assert.equal(hasOldForumFooter("a".repeat(498) + "…", "a".repeat(498)), false);
  assert.equal(hasOldForumFooter("A 2 posts - 3 participants Read full topic and more", "A"), false);
});

test("广域整流有不同生活与实务场景原文，不要求预设任务词；原筛选、供给和许可不变",async()=>{
  const {checkedSource}=await import("../backend/worker.ts");
  const {sourceGroup,discoveryPresets}=await import("../schedule.ts");
  const body=`<rss><channel>
    <item><guid>a</guid><title>Wood finishing question</title><link>https://example.org/a</link><description>How do I keep this surface smooth?</description></item>
    <item><guid>b</guid><title>Local shop inventory</title><link>https://example.org/b</link><description>We count items each week by hand.</description></item>
    <item><guid>c</guid><title>Our product release</title><link>https://example.org/c</link><description>New version is available.</description></item>
  </channel></rss>`;
  const full=await read(source("rss"),body);
  assert.equal(full.length,3);
  assert.equal((await read(source("rss","inventory"),body)).length,1);
  const base={kind:"rss",target,name:"合成整流",authorized:true,broadIntake:true};
  const checked=checkedSource(base,false);
  assert.equal(checked.broadIntake,true);
  assert.throws(()=>checkedSource({...base,authorized:false},false),/许可|确认/);
  assert.throws(()=>checkedSource({...base,query:"inventory"},false),/整流/);
  assert.throws(()=>checkedSource({...base,supplyOnly:true},false),/整流/);
  assert.equal(sourceGroup({...checked,id:1} as never),"broad");
  assert.equal(sourceGroup({...checked,broadIntake:false,id:1} as never),"targeted");
  assert.ok(discoveryPresets.filter(p=>p.whole).length>=5);
});

test("市场背景源仅显式获准的 RSS/JSON，独立于原生需求；同标题只作背景候选归并",async()=>{
  const {checkedSource}=await import("../backend/worker.ts");
  const {contextTitleKey}=await import("../backend/market-context.ts");
  const {contextPresets}=await import("../schedule.ts");
  const base={kind:"rss",target,name:"market context",authorized:true,marketContext:true,supplyOnly:true};
  assert.equal(checkedSource(base,false).marketContext,true);
  for(const invalid of [{...base,supplyOnly:false},{...base,broadIntake:true},{...base,authorized:false}]){
    assert.throws(()=>checkedSource(invalid,false));
  }
  assert.equal(checkedSource({...base,marketContext:false},false).marketContext,false);
  assert.equal(contextTitleKey("Major economic POLICY update"),contextTitleKey("Major economic policy update!"));
  assert.equal(contextTitleKey("短讯"),null);
  assert.ok(contextPresets.length>=6);
  assert.ok(contextPresets.some(p=>!p.target));
});
