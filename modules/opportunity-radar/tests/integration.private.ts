import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { privateApi } from "../api/server.ts";
import { connect, dashboard, initialize, REQUEST_LIMIT } from "../backend/store.ts";
import { addSource, recover, runNext, setSource, startTrial, type Collectors } from "../backend/worker.ts";
import { xInbox } from "../backend/x-feed.ts";
import { isScraplingReady } from "../backend/web-sources.ts";
import { startDb, stopDb } from "../scripts/db.ts";
import type { Dashboard } from "../types.ts";

async function isolated(t: TestContext) {
  const base = resolve(import.meta.dirname, "../../../.data/opportunity-radar");
  mkdirSync(base, { mode: 0o700, recursive: true });
  assert.equal(realpathSync.native(base), base);
  const dir = mkdtempSync(join(base, "db-check-"));
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  cleanup.defer(async () => {
    if (existsSync(join(dir, "pgdata", "PG_VERSION"))) await stopDb(dir);
    assert.ok(!existsSync(join(dir, "pgdata", "postmaster.pid")));
    rmSync(dir, { recursive: true });
  });
  await startDb(dir);
  const db = connect(dir);
  cleanup.defer(() => db.end({ timeout: 3 }));
  return { db, dir, cleanup };
}

test("PG17 启动跨整秒时识别自身，拒绝更大偏差以及不同进程的套接字锁", async (t) => {
  const { db, dir } = await isolated(t);
  const [row] = await db`select floor(extract(epoch from pg_postmaster_start_time()))::int as stamp`;
  const pid = join(dir, "pgdata/postmaster.pid"),
    lock = join(dir, "pg_socket/.s.PGSQL.55492.lock");
  const read = fs.readFileSync;
  let delta = -1,
    other = false;
  t.mock.method(fs, "readFileSync", (file: string, ...args: any[]) => {
    const content = read(file, ...args);
    if (file !== pid && file !== lock) return content;
    const lines = content.toString().split("\n");
    lines[2] = String(row.stamp + delta);
    if (other && file === lock) lines[0] = String(Number(lines[0]) + 1);
    return lines.join("\n");
  });
  syncBuiltinESMExports();
  try {
    await startDb(dir);
    for (const change of [-2, 1]) {
      delta = change;
      await assert.rejects(startDb(dir), /运行目录不符/);
    }
    delta = 0;
    other = true;
    await assert.rejects(startDb(dir), /实例与运行目录不符/);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.equal((await db`select 1 as n`)[0].n, 1);
});

test("upgrading an existing private library preserves progress, reviews and linked decisions exactly once", async (t) => {
  const { db } = await isolated(t);
  await db.unsafe(readFileSync(new URL("../db/0001_radar.sql", import.meta.url), "utf8")).simple();
  const [source] = await db`insert into radar.sources(name,kind,target,cursor,checkpoint,last_success)
    values('旧订阅','hn','captions','{"page":4}',true,now()) returning id`;
  const [card] =
    await db`insert into radar.cards(title,buyer,problem,alternative,gap,channel,next_step,stop_rule,decision,rationale,ratings)
    values('已有线索','团队','重复','手工','耗时','社区','询问','无损失','watch','待核','{"fit":1}') returning id`;
  const [proof] =
    await db`insert into radar.evidence(platform,external_id,thread_id,type,url,title,body,historical,kind,level,reason,proof_for,confirmed,author_key)
    values('hn','42','1','comment','https://example.org/t#42','历史','原摘要',true,'pain',2,'已核实询价',${card.id},true,'legacy-author') returning id`;
  await db`insert into radar.links values(${card.id},${proof.id})`;
  await db`insert into radar.origins values(${source.id},${proof.id})`;
  await db`insert into radar.decisions(card_id,decision,note,score,unknown,level,snapshot)
    values(${card.id},'watch','首次记录',10,90,2,'{"version":1}')`;
  const snapshot =
    () => db`select s.cursor, s.checkpoint, s.last_success, e.external_id, e.body, e.confirmed, e.proof_for, e.level, to_jsonb(c) as card,
    to_jsonb(d) as decision from radar.sources s join radar.origins o on o.source_id=s.id
    join radar.evidence e on e.id=o.evidence_id join radar.links l on l.evidence_id=e.id
    join radar.cards c on c.id=l.card_id join radar.decisions d on d.card_id=c.id where s.id=${source.id}`;
  const original = await snapshot();
  assert.equal(original.length, 1);
  await initialize(db);
  await initialize(db);
  assert.deepEqual(
    [...(await snapshot())],
    original.map((row) => ({ ...row, card: { ...row.card, product_key: null } })),
  );
  const [migrated] = await db`select s.supply_only, s.allow_public_dns, s.approved_at,
    (select count(*)::int from radar.activity where event='complete' and source_id=s.id and occurred_at=s.last_success) as events
    from radar.sources s where id=${source.id}`;
  assert.deepEqual({ ...migrated }, { supplyOnly: false, allowPublicDns: false, approvedAt: null, events: 1 });
  const [origin] = await db`select first_seen_at from radar.origins where source_id=${source.id}`;
  assert.equal(origin.firstSeenAt, null);
  assert.equal((await db`select id from radar.source_runs`).length, 0);
  const quality = (await dashboard(db, false)).sourceQuality!.periods[0].sources.find((s) => s.sourceId === source.id)!;
  assert.equal(quality.legacyComplete, 1);
  assert.equal(quality.completeRate, null);
  assert.equal(quality.evidence?.undatedAssociations, 1);
  // 已部署 0013/0014 的专用库可能没有质量元数据。新迁移修注释而不改原关联和批次。
  await db`insert into radar.source_runs(source_id,started_at,finished_at,outcome)
    values(${source.id},now(),now(),'partial')`;
  const before = await db`select id,source_id,started_at,finished_at,outcome from radar.source_runs order by id`;
  await db`comment on table radar.source_runs is null`;
  await db`comment on column radar.source_runs.outcome is null`;
  await db`comment on column radar.origins.first_seen_at is null`;
  await initialize(db);
  await initialize(db);
  assert.deepEqual([...(await db`select id,source_id,started_at,finished_at,outcome from radar.source_runs order by id`)], [...before]);
  const [preserved] = await db`select first_seen_at from radar.origins where source_id=${source.id}`;
  assert.equal(preserved.firstSeenAt, null);
  const comments = await db`select obj_description('radar.source_runs'::regclass,'pg_class') as note
    union all select col_description(attrelid,attnum) from pg_attribute
    where attrelid='radar.source_runs'::regclass and attnum>0 and not attisdropped
    union all select col_description(attrelid,attnum) from pg_attribute
    where attrelid='radar.origins'::regclass and attname='first_seen_at'`;
  assert.equal(comments.length, 7);
  assert.ok(comments.every((r) => /[\u4e00-\u9fff]/.test(r.note)));
  const baselines = await db`select baseline,kind,occurred_at,acknowledged_at from radar.opportunity_events where card_id=${card.id}`;
  assert.equal(baselines.length,4);
  assert.ok(baselines.every((r) => r.baseline && r.occurredAt == null && r.acknowledgedAt == null));
  assert.deepEqual((await dashboard(db,false)).cards.find((c) => c.id === card.id)?.progress?.events,[]);
  // An unchanged semantic fact reviewed again after original content revision
  // does not reconstruct a pre-upgrade reminder.
  const { review } = await import("../backend/store.ts");
  await db`update radar.evidence set confirmed=false,proof_for=null,revision=revision+1 where id=${proof.id}`;
  const [revised] = await db`select revision from radar.evidence where id=${proof.id}`;
  await db.begin((tx) => review(tx,proof.id,{revision:revised.revision,kind:"pain",level:2,cost:false,reason:"核对同一旧询价",
    group:null,confirmed:true,proofFor:card.id,resolved:false}));
  assert.equal((await db`select event_key from radar.opportunity_events where not baseline and card_id=${card.id}`).length,0);
});

test("48-hour manual source trial · isolated schedule, expiry, recovery and API request limits", async (t) => {
  const { db, dir, cleanup } = await isolated(t);
  await initialize(db);
  let sends = 0;
  const clients = {
    youtubeKey: randomUUID(),
    fetcher: async () => {
      sends++;
      return Response.json({ items: [] });
    },
  };
  const access = randomUUID();
  const app = privateApi(db, { port: 3071, build: dir, access, clients, youtube: true, workerOk: () => true });
  cleanup.defer(() => app.close());
  let authorization = "";
  const host = "127.0.0.1:3071";
  const post = (url: string, payload: object) =>
    app.inject({
      method: "POST",
      url,
      headers: { host, authorization, origin: "http://" + host, "x-radar": "1", "content-type": "application/json" },
      payload,
    });
  const trial = (ids: number[]) => post("/api/sources/trial", { ids });
  const current = async (id: number) => (await dashboard(db, true)).sources.find((s) => s.id === id)!;
  const feed = (name: string) =>
    addSource(db, { name, kind: "json", target: "https://example.org/" + name, authorized: true }, false);
  const hour = 3_600_000;
  const dt = (s: string | null | undefined) => Date.parse(s ?? "");
  const within = (s: string | null | undefined, hours: number) =>
    assert.ok(Math.abs(dt(s) - Date.now() - hours * hour) < 3000);

  assert.equal((await trial([1])).statusCode, 401);
  authorization = "Bearer " + (await post("/api/login", { access })).json().session;
  await t.test("only permitted manual subscriptions; duplicate activation cannot move the expiry", async () => {
    const id = await feed("trial");
    const recurring = await feed("regular");
    await setSource(db, recurring, "configure", 24);
    assert.equal((await trial([])).statusCode, 400);
    const [legacy] = await db`insert into radar.sources(kind, name, target)
      values ('redditfeed', '尚未批准', 'r/saas/new') returning id`;
    assert.equal((await trial([id, legacy.id])).statusCode, 409);
    await setSource(db, legacy.id, "archive");
    assert.equal((await trial([legacy.id])).statusCode, 409);
    const manual = (await dashboard(db, false)).sources.find((s) => s.kind === "manual")!;
    assert.equal((await trial([manual.id])).statusCode, 409);
    assert.equal((await trial([id, recurring])).statusCode, 409);
    assert.equal((await current(id)).trialEndsAt, null);
    const started = await trial([id]);
    assert.equal(started.statusCode, 200, started.body);
    const { endsAt, count } = started.json();
    assert.equal(count, 1);
    within(endsAt, 48);
    assert.equal((await trial([id])).statusCode, 409);
    const other = await feed("parallel");
    assert.equal((await trial([other])).statusCode, 409);
    assert.equal((await current(other)).trialEndsAt, null);
    assert.equal((await current(id)).trialEndsAt, endsAt);
    assert.equal(sends, 0);
    const work = {
      fetcher: async () => {
        sends++;
        return Response.json([{ id: "fixed", title: "复核", text: "原始证据", url: "/proof" }]);
      },
    };
    assert.ok(await runNext(db, work));
    const first = await current(id);
    assert.equal(first.intervalHours, 0);
    assert.equal(first.trialFirstAt, first.lastSuccess);
    const entry = (await dashboard(db, true)).evidence.find((e) => e.sourceId === id)!;
    assert.equal(entry.firstSourceId, id);
    assert.equal(first.trialRuns, 1);
    assert.equal(first.total, 1);
    const quality = (await dashboard(db, false)).sourceQuality!.periods[0].sources.find((s) => s.sourceId === id)!;
    assert.equal(quality.complete, 1);
    assert.equal(quality.finishedRuns, 1);
    assert.equal(quality.legacyComplete, 0);
    assert.equal(quality.evidence?.firstCollected, 1);
    assert.equal(quality.evidence?.historical, 1);
    assert.equal(quality.requestReservations, 1);
    within(first.nextAt, 6);
    assert.equal(await runNext(db, work), false);
    assert.equal(sends, 1);
    await db`update radar.sources set state='running',next_at=null where id=${id}`;
    await db`insert into radar.source_runs(source_id,started_at) values(${id},now())`;
    await db`insert into radar.requests(source_id) values (${id})`;
    await recover(db);
    const interruptedQuality = (await dashboard(db, false)).sourceQuality!.periods[0].sources.find((s) => s.sourceId === id)!;
    assert.equal(interruptedQuality.interrupted, 1);
    assert.equal(interruptedQuality.completeRate, .5);
    assert.equal(interruptedQuality.uncertainRequests, 1);
    const resumed = await current(id);
    assert.equal(resumed.trialEndsAt, endsAt);
    assert.ok(resumed.checkpoint && resumed.state === "partial");
    assert.ok(await runNext(db, work));
    assert.equal(sends, 2);
    assert.equal((await current(id)).lastNew, 0);
    assert.equal((await current(id)).trialFirstAt, first.trialFirstAt);
    assert.equal((await current(id)).trialRuns, 2);
    const [attempt] =
      await db`select count(*)::int n from radar.requests where outcome='interrupted' and source_id=${id}`;
    assert.equal(attempt.n, 1);
    await db`update radar.sources set trial_ends_at=now()-interval '1 minute',next_at=now()-interval '2 minutes' where id=${id}`;
    await recover(db);
    assert.equal(await runNext(db, work), false);
    assert.equal(sends, 2);
    assert.equal((await current(id)).nextAt, null);
    assert.equal((await current(id)).total, 1);
  });

  await t.test("a queued request expiring offline is not sent or allowed to block the next manual action", async () => {
    const id = await feed("expired-queue");
    await startTrial(db, [id]);
    await setSource(db, id, "sync");
    await db`update radar.sources set trial_ends_at=now()-interval '1 second' where id=${id}`;
    const before = sends;
    await recover(db);
    assert.equal(await runNext(db, clients), false);
    assert.equal(sends, before);
    await setSource(db, id, "sync");
    assert.equal((await current(id)).trialEndsAt, null);
    await setSource(db, id, "pause");

    // A frequency change must not accidentally dispatch a stale queued job either.
    await startTrial(db, [id]);
    await setSource(db, id, "sync");
    await db`update radar.sources set trial_ends_at=now()-interval '1 second' where id=${id}`;
    await setSource(db, id, "configure", 0);
    assert.equal(await runNext(db, clients), false);
    assert.equal(sends, before);
  });

  await t.test("pausing or changing frequency exits trial mode", async () => {
    const [a, b] = [await feed("pause"), await feed("configure")];
    assert.equal((await startTrial(db, [a, b])).count, 2);
    await setSource(db, a, "pause");
    await setSource(db, b, "configure", 12);
    const paused = await current(a),
      configured = await current(b);
    assert.ok(!paused.enabled && !paused.trialEndsAt && !paused.nextAt);
    assert.equal(configured.trialEndsAt, null);
    assert.equal(configured.intervalHours, 12);
    within(configured.nextAt, 12);
    await setSource(db, b, "pause");
    assert.equal(await runNext(db, clients), false);
  });

  await t.test("a page finishing at expiry commits safely but cannot start its next request", async (tt) => {
    const id = await addSource(db, { kind: "github", target: "example/test#7", name: "分页" }, false);
    const { endsAt } = await startTrial(db, [id]);
    const stamp = new Date().toISOString();
    let calls = 0;
    const original = Date.now;
    let offset = 0;
    const clock = tt.mock.method(Date, "now", () => original() + offset);
    try {
      assert.ok(
        await runNext(db, {
          fetcher: async () => {
            calls++;
            offset = dt(endsAt) - original() + 1;
            return Response.json({
              number: 7,
              body: "测试",
              title: "测试",
              comments: 1,
              state: "open",
              created_at: stamp,
              updated_at: stamp,
              user: { id: 31 },
            });
          },
        }),
      );
    } finally {
      clock.mock.restore();
    }
    assert.equal(calls, 1);
    const last = await current(id);
    assert.ok(last.checkpoint && last.state === "partial" && !last.nextAt);
    assert.equal(last.total, 1);
    assert.equal(last.requests, 1);
    await setSource(db, id, "pause");
  });

  await t.test("an expiry while awaiting the reservation cannot dispatch a request", async (tt) => {
    const id = await feed("closing");
    const { endsAt } = await startTrial(db, [id]);
    const before = sends;
    const time = Date.now();
    let calls = 0;
    const clock = tt.mock.method(Date, "now", () => (++calls === 1 ? time : Date.parse(endsAt) + 1));
    try {
      assert.ok(await runNext(db, clients));
    } finally {
      clock.mock.restore();
    }
    assert.equal(sends, before);
    const [slot] = await db`select outcome from radar.requests where source_id=${id}`;
    assert.equal(slot?.outcome, "not_sent");
    await setSource(db, id, "pause");
  });

  await t.test("preview consumes the credential's last free request, blocking the worker before sending", async () => {
    const source = { name: "测试视频", kind: "youtube", target: "abcdefghijk", authorized: true };
    const id = await addSource(db, source, true);
    await db`insert into radar.credential_budget(platform,day,used)
      values('youtube',(now() at time zone 'Asia/Shanghai')::date,${REQUEST_LIMIT - 1})`;
    const before = sends;
    const preview = await post("/api/sources/preview", source);
    assert.equal(preview.statusCode, 200, preview.body);
    assert.equal(sends, before + 1);
    await setSource(db, id, "sync");
    assert.ok(await runNext(db, clients));
    assert.equal((await current(id)).state, "limited");
    assert.equal((await current(id)).requests, 0);
    assert.equal((await post("/api/sources/preview", source)).statusCode, 429);
    await assert.rejects(setSource(db, id, "sync"), { status: 429 });
    assert.equal(sends, before + 1);
  });
});

test("feedback sources · private PG with mock HTTP and an isolated X inbox", async (t) => {
  const { db, dir } = await isolated(t);
  await initialize(db);
  const stamp = "2026-09-01T10:00:00.000Z";
  const epoch = Date.parse(stamp) / 1000;
  const subscribe = (kind: string, target: string, query = "") =>
    addSource(db, { kind, target, query, name: kind, authorized: true }, false, true);
  const clients: Collectors = {
    readX: xInbox(dir),
    redditApp: { clientId: "mock-app", clientSecret: randomUUID(), userAgent: "desktop:org.test:v1 (by /u/local)" },
  };
  async function sync(id: number, ...responses: Response[]) {
    await setSource(db, id, "sync");
    const hosts: string[] = [];
    const expected = responses.length;
    const fetcher: typeof fetch = async (url) => {
      hosts.push(new URL(String(url)).hostname);
      return responses.shift() ?? new Response(null, { status: 500 });
    };
    assert.ok(await runNext(db, { ...clients, fetcher }));
    assert.equal(hosts.length, expected);
    const view = await dashboard(db, false);
    const source = view.sources.find((s) => s.id === id)!;
    const rows = view.evidence.filter((e) => e.sourceIds?.includes(id));
    return { source, rows, hosts };
  }

  await t.test("restricted sources require opt-in even when a client is configured", async () => {
    for (const [kind, target] of [
      ["x", "sample.json"],
      ["redditfeed", "r/saas/comments"],
      ["reddit", "r/saas/comments"],
      ["youtube", "abcdefghijk"],
    ]) {
      await assert.rejects(addSource(db, { kind, name: kind, target }, true, true), /确认|授权|许可/);
    }
    assert.ok((await dashboard(db, false)).sources.every((s) => s.kind === "manual"));
  });

  await t.test("HN links cannot create a second buyer; deleting the comment clears the referenced URL", async () => {
    const hn = await subscribe("hn", "captions");
    const links = await subscribe("hnlinks", "x");
    const body = 'captions <a href="https://x.com/example/status/1234?ref=tracking">example</a>';
    const hit = { objectID: "301", story_id: 99, created_at: stamp, author: "reader", comment_text: body };
    const search = () => Response.json({ nbHits: 1, hits: [hit] });
    const first = await sync(hn, search());
    assert.equal(first.source.state, "ok", first.source.message);
    const shared = await sync(links, search(), Response.json({ id: 301, time: epoch, by: "reader", text: body }));
    assert.equal(shared.source.state, "ok", shared.source.message);
    assert.equal(shared.rows.length, 1);
    const [e] = shared.rows;
    assert.equal(e.id, first.rows[0].id);
    assert.equal(e.platform, "hn");
    assert.deepEqual(e.sourceIds, [hn, links]);
    assert.deepEqual(e.mentionedUrls, ["https://x.com/i/status/1234"]);
    assert.deepEqual(shared.hosts, ["hn.algolia.com", "hacker-news.firebaseio.com"]);
    const changed = await sync(
      links,
      Response.json({ nbHits: 0, hits: [] }),
      Response.json({ id: 301, time: epoch, by: "reader", text: "captions without links" }),
    );
    assert.equal(changed.source.state, "ok");
    assert.equal(changed.rows.length, 0);
    const remaining = (await dashboard(db, false)).evidence.find((item) => item.id === e.id)!;
    assert.deepEqual(remaining.sourceIds, [hn]);
    assert.deepEqual(remaining.mentionedUrls, []);
    assert.equal(remaining.text, "captions without links");
    const gone = await sync(hn, Response.json({ nbHits: 0, hits: [] }), Response.json({ id: 301, deleted: true }));
    assert.equal(gone.source.state, "ok");
    assert.equal(gone.rows.length, 0);
    const [record] = await db`select withdrawn, mentioned_urls, body from radar.evidence where id=${e.id}`;
    assert.ok(record.withdrawn && record.body === "");
    assert.deepEqual(record.mentionedUrls, []);
  });

  await t.test("Atom and OAuth agree on Reddit reply identity; token and content are separate requests", async () => {
    const atom = await subscribe("redditfeed", "r/saas/comments");
    const oauth = await subscribe("reddit", "r/saas/comments");
    const permalink = "/r/saas/comments/abc/tool/def/";
    const xml = `<feed><title>Forum</title><entry><author><name>/u/tester</name></author><id>t1_def</id>
      <published>${stamp}</published><content>Batch captions</content>
      <link href="https://www.reddit.com${permalink}"/></entry></feed>`;
    const first = await sync(atom, new Response(xml));
    assert.equal(first.source.state, "ok", first.source.message);
    const token = Response.json({ access_token: randomUUID(), token_type: "bearer", expires_in: 3600 });
    const data = {
      id: "def",
      link_id: "t3_abc",
      author: "tester",
      created_utc: epoch,
      body: "Batch captions",
      permalink,
    };
    const listing = Response.json({ kind: "Listing", data: { children: [{ kind: "t1", data }] } });
    const shared = await sync(oauth, token, listing);
    assert.equal(shared.source.state, "ok", shared.source.message);
    assert.deepEqual(shared.hosts, ["www.reddit.com", "oauth.reddit.com"]);
    assert.equal(shared.source.requests, 2);
    assert.equal(shared.source.lastNew + shared.source.lastChanged, 0);
    const [reply] = shared.rows;
    assert.equal(reply.id, first.rows[0].id);
    assert.equal(reply.platform, "reddit");
    assert.equal(reply.externalId, "t1_def");
    assert.equal(reply.threadId, "t3_abc");
    assert.deepEqual(reply.sourceIds, [atom, oauth]);
    const partial = await sync(
      oauth,
      Response.json({
        kind: "Listing",
        data: {
          children: [
            { kind: "t1", data },
            { kind: "more", data: {} },
          ],
        },
      }),
    );
    assert.equal(partial.source.state, "partial");
    assert.equal(partial.source.lastSuccess, shared.source.lastSuccess);
    assert.match(partial.source.message, /more/);
    assert.equal(partial.rows.length, 1);
    const gone = await sync(
      oauth,
      Response.json({
        kind: "Listing",
        data: { children: [{ kind: "t1", data: { ...data, body: "[deleted]" } }] },
      }),
    );
    assert.equal(gone.source.state, "ok");
    assert.equal(gone.rows.length, 0);
    const oldFeed = await sync(atom, new Response(xml));
    assert.equal(oldFeed.rows.length, 0);
    assert.equal(oldFeed.source.lastNew, 0);
    const [tombstone] = await db`select body, withdrawn, author_key from radar.evidence where id=${reply.id}`;
    assert.ok(tombstone.withdrawn && !tombstone.body && tombstone.authorKey === null);
  });

  await t.test("local X file replays are idempotent, edits reuse the row and never reserve network quota", async () => {
    const id = await subscribe("x", "sample.json");
    mkdirSync(join(dir, "x-inbox"), { mode: 0o700 });
    const file = join(dir, "x-inbox", "sample.json");
    const write = (text: string) =>
      writeFileSync(
        file,
        JSON.stringify({
          data: [{ id: "22", conversation_id: "11", created_at: stamp, text }],
          meta: { result_count: 1 },
        }),
        { mode: 0o600 },
      );
    write("First transcription");
    const first = await sync(id);
    assert.equal(first.source.state, "ok", first.source.message);
    assert.ok(first.rows[0].historical && first.rows[0].type === "comment");
    const repeated = await sync(id);
    assert.equal(repeated.source.lastNew + repeated.source.lastChanged, 0);
    write("Revised transcription");
    const updated = await sync(id);
    assert.equal(updated.rows[0].id, first.rows[0].id);
    assert.equal(updated.rows[0].text, "Revised transcription");
    assert.equal(updated.rows[0].revision, 2);
    assert.equal(updated.source.requests, 0);
    assert.equal((await db`select id from radar.requests where source_id=${id}`).length, 0);
  });

  await t.test(
    "App Store resumes a low-rating page without inventing publication dates; YouTube feed is supply",
    async () => {
      const source = await subscribe("appstore", "us:544007664", "<=2:");
      const row = (id: number) => ({
        "im:rating": { label: id === 1 ? "5" : "1" },
        id: { label: String(id) },
        updated: { label: stamp },
        title: { label: "Delay" },
        content: { label: "Too slow" },
      });
      const page = (n: number) => {
        const href =
          "https://itunes.apple.com/us/rss/customerreviews/page=" + n + "/id=544007664/sortby=mostrecent/json";
        const link = [
          { attributes: { rel: "self", href } },
          { attributes: { rel: "next", href: "https://example.invalid/" } },
        ];
        return Response.json({
          feed: { link, entry: n === 1 ? Array.from({ length: 50 }, (_, i) => row(i + 1)) : [row(51)] },
        });
      };
      const partial = await sync(source, page(1), new Response(null, { status: 503 }));
      assert.ok(partial.source.checkpoint && !partial.source.lastSuccess);
      assert.equal(partial.rows.length, 49);
      const done = await sync(source, page(2));
      assert.ok(done.source.state === "ok" && !done.source.checkpoint);
      assert.deepEqual(done.hosts, ["itunes.apple.com"]);
      assert.equal(done.rows.length, 50);
      assert.ok(done.rows.every((e) => e.historical && !e.publishedAt && !e.supplyLocked && e.updatedAt === stamp));
      const channel = "UC" + "a".repeat(22);
      const yt = await subscribe("ytfeed", channel);
      const xml = `<feed xmlns:yt="urn:yt"><yt:channelId>${channel}</yt:channelId><entry><yt:videoId>abcdefghijk</yt:videoId>
      <yt:channelId>${channel}</yt:channelId><title>I paid $50</title><published>${stamp}</published><updated>${stamp}</updated></entry></feed>`;
      const video = await sync(yt, new Response(xml));
      assert.equal(video.source.state, "ok", video.source.message);
      assert.ok(video.source.supplyOnly && video.rows[0].supplyLocked && video.rows[0].level === 0);
    },
  );
});

test("private radar · isolated PostgreSQL, API and worker", async (t) => {
  const { db, dir, cleanup } = await isolated(t);
  await initialize(db);
  await initialize(db);
  const access = randomUUID(),
    host = "127.0.0.1:3071",
    origin = "http://" + host;
  const webParser = isScraplingReady();
  const app = privateApi(db, { access, port: 3071, build: dir, youtube: false, webParser, workerOk: () => true });
  cleanup.defer(() => app.close());

  await t.test("no TCP, no superuser, every business table and column has a Chinese comment", async () => {
    const [row] = await db`select inet_server_addr() is null as local, current_setting('is_superuser') as admin,
      shobj_description(oid,'pg_database') as note from pg_database where datname=current_database()`;
    assert.equal(row.local, true);
    assert.equal(row.admin, "off");
    assert.match(row.note, /\p{Script=Han}/u);
    const fields = await db`select c.relname, a.attname, obj_description(c.oid,'pg_class') as tbl,
      col_description(c.oid,a.attnum) as col from pg_class c join pg_attribute a on a.attrelid=c.oid
      where c.relnamespace='radar'::regnamespace and c.relkind='r' and a.attnum>0 and not a.attisdropped`;
    assert.ok(fields.length > 0);
    for (const f of fields)
      for (const n of [f.tbl, f.col]) assert.match(n ?? "", /\p{Script=Han}/u, f.relname + "." + f.attname);
  });

  let authorization = "";
  const get = (url: string) => app.inject({ method: "GET", url, headers: { host, authorization } });
  const post = (url: string, payload: object, from = origin) =>
    app.inject({
      method: "POST",
      url,
      headers: { host, authorization, origin: from, "x-radar": "1", "content-type": "application/json" },
      payload,
    });
  const state = async () => {
    const res = await get("/api/workspace");
    assert.equal(res.statusCode, 200, res.body.slice(0, 120));
    return res.json<Dashboard>();
  };
  const sample = {
    buyer: "后期",
    problem: "手调",
    alternative: "手工",
    gap: "重复",
    channel: "论坛",
    nextStep: "访谈",
    stopRule: "无损失",
    decision: "watch",
    rationale: "首轮",
    reviewOn: null,
    ratings: {},
  };
  await t.test("private read, write, origin and export checks", async () => {
    for (const url of ["/api/workspace", "/api/report?days=7"]) assert.equal((await get(url)).statusCode, 401);
    assert.equal((await post("/api/import", {})).statusCode, 401);
    assert.equal((await post("/api/sources/preview", {})).statusCode, 401);
    assert.equal((await post("/api/login", { access: "wrong" })).statusCode, 401);
    const login = await post("/api/login", { access });
    assert.equal(login.statusCode, 200);
    assert.ok(!login.headers["set-cookie"]);
    authorization = "Bearer " + login.json().session;
    assert.equal(
      (
        await app.inject({
          url: "/api/workspace",
          headers: { host, cookie: "opportunity_session=" + login.json().session },
        })
      ).statusCode,
      401,
    );
    assert.equal((await post("/api/import", {}, "https://example.org")).statusCode, 403);
    const report = await get("/api/report");
    assert.equal(report.statusCode, 200);
    assert.match(report.headers["cache-control"] as string, /no-store/);
  });
  await t.test("re-import never reassigns E2 across cards or resurrects withdrawn evidence", async () => {
    const entries = ["42", "43", "44", "45", "46"].map((externalId) => ({
      platform: "test",
      externalId,
      threadId: externalId,
      url: "https://example.org/i/" + externalId,
      title: "字幕同步",
      text: "I spend two hours checking timing " + externalId,
      authorKey: "user-" + externalId,
      publishedAt: new Date(Date.now() - 10_000).toISOString(),
    }));
    const [item] = entries;
    assert.equal(
      (await post("/api/import", { items: [item, { ...item, url: "https://127.0.0.1/" }] })).statusCode,
      400,
    );
    assert.equal((await state()).evidence.length, 0);
    const send = () => post("/api/import", { items: [item] });
    assert.deepEqual((await send()).json(), { added: 1, skipped: 0 });
    assert.equal((await post("/api/import", { items: entries.slice(1, 4) })).json().added, 3);
    const history = (await state()).evidence;
    const e = history.find((r) => r.externalId === "42")!;
    assert.ok(history.every((r) => r.historical && !r.confirmed));
    const values = { ...sample, evidenceIds: history.map((r) => r.id) };
    const card = async (title: string) => {
      const res = await post("/api/cards", { ...values, title });
      assert.equal(res.statusCode, 200, res.body);
      return res.json().id as number;
    };
    const a = await card("时码"),
      b = await card("术语");
    const review = {
      kind: "pain",
      level: 2,
      cost: true,
      confirmed: true,
      proofFor: a,
      group: null,
      revision: e.revision,
      resolved: false,
      reason: "已核对该任务的询价",
    };
    const url = "/api/evidence/" + e.id;
    assert.equal((await post(url + "/review", review)).statusCode, 200);
    assert.equal((await post(url + "/review", review)).statusCode, 409);
    const confirm = async (id: number, revision: number, counter = false) => {
      const res = await post("/api/evidence/" + id + "/review", {
        ...review,
        revision,
        proofFor: null,
        kind: counter ? "counter" : "pain",
        cost: false,
        level: counter ? 0 : 1,
        reason: "已核实工作流",
      });
      assert.equal(res.statusCode, 200, res.body);
    };
    for (const x of history) if (x.id !== e.id) await confirm(x.id, x.revision, x.externalId === "45");
    assert.deepEqual((await send()).json(), { added: 0, skipped: 1 });
    const current = await state();
    const one = current.cards.find((c) => c.id === a)!;
    assert.equal(one.assessment.level, 2);
    assert.equal(current.cards.find((c) => c.id === b)!.assessment.level, 1);
    assert.ok(one.assessment.eligible && !one.recommended, "historical imports must not create today's picks");
    const fresh = (await post("/api/evidence", entries[4])).json().id;
    await confirm(fresh, 1);
    const update = {
      ...values,
      title: one.title,
      evidenceIds: [...values.evidenceIds, fresh],
      version: one.updatedAt,
      rationale: "复核通过",
    };
    assert.equal((await post("/api/cards/" + a, update)).statusCode, 200);
    assert.equal((await post("/api/cards/" + a, update)).statusCode, 409);
    const published = await state();
    assert.deepEqual(
      published.cards.filter((c) => c.recommended).map((c) => c.id),
      [a],
    );
    assert.equal(
      (await post(url + "/withdraw", { revision: current.evidence.find((x) => x.id === e.id)!.revision })).statusCode,
      200,
    );
    assert.equal((await send()).json().added, 0);
    const after = await state();
    assert.ok(after.cards.every((c) => !c.evidenceIds.includes(e.id) && c.assessment.level === 1 && !c.recommended));
    assert.ok(!after.report.includes(item.url));
  });

  await t.test("GitHub pages commit independently, resume and reflect deletions or denied access", async () => {
    const res = await post("/api/sources", { kind: "github", name: "测试", target: "Example/Work#13" });
    assert.equal(res.statusCode, 200, res.body);
    const id = res.json().id;
    const date = new Date().toISOString();
    const common = { created_at: date, updated_at: date, user: { id: 1 }, body: "字幕核对" };
    const issue = { ...common, number: 13, title: "字幕工具", state: "open", comments: 2 };
    const replies = [101, 102].map((id) => ({ ...common, id }));
    async function sync(...pages: unknown[]) {
      assert.equal((await post("/api/sources/" + id, { action: "sync" })).statusCode, 200);
      const paths: string[] = [];
      const fetcher: typeof fetch = async (url) => {
        paths.push(new URL(String(url)).pathname.split("/").pop()!);
        const data = pages.shift();
        return typeof data === "number" ? new Response(null, { status: data }) : Response.json(data);
      };
      assert.equal(await runNext(db, { fetcher }), true);
      assert.equal(pages.length, 0);
      const data = await state();
      return {
        paths,
        feed: data.sources.find((s) => s.id === id)!,
        rows: data.evidence.filter((r) => r.sourceId === id),
      };
    }
    const broken = await sync(issue, 503);
    assert.equal(broken.feed.state, "partial");
    assert.equal(broken.feed.lastSuccess, null);
    assert.equal(broken.rows.length, 1);
    const resumed = await sync(replies);
    assert.deepEqual(resumed.paths, ["comments"]);
    assert.equal(resumed.feed.state, "ok");
    assert.equal(resumed.rows.length, 3);
    assert.ok(resumed.rows.every((e) => e.historical));
    const unchanged = await sync(issue, replies);
    assert.equal(unchanged.feed.lastNew + unchanged.feed.lastChanged, 0);
    const changed = await sync({ ...issue, comments: 1 }, [{ ...replies[1], body: "修正" }]);
    assert.equal(changed.rows.length, 2);
    assert.ok(changed.rows.some((e) => e.text === "修正" && e.revision === 2));
    const content = { ...sample, title: "交接", evidenceIds: changed.rows.map((e) => e.id) };
    const cardId = (await post("/api/cards", content)).json().id;
    const card = async () => (await state()).cards.find((c) => c.id === cardId)!;
    const proof = changed.rows[0];
    assert.equal(
      (
        await post("/api/evidence/" + proof.id + "/review", {
          revision: proof.revision,
          kind: "pain",
          level: 2,
          cost: false,
          confirmed: true,
          proofFor: cardId,
          group: null,
          resolved: false,
          reason: "核实询价",
        })
      ).statusCode,
      200,
    );
    const denied = await sync(403);
    assert.equal(denied.feed.state, "blocked");
    assert.equal(denied.rows.length, 0);
    assert.equal(
      await runNext(db, {
        fetcher: async () => {
          throw new Error("unexpected fetch");
        },
      }),
      false,
    );
    const hidden = await card();
    assert.deepEqual(hidden.evidenceIds, []);
    assert.equal(hidden.assessment.level, 0);
    const edit = await post("/api/cards/" + cardId, {
      ...content,
      title: "核对交接",
      version: hidden.updatedAt,
      evidenceIds: [],
    });
    assert.equal(edit.statusCode, 200, edit.body);
    const retry = await sync({ ...issue, comments: 1 }, [{ ...replies[1], body: "修正" }]);
    assert.equal(retry.feed.state, "ok");
    assert.deepEqual((await card()).evidenceIds.sort(), content.evidenceIds.sort());
    assert.equal((await card()).assessment.level, 2);
  });
  await t.test(
    "manual aliases merge across creation and review, overlapping sources keep all visible memberships",
    async () => {
      const entry = {
        platform: "web",
        externalId: "proof1",
        threadId: "a",
        url: "https://example.org/proof1",
        title: "重做",
        text: "手工录入耗时",
        authorKey: "同一人",
      };
      const a = (await post("/api/evidence", entry)).json().id;
      const b = (
        await post("/api/evidence", {
          ...entry,
          externalId: "proof2",
          threadId: "b",
          authorKey: null,
          url: "https://example.org/proof2",
        })
      ).json().id;
      for (const id of [a, b]) {
        const result = await post("/api/evidence/" + id + "/review", {
          revision: 1,
          kind: "pain",
          level: 1,
          cost: true,
          confirmed: true,
          proofFor: null,
          reason: "核对过",
          resolved: false,
          group: null,
          person: id === a ? "" : "同一人",
        });
        assert.equal(result.statusCode, 200);
      }
      const { id } = (await post("/api/cards", { ...sample, title: "重复人员", evidenceIds: [a, b] })).json();
      assert.equal((await state()).cards.find((c) => c.id === id)!.assessment.people, 1);
      const feed = (
        await post("/api/sources", { kind: "github", target: "Example/Work", query: "sync", name: "交叉来源" })
      ).json().id;
      const overlap = (await state()).evidence.find((e) => e.platform === "github")!;
      await db`insert into radar.origins(source_id,evidence_id) values(${feed},${overlap.id})`;
      const data = await state();
      assert.deepEqual(data.evidence.find((e) => e.id === overlap.id)!.sourceIds, [overlap.sourceId, feed]);
      assert.equal(data.sources.find((s) => s.id === feed)!.total, 1);
    },
  );
  async function collectOnce(id: number, response: Response) {
    const queued = await post("/api/sources/" + id, { action: "sync" });
    assert.equal(queued.statusCode, 200, queued.body);
    let calls = 0;
    assert.equal(
      await runNext(db, {
        fetcher: async () => {
          calls++;
          return response;
        },
      }),
      true,
    );
    assert.equal(calls, 1);
    const snapshot = await state();
    const source = snapshot.sources.find((s) => s.id === id)!;
    const rows = snapshot.evidence.filter((e) => e.sourceIds?.includes(id));
    return { ...snapshot, source, rows };
  }

  await t.test("custom feed authorization, failed page recovery and withdrawal of price history", async () => {
    const target = "https://example.org/prices";
    for (const [kind, query] of [
      ["rss", ""],
      ["json", "{}"],
      ["html", '{"item":"li","title":"a","url":"a"}'],
    ]) {
      const rejected = await post("/api/sources", { kind, query, name: "未授权", target });
      assert.equal(rejected.statusCode, 400);
      assert.match(rejected.json().error, /确认|授权/);
    }
    assert.ok(!(await state()).sources.some((s) => s.target === target));
    const json = {
      kind: "json",
      name: "价格",
      target,
      query: '{"price":"amount"}',
      authorized: true,
      supplyOnly: true,
    };
    const added = await post("/api/sources", json);
    assert.equal(added.statusCode, 200, added.body);
    const id = added.json().id;
    assert.equal((await post("/api/sources", json)).statusCode, 409);
    const [grant] = await db`select approved_at,allow_public_dns,supply_only from radar.sources where id=${id}`;
    assert.ok(grant.approvedAt && !grant.allowPublicDns && grant.supplyOnly);
    const page = (amount: string) => Response.json([{ id: "basic", title: "Basic", url: "/basic", amount }]);
    const first = await collectOnce(id, page("$12"));
    assert.equal(first.source.state, "ok", first.source.message);
    const [entry] = first.rows;
    assert.ok(entry.historical && entry.kind === "supply" && entry.level === 0);
    const card = (await post("/api/cards", { ...sample, title: "竞品比价", evidenceIds: [entry.id] })).json().id;
    const repeated = await collectOnce(id, page("$12"));
    assert.equal(repeated.rows.length, 1);
    assert.equal(repeated.source.lastChanged + repeated.source.lastNew, 0);
    assert.deepEqual(repeated.changes, []);
    const broken = await collectOnce(id, new Response("<broken>"));
    assert.equal(broken.source.state, "error");
    assert.equal(broken.source.lastSuccess, repeated.source.lastSuccess);
    assert.ok(broken.source.checkpoint && !broken.source.enabled);
    assert.deepEqual(broken.rows, repeated.rows);
    const edited = await collectOnce(id, page("$15"));
    assert.equal(edited.source.lastChanged, 1);
    assert.equal(edited.source.lastNew, 0);
    assert.equal(edited.source.checkpoint, false);
    assert.equal(edited.changes?.length, 1);
    const delta = edited.changes![0];
    assert.ok(edited.coverage?.some((d) => d.revised > 0));
    assert.match(delta.previous, /\$12/);
    assert.match(delta.current, /\$15/);
    assert.equal(delta.evidenceId, entry.id);
    assert.equal(delta.revision, entry.revision + 1);
    assert.deepEqual(edited.cards.find((c) => c.id === card)!.evidenceIds, [entry.id]);
    const denied = await collectOnce(id, new Response(null, { status: 403 }));
    assert.equal(denied.source.quarantined, true);
    assert.equal(denied.rows.length, 0);
    assert.deepEqual(denied.changes, []);
    const recovered = await collectOnce(id, page("$15"));
    assert.deepEqual(recovered.changes, edited.changes);
    assert.equal(recovered.rows[0].id, entry.id);
    const withdrawn = await post("/api/evidence/" + entry.id + "/withdraw", { revision: delta.revision });
    assert.equal(withdrawn.statusCode, 200);
    assert.deepEqual((await state()).changes, []);
    assert.equal((await db`select id from radar.monitor_changes where evidence_id=${entry.id}`).length, 0);
    const replay = await collectOnce(id, page("$20"));
    assert.equal(replay.rows.length, 0);
    assert.deepEqual(replay.cards.find((c) => c.id === card)!.evidenceIds, []);
  });

  await t.test("Discourse counters preserve a reviewed RSS revision, but a changed post invalidates it", async () => {
    const source = await post("/api/sources", {
      kind: "rss",
      name: "论坛实测",
      target: "https://forum.example.org/latest.rss",
      authorized: true,
    });
    assert.equal(source.statusCode, 200);
    const id = source.json().id;
    const url = "https://forum.example.org/t/import/710";
    const feed = (body: string, n: number) =>
      new Response(
        "<rss><channel><item><title>CSV import</title><link>" +
          url +
          "</link><guid>710</guid><description><![CDATA[<p>" +
          body +
          "</p><p><small>" +
          n +
          ' posts - 2 participants</small></p><p><a href="' +
          url +
          '">Read full topic</a></p>]]></description></item></channel></rss>',
      );
    const body = "We have to manually adjust every column.";
    const first = await collectOnce(id, feed(body, 3));
    assert.equal(first.rows[0]?.text, body);
    const e = first.rows[0];
    // 模拟前版保存的含统计尾注的摘录。复采不能把用户确认、付款归属和备注抹掉。
    await db`update radar.evidence set body=${body + " 3 posts - 2 participants Read full topic"} where id=${e.id}`;
    const card = await post("/api/cards", { ...sample, title: "表格抽查", evidenceIds: [e.id] });
    assert.equal(card.statusCode, 200);
    const review = await post("/api/evidence/" + e.id + "/review", {
      revision: e.revision,
      kind: "pain",
      level: 2,
      cost: true,
      reason: "模拟原文已核对",
      group: null,
      confirmed: true,
      proofFor: card.json().id,
      resolved: false,
    });
    assert.equal(review.statusCode, 200);
    const same = await collectOnce(id, feed(body, 7));
    assert.equal(same.source.lastChanged, 0);
    assert.equal(same.rows[0].revision, e.revision + 1);
    assert.equal(same.rows[0].text, body);
    assert.equal(same.rows[0].confirmed, true);
    assert.equal(same.rows[0].proofFor, card.json().id);
    const changed = await collectOnce(id, feed(body + " The new template fixes it.", 8));
    assert.equal(changed.source.lastChanged, 1);
    assert.equal(changed.rows[0].revision, e.revision + 2);
    assert.equal(changed.rows[0].confirmed, false);
    assert.equal(changed.rows[0].proofFor, null);
    assert.match(changed.rows[0].text, /fixes it\.$/);
    const again = await collectOnce(id, feed(changed.rows[0].text, 10));
    assert.equal(again.source.lastChanged, 0);
  });

  await t.test("论坛改名只接受同作者、同日时和同一站点原生帖号；变更正文仍重新核查", async () => {
    const target = "https://forum.example.org/topics.rss";
    const id = (await post("/api/sources", { kind: "rss", name: "论坛改名", target, authorized: true })).json().id;
    const { collectPage } = await import("../backend/collect.ts");
    const { savePage } = await import("../backend/store.ts");
    const sample = async (
      slug: string,
      topic = 108,
      owner = "person",
      day = "04",
      host = "forum.example.org",
      guid = "forum.example.org-topic-108",
    ) => {
      const url = "https://" + host + "/t/" + slug + "/" + topic;
      const input =
        "<rss><channel><item><title>" +
        slug +
        "</title><link>" +
        url +
        "</link><guid>" +
        guid +
        "</guid><author>" +
        owner +
        "</author><pubDate>2026-11-" +
        day +
        'T01:23:45Z</pubDate><description><![CDATA[<p>I need a table.</p><p><small>4 posts - 2 participants</small></p><p><a href="' +
        url +
        '">Read full topic</a></p>]]></description></item></channel></rss>';
      const { items } = await collectPage(
        { kind: "rss", target, query: "", cursor: {} },
        { fetcher: async () => new Response(input) },
      );
      return db.begin((tx) => savePage(tx, id, "rss", items, { historical: true }));
    };
    const first = await sample("hyphen");
    const changed = await sample("hyphen-is-broken");
    assert.equal(first.added, 1);
    assert.equal(changed.changed, 1);
    assert.deepEqual(changed.ids, first.ids);
    await assert.rejects(sample("hyphen", 109), /拒绝覆盖/);
    await assert.rejects(sample("hyphen", 108, "another"), /拒绝覆盖/);
    await assert.rejects(sample("hyphen", 108, "person", "05"), /拒绝覆盖/);
    await assert.rejects(sample("hyphen", 108, "person", "04", "elsewhere.example.org"), /拒绝覆盖/);
    assert.equal((await sample("old", 110, "person", "04", "forum.example.org", "custom-110")).added, 1);
    await assert.rejects(sample("new", 110, "person", "04", "forum.example.org", "custom-110"), /拒绝覆盖/);
    const row = (await state()).evidence.find((e) => e.id === [...first.ids.values()][0])!;
    assert.equal(row.revision, 2);
    assert.ok(row.url.endsWith("/hyphen-is-broken/108"));
  });

  await t.test("论坛作者删除占位不作为新反馈，原手工关联保留；重新公开可见时沿用原编号", async () => {
    const target = "https://talk.example.org/latest.rss";
    const src = await post("/api/sources", { kind: "rss", name: "授权论坛", target, authorized: true });
    const id = src.json().id,
      url = "https://talk.example.org/t/temporary/931";
    const feed = (text: string) =>
      new Response(
        "<rss><channel><item><title>My notes disappeared</title><link>" +
          url +
          "</link><guid>talk.example.org-topic-931</guid><description><![CDATA[<p>" +
          text +
          '</p><p><small>3 posts - 2 participants</small></p><p><a href="' +
          url +
          '">Read full topic</a></p>]]></description></item></channel></rss>',
      );
    const mark = "(topic deleted by author)";
    const empty = await collectOnce(id, feed(mark));
    assert.equal(empty.rows.length + empty.source.lastNew + empty.source.total, 0);
    const first = await collectOnce(id, feed("I need to restore my notes."));
    const e = first.rows[0];
    const card = await post("/api/cards", { ...sample, title: "原文观察", evidenceIds: [e.id] });
    assert.equal(card.statusCode, 200);
    const removed = await collectOnce(id, feed(mark));
    assert.equal(removed.rows.length, 0);
    assert.equal(removed.source.total, 0);
    assert.equal(removed.cards.find((c) => c.id === card.json().id)?.evidenceIds.length, 0);
    const returned = await collectOnce(id, feed("The notice " + mark + " does not apply to this text."));
    assert.equal(returned.rows[0].id, e.id);
    assert.deepEqual(returned.cards.find((c) => c.id === card.json().id)?.evidenceIds, [e.id]);
    assert.equal(returned.source.lastNew, 0);
  });

  await t.test("未核的首版插件发布帖可以作为竞品；既有回复和手工核实仍保留", async () => {
    const created = await post("/api/sources", {
      kind: "rss",
      name: "插件讨论",
      target: "https://demo.example.org/feed",
      authorized: true,
    });
    const id = created.json().id;
    const xml =
      "<rss><channel><item><title>[New Plugin] Booking Helper</title><link>https://demo.example.org/new</link><guid>1</guid><description>Plugin details: missing a field when sending? Demo page, plugin page.</description></item></channel></rss>";
    const first = await collectOnce(id, new Response(xml));
    const e = first.rows[0];
    assert.equal(e.kind, "supply");
    // 模拟本规则启用前已入库的自动分类。读取不能篡改旧行。
    await db`update radar.evidence set kind='pain',level=1 where id=${e.id}`;
    assert.equal((await state()).evidence.find((x) => x.id === e.id)!.kind, "supply");
    assert.equal((await db`select kind from radar.evidence where id=${e.id}`)[0].kind, "pain");
    const res = await post("/api/evidence/" + e.id + "/review", {
      revision: e.revision,
      kind: "noise",
      level: 0,
      cost: false,
      reason: "用户已排除",
      group: null,
      confirmed: true,
      proofFor: null,
      resolved: false,
    });
    assert.equal(res.statusCode, 200);
    assert.equal((await state()).evidence.find((x) => x.id === e.id)!.kind, "noise");
  });

  await t.test("authorized RSS retains its existing evidence when a feed is archived and restored", async () => {
    const res = await post("/api/sources", {
      name: "版本动态",
      kind: "rss",
      target: "https://example.org/feed",
      authorized: true,
    });
    assert.equal(res.statusCode, 200, res.body);
    const id = res.json().id;
    const feed =
      '<rss version="2.0"><channel><title>版本</title><item><title>新功能</title>' +
      "<link>https://example.org/new</link><guid>1</guid><description>新增功能</description></item></channel></rss>";
    const first = await collectOnce(id, new Response(feed));
    assert.equal(first.source.state, "ok", first.source.message);
    assert.equal(first.rows.length, 1);
    const action = (action: string) => post("/api/sources/" + id, { action });
    assert.equal((await action("archive")).statusCode, 200);
    assert.equal((await action("sync")).statusCode, 400);
    assert.equal((await action("restore")).statusCode, 200);
    assert.equal((await state()).sources.find((s) => s.id === id)?.enabled, false);
    const restored = await collectOnce(id, new Response(feed));
    assert.deepEqual(
      restored.rows.map((e) => e.id),
      [first.rows[0].id],
    );
    assert.equal(restored.source.lastNew + restored.source.lastChanged, 0);
  });

  await t.test(
    "approved HTML only tracks one price row across replays and a page change",
    { skip: !webParser },
    async () => {
      const target = "https://example.org/shop";
      const query = JSON.stringify({ item: "article", title: "a", url: "a", price: ".cost" });
      const res = await post("/api/sources", { kind: "html", name: "商品", target, query, authorized: true });
      assert.equal(res.statusCode, 200, res.body);
      const page = (amount: string) =>
        new Response(
          '<html><body><article data-id="plan"><a href="/plan">Plan</a><span class="cost">' +
            amount +
            "</span></article></body></html>",
        );
      const id = res.json().id;
      const first = await collectOnce(id, page("$20"));
      assert.equal(first.source.state, "ok", first.source.message);
      const replay = await collectOnce(id, page("$20"));
      assert.equal(replay.source.lastNew + replay.source.lastChanged, 0);
      const later = await collectOnce(id, page("$22"));
      assert.equal(later.rows.length, 1);
      assert.equal(later.rows[0].id, first.rows[0].id);
      assert.ok(later.rows[0].supplyLocked && later.rows[0].level === 0);
      const changes = later.changes!.filter((c) => c.evidenceId === first.rows[0].id);
      assert.equal(changes.length, 1);
      assert.match(changes[0].previous, /\$20/);
      assert.match(changes[0].current, /\$22/);
    },
  );

  await t.test(
    "Product Hunt is a supply signal, even if the marketing copy or reviewer suggests buyer spend",
    async () => {
      const res = await post("/api/sources", {
        name: "新品",
        kind: "producthunt",
        target: "latest",
        supplyOnly: false,
      });
      assert.equal(res.statusCode, 200, res.body);
      const feed =
        "<feed><title>Product Hunt</title><entry><id>tag:www.producthunt.com,2005:Post/321</id><title>Free demo</title>" +
        '<link href="https://www.producthunt.com/products/demo"/><content>I would pay $20</content></entry></feed>';
      const { source, rows } = await collectOnce(res.json().id, new Response(feed));
      assert.equal(source.state, "ok", source.message);
      assert.ok(source.supplyOnly && rows[0].supplyLocked && rows[0].kind === "supply" && rows[0].level === 0);
      const invalid = await post("/api/evidence/" + rows[0].id + "/review", {
        revision: rows[0].revision,
        kind: "pain",
        level: 1,
        confirmed: true,
        reason: "不应允许改为买家",
        cost: true,
        group: null,
        proofFor: null,
        person: "某人",
        resolved: false,
      });
      assert.equal(invalid.statusCode, 400);
    },
  );
  await t.test("cooldown survives interface changes, one origin only; preview cannot skip expiry", async () => {
    const source = { name: "域名 A", kind: "rss", target: "https://one.example.org/feed", authorized: true, query: "" };
    const { rememberLimit, limitUntil } = await import("../backend/worker.ts");
    const until = new Date(Date.now() + 120_000).toISOString();
    await rememberLimit(db, source, until);
    await rememberLimit(db, source, new Date(Date.now() + 3000).toISOString());
    const second = { ...source, kind: "json", target: "https://one.example.org/changes" };
    assert.equal(await limitUntil(db, second), until);
    assert.equal((await post("/api/sources/preview", second)).statusCode, 429);
    const { id } = (await post("/api/sources", second)).json();
    assert.equal((await post("/api/sources/" + id, { action: "sync" })).statusCode, 429);
    assert.equal(await limitUntil(db, { ...source, target: "https://two.example.org/feed" }), undefined);
  });
  await t.test(
    "identity collisions cannot replace earlier content; manual product launch cannot be promoted",
    async () => {
      const { savePage } = await import("../backend/store.ts");
      const id = (
        await post("/api/sources", {
          name: "防冲突",
          kind: "json",
          target: "https://three.example.org/feed",
          query: "{}",
          authorized: true,
        })
      ).json().id;
      const item = {
        externalId: "u1",
        threadId: "r1",
        type: "post" as const,
        url: "https://three.example.org/issue/1",
        title: "帮助",
        text: "原文",
        authorKey: null,
        publishedAt: null,
      };
      await db.begin((tx) => savePage(tx, id, "json", [item], { historical: true }));
      await assert.rejects(
        db.begin((tx) =>
          savePage(tx, id, "json", [{ ...item, url: "https://three.example.org/deal/1" }], { historical: false }),
        ),
        /拒绝覆盖/,
      );
      assert.equal((await state()).evidence.find((x) => x.externalId === "u1")!.url, item.url);
      const product = await post("/api/evidence", {
        ...item,
        platform: "producthunt",
        title: "I would pay for this",
        text: "I paid $50",
      });
      assert.equal(product.statusCode, 200);
      const rec = (await state()).evidence.find((e) => e.id === product.json().id)!;
      assert.equal(rec.supplyLocked, true);
      assert.equal(rec.kind, "supply");
      assert.equal(rec.level, 0);
    },
  );
  await t.test("daily review reflects only the current local day and protects concurrent edits", async () => {
    const { beijingDate } = await import("@aihot/contracts/time");
    const payload = {
      day: beijingDate(new Date()),
      minutes: 8,
      finding: "有缺口，但只有关键词匹配",
      action: "observe",
      version: 0,
    };
    assert.equal((await post("/api/day", { ...payload, day: "2001-01-01" })).statusCode, 409);
    assert.equal((await post("/api/day", payload)).statusCode, 200);
    assert.equal((await post("/api/day", payload)).statusCode, 409);
    assert.equal((await post("/api/day", { ...payload, minutes: 12, version: 1 })).statusCode, 200);
    const d = await state();
    assert.equal(d.reviews?.length, 1);
    assert.equal(d.reviews?.[0].minutes, 12);
    assert.ok(d.report.includes("12 分钟") && d.report.includes("有缺口"));
  });
  assert.equal((await post("/api/logout", {})).statusCode, 200);
  assert.equal((await get("/api/workspace")).statusCode, 401);
});

// 只用测试库、Fastify 注入和指定的假推理函数；不启动后台 worker。
test("product opportunity · private dashboard, user decisions and offline study lifecycle", async (t) => {
  const { db, dir, cleanup } = await isolated(t);
  const { savePage } = await import("../backend/store.ts");
  const { getProduct, enqueueStudy } = await import("../backend/product-state.ts");
  const { runStudy, recoverStudies, researchInput } = await import("../backend/research-worker.ts");
  await initialize(db);
  await initialize(db);
  const host = "127.0.0.1:3071",
    access = randomUUID();
  const app = privateApi(db, { port: 3071, build: dir, access, youtube: false, workerOk: () => true });
  cleanup.defer(() => app.close());
  let authorization = "";
  const get = (url: string) => app.inject({ method: "GET", url, headers: { host, authorization } });
  const post = (url: string, payload: object) =>
    app.inject({
      method: "POST",
      url,
      payload,
      headers: { host, authorization, origin: "http://" + host, "content-type": "application/json", "x-radar": "1" },
    });
  const key = "workflow-receipts",
    path = "/api/products/" + key + "/";
  const state = async () => {
    const reply = await get("/api/workspace");
    assert.equal(reply.statusCode, 200);
    const d = reply.json<Dashboard>();
    assert.ok(d.business);
    return { d, b: d.business, p: getProduct(d.business, key) };
  };
  for (const endpoint of ["settings", "save", "research"])
    assert.equal((await post(path + endpoint, {})).statusCode, 401);
  authorization = "Bearer " + (await post("/api/login", { access })).json().session;
  const source = await addSource(db, { kind: "hn", target: "workflow", name: "模拟工作流讨论" }, false);
  const texts = [
    "My workflow sent the same email twice when a webhook timed out. See https://example.org/reference",
    "I will pay a developer to debug my workflow that silently fails to send a message.",
    "I have to check why my workflow sent the same notification twice on Friday.",
  ];
  const ingest = async (first = texts[0]) => {
    const rows = [first, ...texts.slice(1)].map((text, index) => ({
      text,
      title: "模拟反馈",
      externalId: String(index + 41),
      threadId: String(index + 11),
      type: "comment" as const,
      url: "https://news.ycombinator.com/item?id=" + (index + 41),
      authorKey: "synthetic-author-" + index,
      publishedAt: "2026-12-23T10:00:00.000Z",
    }));
    return db.begin((tx) => savePage(tx, source, "hn", rows, { historical: true }));
  };
  const initial = await ingest();
  const [a, b, c] = ["41", "42", "43"].map((id) => initial.ids.get(id)!);
  assert.deepEqual((await state()).p.ids.toSorted(), [a, b, c]);
  assert.equal((await ingest()).added, 0);
  const setting = async (payload: object) =>
    post(path + "settings", { fingerprint: (await state()).p.fingerprint, ...payload });
  const sample = {
    title: "模拟交付回执",
    problem: "核实邮件是否送达",
    buyer: "",
    channel: "",
    alternative: "",
    gap: "",
    nextStep: "检查回执",
    stopRule: "原有工具足够",
    decision: "watch",
    rationale: "仅观察",
    ratings: { fit: 0.5 },
    reviewOn: null,
    evidenceIds: [a, b, c],
  };
  const save = (fingerprint: string, card = sample) => post(path + "save", { fingerprint, card });
  const pricing = async (id: number, cardId: number, level: 2 | 4) => {
    const e = (await state()).d.evidence.find((x) => x.id === id)!;
    return post("/api/evidence/" + id + "/review", {
      revision: e.revision,
      kind: "pain",
      cost: true,
      confirmed: true,
      level,
      group: null,
      reason: "仅限归属卡的模拟付款依据",
      resolved: false,
      proofFor: cardId,
    });
  };

  await t.test(
    "initial preferences race safely; feedback and exclusions undo without touching the score or links",
    async () => {
      const before = await state();
      assert.ok(before.b.picks.includes(key));
      assert.deepEqual(before.p.paymentHints, [b]);
      assert.equal(before.p.assessment.level, 0);
      assert.equal(before.p.version, 0);
      assert.equal((await setting({ version: 0, feedback: "invalid" })).statusCode, 400);
      assert.equal(
        (await setting({ version: 0, evaluation: { ratings: { payment: 30 }, risks: [] } })).statusCode,
        400,
      );
      const both = await Promise.all(["like", "dismiss"].map((feedback) => setting({ version: 0, feedback })));
      assert.deepEqual(both.map((r) => r.statusCode).sort(), [200, 409]);
      const first = await state();
      assert.equal(first.p.version, 1);
      assert.equal(first.p.feedback, both[0].statusCode === 200 ? "like" : "dismiss");
      assert.equal((await setting({ version: 1, feedback: "dismiss" })).statusCode, 200);
      const hidden = await state();
      assert.ok(!hidden.b.picks.includes(key));
      assert.deepEqual(hidden.p.assessment, before.p.assessment);
      assert.equal((await setting({ version: 1, feedback: "like" })).statusCode, 409);
      assert.equal(
        (
          await setting({
            version: 2,
            feedback: null,
            evaluation: { ratings: { fit: 1, payment: 1 }, risks: ["custom", "custom"] },
          })
        ).statusCode,
        200,
      );
      const blocked = await state();
      assert.equal(blocked.p.feedback, null);
      assert.ok(blocked.p.assessment.blocked && !blocked.b.picks.includes(key));
      assert.deepEqual(blocked.p.evaluation.risks, ["custom"]);
      assert.equal(blocked.p.assessment.level, 0);
      assert.equal(blocked.p.assessment.dimensions.find((d) => d.key === "payment")?.rating, null);
      assert.equal((await setting({ version: 3, evaluation: { ratings: {}, risks: [] } })).statusCode, 200);
      const restored = await state();
      assert.deepEqual(restored.b.picks, before.b.picks);
      assert.deepEqual(restored.p.assessment, before.p.assessment);
      assert.equal(restored.p.fingerprint, before.p.fingerprint);
      assert.equal(restored.p.version, 4);
      assert.deepEqual(restored.d.evidence, before.d.evidence);
    },
  );

  let cardId: number;
  await t.test(
    "save rejects stale or duplicate submissions; legacy edits retain product linkage and payments stay scoped",
    async () => {
      const old = (await post("/api/cards", { ...sample, title: "原接口新建的人工卡", evidenceIds: [b] })).json().id;
      assert.ok(old > 0);
      const previous = (await state()).p.fingerprint;
      assert.equal((await pricing(b, old, 4)).statusCode, 200);
      const foreign = await state();
      assert.notEqual(foreign.p.fingerprint, previous);
      assert.equal(
        (await setting({ fingerprint: previous, version: foreign.p.version, feedback: "like" })).statusCode,
        409,
      );
      assert.equal(foreign.p.assessment.level, 0);
      assert.deepEqual(foreign.p.paymentHints, []);
      assert.equal((await save(previous)).statusCode, 409);
      assert.equal((await post(path + "research", { fingerprint: previous })).statusCode, 409);
      assert.equal((await save(foreign.p.fingerprint, { ...sample, evidenceIds: [] })).statusCode, 400);
      const saves = await Promise.all([save(foreign.p.fingerprint), save(foreign.p.fingerprint)]);
      assert.deepEqual(saves.map((r) => r.statusCode).sort(), [200, 409]);
      cardId = saves.find((r) => r.statusCode === 200)!.json().id;
      const added = await state();
      assert.ok(cardId !== old && added.p.cardId === cardId && !added.b.picks.includes(key));
      assert.equal(added.d.cards.length, 2);
      assert.equal(added.d.logs.filter((l) => l.cardId === cardId).length, 1);
      assert.equal(added.d.cards.find((x) => x.id === old)?.assessment.level, 4);
      assert.equal(added.p.assessment.level, 0);
      assert.equal(added.p.assessment.hasCost, false);
      assert.equal((await save(foreign.p.fingerprint)).statusCode, 409);
      assert.equal((await pricing(a, cardId, 2)).statusCode, 200);
      const own = await state();
      assert.equal(own.p.assessment.level, 2);
      assert.equal(own.p.assessment.people, 1);
      const card = own.d.cards.find((x) => x.id === cardId)!;
      assert.equal(card.assessment.level, 2);
      const edit = { ...sample, version: card.updatedAt, title: "保留同一业务方向的新名称" };
      assert.equal((await post("/api/cards/" + cardId, edit)).statusCode, 200);
      const after = await state();
      const updated = after.d.cards.find((x) => x.id === cardId)!;
      assert.equal(updated.title, edit.title);
      assert.equal(updated.productKey, key);
      assert.equal(updated.ratings.fit, 0.5);
      assert.equal(after.p.cardId, cardId);
      assert.equal((await get("/api/cards/" + cardId + "/brief")).statusCode, 200);
      assert.equal((await get("/api/report?days=7")).statusCode, 200);
    },
  );

  const snapshot = async () => {
    const { d, b, p } = await state();
    return { d: { ...d, business: { ...b, modelReady: true } }, p };
  };
  const queue = async (automatic = false) => {
    const { d, p } = await snapshot();
    return enqueueStudy(db, d, p, automatic ? researchInput(d, p) : undefined);
  };
  const signal = new AbortController().signal;
  const result = {
    buyer: "模拟运营人员",
    workflow: "检查发送回执",
    proposal: "不应串入其他版本的合成结论",
    test: "两批送达对照",
    objection: "原生通知足够",
    refs: [a],
  };
  let calls = 0;
  const infer: typeof import("../backend/local-research.ts").researchLocal = async (input) => {
    calls++;
    assert.ok(input.examples.some((ex) => ex.id === a));
    assert.doesNotMatch(JSON.stringify(input), /example\.org|synthetic-author/);
    return result;
  };

  await t.test(
    "private study claims once; ready results survive restart, unchanged evidence does not requeue automatically",
    async () => {
      const { d, p } = await snapshot();
      await assert.rejects(enqueueStudy(db, { ...d, business: { ...d.business, modelReady: false } }, p), {
        status: 503,
      });
      assert.ok(await queue());
      await assert.rejects(queue(), { status: 409 });
      assert.equal(await queue(true), false);
      assert.equal((await state()).p.analysis.state, "queued");
      // PostgreSQL 时间精度高于 JS Date，必须能回写非整毫秒任务。
      await db`update radar.product_research set requested_at=date_trunc('second',now())+interval '0.123456 seconds'
      where product_key=${key}`;
      const workers = await Promise.all([runStudy(db, signal, infer), runStudy(db, signal, infer)]);
      assert.deepEqual(workers.sort(), [false, true]);
      assert.equal(calls, 1);
      const current = await state();
      assert.equal(current.p.analysis.state, "ready");
      assert.deepEqual(current.p.analysis.result, result);
      assert.equal(current.p.assessment.level, 2);
      assert.equal(current.d.logs.length, d.logs.length);
      await recoverStudies(db);
      await initialize(db);
      assert.deepEqual((await state()).p.analysis.result, result);
      assert.equal(await queue(true), false);
      const { d: old, p: previous } = await snapshot();
      assert.equal((await ingest(texts[0] + " The latest retry was duplicated.")).changed, 1);
      const replacement = await state();
      assert.equal(replacement.p.analysis.state, "idle");
      assert.equal(replacement.p.analysis.result, undefined);
      assert.equal(replacement.p.assessment.level, 0);
      await assert.rejects(enqueueStudy(db, old, previous), { status: 409 });
      assert.equal(await queue(true), false);
    },
  );

  await t.test(
    "new evidence IDs refresh the analysis even within a day, without resubmitting unchanged inputs",
    async () => {
      texts.push("Our workflow sent the same email twice after a webhook delivery failure.");
      const next = await ingest(texts[0] + " The latest retry was duplicated.");
      assert.equal(next.added, 1);
      assert.equal(await queue(true), true);
      assert.equal(await queue(true), false);
      assert.ok(await runStudy(db, signal, infer));
      assert.equal((await state()).p.analysis.state, "ready");
      assert.equal(await queue(true), false);
    },
  );

  await t.test(
    "in-flight dismissal blocks saving the result; a superseded worker cannot overwrite a newer task",
    async () => {
      assert.ok(await queue());
      const status = await state();
      const expected = status.p.version;
      await runStudy(db, signal, async () => {
        await setting({ version: expected, feedback: "dismiss" });
        return result;
      });
      const hidden = await state();
      assert.equal(hidden.p.feedback, "dismiss");
      assert.equal(hidden.p.analysis.state, "failed");
      assert.equal(hidden.p.analysis.result, undefined);
      await assert.rejects(queue(), { status: 400 });
      assert.equal((await setting({ version: hidden.p.version, feedback: null })).statusCode, 200);
      assert.ok(await queue());
      await runStudy(db, signal, async () => {
        // 同一产品新一代请求，替换了旧 worker 在途的工作。
        await db`update radar.product_research set requested_at=requested_at+interval '1 microsecond',note='新任务'
        where product_key=${key} and state='running'`;
        return result;
      });
      const latest = (await state()).p.analysis;
      assert.equal(latest.state, "running");
      assert.equal(latest.note, "新任务");
      assert.equal(latest.result, undefined);
      await recoverStudies(db);
    },
  );

  await t.test("interrupted, invalid, changed or withdrawn work never exposes a stale result", async () => {
    assert.ok(await queue());
    await db`update radar.product_research set state='running' where product_key=${key}`;
    await recoverStudies(db);
    assert.equal((await state()).p.analysis.state, "failed");
    assert.ok(await queue());
    assert.ok(await runStudy(db, signal, async () => ({ ...result, refs: [999999] })));
    const failed = (await state()).p.analysis;
    assert.equal(failed.state, "failed");
    assert.equal(failed.result, undefined);
    assert.ok(await queue());
    const aborted = new AbortController();
    aborted.abort();
    assert.equal(await runStudy(db, aborted.signal, infer), false);
    await recoverStudies(db);
    assert.equal((await state()).p.analysis.state, "queued");
    await runStudy(db, signal, async () => {
      await ingest(texts[0] + " Data changed during inference.");
      return result;
    });
    const updated = await state();
    assert.equal(updated.p.analysis.result, undefined);
    assert.ok(!JSON.stringify(updated.b).includes(result.proposal));
    assert.ok(await queue());
    assert.ok(await runStudy(db, signal, infer));
    assert.equal((await state()).p.analysis.state, "ready");
    const { d, p } = await snapshot();
    const target = d.evidence.find((e) => e.id === a)!;
    assert.equal((await post("/api/evidence/" + a + "/withdraw", { revision: target.revision })).statusCode, 200);
    const after = await state();
    assert.equal(after.p.analysis.result, undefined);
    assert.equal(after.p.cardId, cardId);
    assert.ok(!after.p.ids.includes(a) && !JSON.stringify(after.d).includes(result.proposal));
    assert.equal((await db`select result from radar.product_research where product_key=${key}`).length, 0);
    await assert.rejects(enqueueStudy(db, d, p), { status: 409 });
  });
});

// 不可见不是删除：广域轮查与定向订阅共享原文，但各自决定可见性。
test("explore · isolated source links, cursor recovery and native deduplication", async (t) => {
  const { db } = await isolated(t);
  const { evidenceList, sources, review, saveCard } = await import("../backend/store.ts");
  await initialize(db);
  const stamp = new Date(Date.now() - 3600000).toISOString();
  const subscribe = (kind: string, target: string) => addSource(db, { kind, target, name: target }, false);
  async function sync(id: number, ...responses: unknown[]) {
    await setSource(db, id, "sync");
    const urls: URL[] = [];
    const expected = responses.length;
    const fetcher: typeof fetch = async (input) => {
      urls.push(new URL(String(input)));
      const value = responses.shift();
      return value instanceof Response ? value : Response.json(value);
    };
    assert.equal(await runNext(db, { fetcher }), true);
    assert.equal(urls.length, expected);
    const source = (await sources(db)).find((s) => s.id === id)!;
    const rows = await evidenceList(db);
    return { source, urls, find: (key: string) => rows.find((e) => e.externalId === key) };
  }

  await t.test(
    "HN: two empty checks detach only this feed; reappearance restores the same reviewed row and card",
    async () => {
      const direct = await subscribe("hn", "manually"),
        broad = await subscribe("explore", "hn");
      const one = {
        objectID: "17",
        story_id: 11,
        created_at: stamp,
        author: "reader",
        comment_text: "I manually check shipment totals",
      };
      const two = { ...one, objectID: "18", story_id: 12, comment_text: "We manually reconcile bills before approval" };
      const empty = { hits: [] };
      const plain = await sync(direct, { nbHits: 1, hits: [one] });
      const initial = await sync(broad, { hits: [one, two] }, empty, empty);
      assert.equal(initial.source.lastNew, 1);
      assert.equal(initial.find("17")?.id, plain.find("17")?.id);
      assert.deepEqual(initial.find("17")?.sourceIds, [direct, broad]);
      const item = initial.find("18")!;
      const { localReady } = await import("../backend/local-research.ts");
      const queue = await db`select evidence_id from radar.demand_reviews where state='queued' order by evidence_id`;
      assert.deepEqual(
        queue.map((r) => r.evidenceId),
        localReady() ? [plain.find("17")!.id, item.id] : [],
      );
      await db.begin(async (tx) => {
        await review(tx, item.id, {
          revision: item.revision,
          confirmed: true,
          kind: "pain",
          level: 1,
          cost: true,
          reason: "保留这项判断",
          resolved: false,
          proofFor: null,
          group: "手动核对",
        });
        await saveCard(tx, {
          title: "待核账单",
          buyer: "",
          problem: "",
          channel: "",
          alternative: "",
          gap: "",
          nextStep: "",
          stopRule: "",
          decision: "watch",
          rationale: "模拟",
          ratings: {},
          reviewOn: null,
          evidenceIds: [item.id],
        });
      });
      const first = await sync(broad, empty, empty, empty, null, null);
      assert.deepEqual(
        first.urls.slice(3).map((u) => u.pathname),
        ["/api/v1/items/17", "/api/v1/items/17"],
      );
      assert.deepEqual(first.find("17")?.sourceIds, [direct]);
      assert.ok(first.find("18")?.confirmed);
      const miss = { id: 18, story_id: 12, type: "comment", text: null, created_at: stamp };
      const second = await sync(broad, empty, empty, empty, miss, miss);
      assert.equal(second.urls[0].searchParams.get("query"), "too expensive");
      assert.ok(second.source.state === "partial" && !second.source.checkpoint && !second.source.quarantined);
      assert.equal(second.find("18"), undefined);
      assert.equal(second.find("17")?.id, plain.find("17")?.id);
      const [preserved] = await db`select e.body,e.reason,e.confirmed,e.withdrawn from radar.evidence e
      join radar.links l on l.evidence_id=e.id where e.id=${item.id}`;
      assert.deepEqual(
        { ...preserved },
        { body: two.comment_text, reason: "保留这项判断", confirmed: true, withdrawn: false },
      );
      const revived = await sync(broad, { hits: [one] }, empty, empty, {
        ...miss,
        text: two.comment_text,
        author: two.author,
      });
      assert.equal(revived.urls[3].pathname, "/api/v1/items/18");
      assert.equal(revived.source.state, "ok");
      assert.equal(revived.source.lastNew + revived.source.lastChanged, 0);
      assert.deepEqual(revived.find("17")?.sourceIds, [direct, broad]);
      assert.equal(revived.find("18")?.id, item.id);
      assert.ok(revived.find("18")?.confirmed);
    },
  );

  await t.test(
    "GitHub: retry repository verification at the checkpoint, then continue with other repositories",
    async () => {
      const direct = await subscribe("github", "team/calc#7"),
        broad = await subscribe("explore", "github");
      const ticket = (repo: string, n: number) => ({
        number: n,
        state: "open",
        user: { id: 41 },
        created_at: stamp,
        updated_at: stamp,
        title: "Totals",
        body: "I have to manually check shipment totals",
        comments: 0,
        repository_url: "https://api.github.com/repos/team/" + repo,
        html_url: "https://github.com/team/" + repo + "/issues/" + n,
      });
      const one = ticket("calc", 7),
        two = ticket("calc", 8),
        other = ticket("calctools", 7);
      const missing = () => new Response(null, { status: 404 });
      const empty = { incomplete_results: false, items: [] };
      const plain = await sync(direct, one);
      const initial = await sync(broad, { ...empty, items: [one, two, other] }, empty, empty);
      assert.equal(initial.source.total, 3);
      assert.equal(initial.source.lastNew, 2);
      assert.deepEqual(initial.find("team/calc#7")?.sourceIds, [direct, broad]);
      const paused = await sync(broad, empty, empty, empty, missing(), new Response(null, { status: 503 }));
      assert.deepEqual(
        paused.urls.slice(3).map((u) => u.pathname),
        ["/repos/team/calc/issues/7", "/repos/team/calc"],
      );
      assert.ok(paused.source.checkpoint && paused.source.quarantined);
      assert.equal(paused.find("team/calc#8"), undefined);
      assert.deepEqual(paused.find("team/calc#7")?.sourceIds, [direct]);
      await recover(db);
      const resumed = await sync(broad, missing());
      assert.equal(resumed.urls[0].pathname, "/repos/team/calc");
      assert.ok(!resumed.source.checkpoint && !resumed.source.quarantined && resumed.source.state === "partial");
      assert.equal(resumed.source.lastSuccess, initial.source.lastSuccess);
      assert.equal(resumed.source.total, 1);
      assert.equal(resumed.find("team/calc#8"), undefined);
      assert.equal(resumed.find("team/calc#7")?.id, plain.find("team/calc#7")?.id);
      assert.deepEqual(resumed.find("team/calc#7")?.sourceIds, [direct]);
      assert.equal(resumed.find("team/calctools#7")?.id, initial.find("team/calctools#7")?.id);
      const [retained] =
        await db`select body,withdrawn from radar.evidence where id=${initial.find("team/calc#8")!.id}`;
      assert.deepEqual({ ...retained }, { body: two.body, withdrawn: false });
      const next = await sync(broad, empty, empty, empty, other);
      assert.match(next.urls[0].searchParams.get("q")!, /too expensive/);
      assert.equal(next.urls[3].pathname, "/repos/team/calctools/issues/7");
      assert.equal(next.source.state, "ok");
      assert.equal(next.source.lastNew + next.source.lastChanged, 0);
    },
  );
});

test("自主调查 · 临时 PG、私有 API 与模拟公开接口", async (t) => {
  const { db, dir, cleanup } = await isolated(t);
  const { savePage } = await import("../backend/store.ts");
  const { getProduct } = await import("../backend/product-state.ts");
  const { runInquiry, recoverInquiries, autoInvestigate } = await import("../backend/inquiry-worker.ts");
  await initialize(db);
  const host = "127.0.0.1:3071",
    access = randomUUID(),
    key = "import-guard";
  let authorization = "",
    online = true;
  const app = privateApi(db, {
    port: 3071,
    build: dir,
    access,
    youtube: false,
    workerOk: () => online,
    clients: { fetcher: async () => new Response("", { status: 500 }) },
  });
  cleanup.defer(() => app.close());
  const post = (payload: object, url = "/api/inquiries") =>
    app.inject({
      method: "POST",
      url,
      payload,
      headers: { host, authorization, origin: "http://" + host, "content-type": "application/json", "x-radar": "1" },
    });
  const state = async () => {
    const reply = await app.inject({ method: "GET", url: "/api/workspace", headers: { host, authorization } });
    assert.equal(reply.statusCode, 200);
    const d = reply.json<Dashboard>();
    return { d, p: getProduct(d.business, key) };
  };
  const launch = (fingerprint: string) => post({ action: "start", keys: [key], fingerprint });
  const stop = () => post({ action: "stop", keys: [key] });
  const calls = async () => (await db`select count(*)::int as n from radar.inquiry_calls`)[0].n;
  const since = new Date(Date.now() - 60_000);
  const stamp = since.toISOString();
  const feed = await addSource(db, { kind: "explore", target: "hn", name: "本机合成来源" }, false);
  const ingest = (suffix = "") =>
    db.begin((tx) =>
      savePage(
        tx,
        feed,
        "hn",
        [
          "I need CSV import to keep leading zeros in postal codes. " + suffix,
          "We manually set column types to text on CSV import for library records.",
          "We have to review CSV import column types before each shipment.",
        ].map((text, i) => ({
          text,
          title: "样本",
          externalId: String(41 + i),
          threadId: String(21 + i),
          type: "comment" as const,
          url: "https://news.ycombinator.com/item?id=" + (41 + i),
          authorKey: "local-id-" + i,
          publishedAt: stamp,
        })),
        { historical: true },
      ),
    );
  const initial = await ingest();
  const signal = new AbortController().signal;
  const requests: URL[] = [];
  const run = (respond: (url: URL) => Response | Promise<Response>) =>
    runInquiry(
      db,
      signal,
      {
        fetcher: async (input) => {
          const url = new URL(String(input));
          requests.push(url);
          return respond(url);
        },
      },
      async () => ["column types"],
    );
  const sample = (url: URL) => {
    if (url.hostname === "hn.algolia.com") {
      const entry = {
        objectID: "55",
        story_id: 822,
        created_at: stamp,
        author: "synthetic-user",
        comment_text: "I would pay for a CSV tool to preserve leading zeros for every import.",
      };
      return Response.json({
        hits: [
          entry,
          {
            ...entry,
            objectID: "41",
            story_id: 932,
            author: "other",
            comment_text: "I paid for a CSV tool to preserve leading zeros.",
          },
          {
            ...entry,
            objectID: "92",
            story_id: 934,
            author: "service-buyer",
            comment_text: "I would pay a developer to debug my CSV import and preserve leading zeros.",
          },
        ],
      });
    }
    const repo = {
      full_name: "mock/formatter",
      html_url: "https://github.com/mock/formatter",
      private: false,
      created_at: stamp,
      pushed_at: stamp,
      description: "CSV formatter: preserves leading zeros for postal codes.",
    };
    return Response.json({ incomplete_results: false, items: url.pathname === "/search/repositories" ? [repo] : [] });
  };

  await t.test("鉴权、离线、过期依据与并发首次提交", async () => {
    assert.equal((await post({ action: "start" }, "/api/demand")).statusCode, 401);
    assert.equal((await post({ action: "start" })).statusCode, 401);
    assert.equal((await stop()).statusCode, 401);
    authorization = "Bearer " + (await post({ access }, "/api/login")).json().session;
    const { p } = await state();
    assert.equal((await post({ action: "start", keys: [key] })).statusCode, 400);
    assert.equal((await launch("0".repeat(24))).statusCode, 409);
    online = false;
    assert.equal((await post({ action: "start" }, "/api/demand")).statusCode, 503);
    assert.equal((await post({ action: "start", text: "custom" }, "/api/demand")).statusCode, 400);
    assert.equal((await launch(p.fingerprint)).statusCode, 503);
    online = true;
    const both = await Promise.all([launch(p.fingerprint), launch(p.fingerprint)]);
    assert.deepEqual(both.map((r) => r.statusCode).sort(), [200, 409]);
    assert.equal((await state()).p.inquiry?.state, "queued");
    const { alias } = await import("../backend/schema.ts");
    const target = (await state()).p.inquiry?.targetId;
    assert.equal(target, alias(p.search));
    await db`update radar.inquiries set report=jsonb_set(report,'{targetId}','"other"') where state='queued'`;
    assert.equal((await state()).p.inquiry, undefined);
    await db`update radar.inquiries set report=jsonb_set(report,'{targetId}',to_jsonb(${target!}::text)) where state='queued'`;
    assert.equal(await calls(), 0);
  });

  await t.test("只认领一次，不重复计数；请求在途期间入库又撤回的外部结果不能复活", async () => {
    const before = await state();
    let removed = false;
    const delayed = async (url: URL) => {
      const response = sample(url);
      if (removed || url.hostname !== "hn.algolia.com") return response;
      const text = "I would pay for a CSV tool to keep leading zeros on the revoked row.";
      const inserted = await db.begin((tx) =>
        savePage(
          tx,
          feed,
          "hn",
          [
            {
              title: "在途反馈",
              text,
              type: "comment",
              externalId: "88",
              threadId: "923",
              authorKey: "temp",
              url: "https://news.ycombinator.com/item?id=88",
              publishedAt: stamp,
            },
          ],
          { historical: true },
        ),
      );
      const id = inserted.ids.get("88")!;
      removed = (await post({ revision: 1 }, "/api/evidence/" + id + "/withdraw")).statusCode === 200;
      const original = (await response.json()) as { hits: object[] };
      return Response.json({
        hits: [
          ...original.hits,
          { objectID: "88", story_id: 923, created_at: stamp, author: "temp", comment_text: text },
        ],
      });
    };
    const results = await Promise.all([run(delayed), run(delayed)]);
    assert.ok(removed);
    assert.equal(
      (await db`select 1 from radar.inquiries where report->'leads' @> '[{"platform":"hn","externalId":"88"}]'::jsonb`)
        .length,
      0,
    );
    assert.deepEqual(results.sort(), [false, true]);
    const { d, p } = await state();
    const q = p.inquiry!;
    assert.equal(q.state, "done");
    assert.equal(q.requests, 4);
    assert.equal(await calls(), requests.length);
    assert.equal(requests.length, 4);
    assert.equal(new Set(requests.map((u) => u.href)).size, 4);
    assert.equal(q.independent, 1);
    assert.deepEqual(q.leads.map((l) => l.kind).sort(), ["intent", "offer", "service"]);
    assert.ok(q.sources.some((s) => s.target === "mock/formatter"));
    assert.doesNotMatch(JSON.stringify(q), /synthetic-user|local-id-|item\?id=41/);
    assert.deepEqual(p.assessment, before.p.assessment);
    assert.deepEqual(d.evidence, before.d.evidence);
    assert.deepEqual(d.sources, before.d.sources);
    await initialize(db);
    await recoverInquiries(db);
    assert.equal((await state()).p.inquiry?.state, "done");
    assert.equal(await run(sample), false);
  });

  await t.test("在途停止后不能保存该响应、派发下一页或自动重启", async () => {
    const start = await post({ action: "start" });
    assert.equal(start.json().count, 1);
    const n = requests.length;
    let count = -1;
    await run(async (url) => {
      count = (await stop()).json().count;
      return sample(url);
    });
    const q = (await state()).p.inquiry!;
    assert.equal(count, 1);
    assert.equal(q.state, "stopped");
    assert.equal(q.leads.length, 0);
    assert.equal((await state()).p.priorInquiry?.state, "done");
    assert.equal(requests.length, n + 1);
    assert.equal(await calls(), n + 1);
    assert.notEqual(requests[n].href, requests[0].href);
    assert.equal((await stop()).json().count, 0);
    assert.equal((await post({ action: "start" })).json().count, 0);
  });

  await t.test("429 与采集共享冷却，已完成步骤保留；手工重试不补发冷却来源", async () => {
    requests.length = 0;
    const { p } = await state();
    assert.equal((await launch(p.fingerprint)).statusCode, 200);
    await run((url) =>
      url.hostname === "api.github.com"
        ? new Response("", { status: 429, headers: { "retry-after": "120" } })
        : sample(url),
    );
    const partial = (await state()).p.inquiry!;
    assert.equal(partial.state, "partial");
    assert.ok(partial.leads.some((l) => l.kind === "intent"));
    assert.equal(requests.filter((u) => u.hostname === "api.github.com").length, 1);
    assert.equal(
      (await post({ kind: "explore", target: "github", name: "冷却验证" }, "/api/sources/preview")).statusCode,
      429,
    );
    const n = requests.length;
    await launch(p.fingerprint);
    await run(sample);
    assert.ok(requests.length > n);
    assert.ok(requests.slice(n).every((u) => u.hostname === "hn.algolia.com"));
    await db`delete from radar.cooldowns where scope='api.github.com'`;
  });

  await t.test("外部线索随后入库再撤回，调查内容清空但不重发额度", async () => {
    const before = await calls();
    const [old] =
      await db`select id from radar.inquiries where report->'leads' @> '[{"platform":"hn","externalId":"55"}]'::jsonb order by id desc limit 1`;
    assert.ok(old);
    const external = await db.begin((tx) =>
      savePage(
        tx,
        feed,
        "hn",
        [
          {
            title: "后来采集",
            text: "I would pay for a CSV tool to preserve leading zeros.",
            type: "comment",
            externalId: "55",
            threadId: "822",
            authorKey: "synthetic-user",
            url: "https://news.ycombinator.com/item?id=55",
            publishedAt: stamp,
          },
        ],
        { historical: true },
      ),
    );
    const id = external.ids.get("55")!;
    assert.equal((await post({ revision: 1 }, "/api/evidence/" + id + "/withdraw")).statusCode, 200);
    const [cleared] = await db`select state,fingerprint,revisions,report from radar.inquiries where id=${old.id}`;
    assert.deepEqual(cleared, { state: "stopped", fingerprint: "", revisions: {}, report: {} });
    assert.equal((await state()).p.inquiry, undefined);
    assert.equal(await calls(), before);
  });

  await t.test("中断恢复不盲重发，原文修订后旧结论和旧指纹不可用", async () => {
    const { p } = await state();
    for (const phase of ["running", "queued"]) {
      assert.equal((await launch(p.fingerprint)).statusCode, 200);
      await db`update radar.inquiries set state=${phase},requested_at=now()-interval '2 hours' where state='queued'`;
      await recoverInquiries(db);
      assert.equal(await run(sample), false);
    }
    assert.equal((await state()).p.inquiry?.state, "failed");
    assert.equal((await launch(p.fingerprint)).statusCode, 200);
    const n = requests.length;
    await run(async (url) => {
      await ingest("A new vendor appeared.");
      return sample(url);
    });
    assert.equal(requests.length, n + 1);
    assert.equal((await state()).p.inquiry, undefined);
    assert.equal((await launch(p.fingerprint)).statusCode, 409);
  });

  await t.test("原文撤回后只保留空的额度占位，不退还请求和调查名额", async () => {
    const before = await calls();
    assert.ok(before > 0);
    const { p, d } = await state();
    const e = d.evidence.find((r) => r.id === initial.ids.get("41"))!;
    assert.equal((await launch(p.fingerprint)).statusCode, 200);
    assert.equal((await post({ revision: e.revision }, "/api/evidence/" + e.id + "/withdraw")).statusCode, 200);
    assert.equal((await state()).p.inquiry, undefined);
    assert.equal(await run(sample), false);
    const cleared = await db`select fingerprint,report,revisions,state from radar.inquiries where product_key=${key}`;
    assert.equal(cleared.length, 8);
    for (const row of cleared) assert.deepEqual(row, { state: "stopped", fingerprint: "", revisions: {}, report: {} });
    assert.equal(await calls(), before);
    assert.equal((await launch((await state()).p.fingerprint)).statusCode, 429);
  });

  await t.test("手动来源及已截止试跑不能替用户开启调查，常规广域只派发一次", async () => {
    await db`update radar.inquiries set requested_at=now()-interval '25 hours'`;
    await db`update radar.evidence set discovered_at=now()-interval '26 hours' where first_source_id=${feed}`;
    await db.begin((tx) =>
      savePage(
        tx,
        feed,
        "hn",
        [
          "My workflow sent the same email twice after a webhook.",
          "I had to fix our workflow that silently fails to send the email.",
        ].map((text, i) => ({
          text,
          title: "模拟重复",
          externalId: String(71 + i),
          threadId: String(81 + i),
          type: "comment" as const,
          url: "https://news.ycombinator.com/item?id=" + (71 + i),
          authorKey: "test-actor-" + i,
          publishedAt: stamp,
        })),
        { historical: false },
      ),
    );
    const start = await state();
    assert.equal(start.d.business!.products.filter((p) => p.key === "workflow-receipts").length, 1);
    await db`update radar.sources set enabled=true,state='ok',last_success=now(),last_new=2,trial_ends_at=now()-interval '2 hours' where id=${feed}`;
    assert.equal(await autoInvestigate(db, since), 0);
    await db`update radar.sources set trial_ends_at=null where id=${feed}`;
    assert.equal(await autoInvestigate(db, since), 0);
    await setSource(db, feed, "configure", 24);
    await db`update radar.sources set last_new=0 where id=${feed}`;
    assert.equal(await autoInvestigate(db, since), 0);
    await db`update radar.sources set last_new=2 where id=${feed}`;
    assert.equal(await autoInvestigate(db, since), 1);
    assert.equal(await autoInvestigate(db, since), 0);
    assert.equal(getProduct((await state()).d.business, "workflow-receipts").inquiry?.state, "queued");
  });

  await t.test("24 小时请求上限、调查上限与自动补查去重", async () => {
    const n = requests.length,
      before = await calls();
    assert.ok(before < 24);
    await db`insert into radar.inquiry_calls(route) select 'hn' from generate_series(1,${24 - before}::int)`;
    await run(sample);
    assert.equal(requests.length, n);
    assert.equal(await calls(), 24);
    const { p, d } = await state();
    assert.ok(d.business!.products.some((p) => p.inquiry?.state === "failed"));
    assert.equal(d.business!.inquirySlots, 0);
    assert.deepEqual(d.business!.investigate, []);
    assert.equal((await launch(p.fingerprint)).statusCode, 429);
    await db`update radar.inquiry_calls set created_at=now()-interval '25 hours' where id in
      (select id from radar.inquiry_calls order by id limit 4)`;
    assert.equal((await state()).d.business!.inquirySlots, 1);
    await db`insert into radar.inquiries(product_key,fingerprint,revisions,state,report)
      select 'test-other',${p.fingerprint},'{}','done','{}' from generate_series(1,7)`;
    assert.equal((await launch(p.fingerprint)).statusCode, 429);
    assert.equal(await autoInvestigate(db, since), 0);
  });
});

test("本机初筛：仅可用公开短摘，重入与恢复、修订、撤回和重试均不污染原文", async (t) => {
  const { db } = await isolated(t);
  const { startDemand, runDemand, recoverDemand } = await import("../backend/demand-worker.ts");
  const { savePage, withdraw } = await import("../backend/store.ts");
  await initialize(db);
  await initialize(db);
  const id = await addSource(db, { kind: "hn", target: "inventory", name: "合成公开讨论" }, false);
  const stamp = new Date().toISOString();
  const ingest = (text: string) =>
    db.begin((tx) =>
      savePage(
        tx,
        id,
        "hn",
        [text, "I need help with inventory reports on Fridays.", "My recovery code is apple peach, please help"].map(
          (body, i) => ({
            text: body,
            title: "公开",
            type: "comment" as const,
            externalId: String(100 + i),
            threadId: String(20 + i),
            url: "https://news.ycombinator.com/item?id=" + (100 + i),
            authorKey: "test-author-" + i,
            publishedAt: stamp,
          }),
        ),
        { historical: false },
      ),
    );
  const first = await ingest("I need help with inventory reports on Mondays.");
  const a = first.ids.get("100")!,
    b = first.ids.get("101")!;
  const signal = new AbortController().signal;
  const state = async () => await dashboard(db, false);
  assert.equal((await state()).business?.demand?.eligible, 2);
  assert.equal(await startDemand(db, first.revised, false), 0);
  assert.equal(await startDemand(db, first.revised, true), 2);
  assert.equal(await startDemand(db, first.revised, true), 0);
  await assert.rejects(startDemand(db, undefined, true), /已有/);
  await runDemand(db, signal, async (rows) => {
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => r.options.includes("inventory reports")));
    return rows.map((r) => ({ kind: "pain", action: "verify", object: r.options.indexOf("inventory reports") }));
  });
  const d = await state();
  assert.equal(d.business?.demand?.analyzed, 2);
  assert.equal(d.business?.demand?.found, 2);
  assert.ok(d.evidence.filter((e) => e.demand).every((e) => !e.confirmed && e.demand!.object === "inventory reports"));
  assert.equal(await startDemand(db, undefined, true), 0);
  assert.equal((await db`select count(*)::int as n from radar.inquiry_calls`)[0].n, 0);
  const { review } = await import("../backend/store.ts");
  await db.begin((tx) =>
    review(tx, b, {
      revision: 1,
      kind: "pain",
      level: 1,
      cost: false,
      reason: "本人已经复核具体困难",
      group: null,
      confirmed: true,
      proofFor: null,
      resolved: false,
    }),
  );
  const checked = (await state()).evidence.find((e) => e.id === b)!;
  assert.equal(checked.demand?.object, "inventory reports");
  assert.equal(checked.confirmed, true);
  const edit = await ingest("I need help with inventory reports on Tuesdays.");
  assert.deepEqual(edit.revised, [a]);
  assert.equal((await state()).business?.demand?.analyzed, 1);
  assert.equal(await startDemand(db, undefined, true), 1);
  await db`update radar.demand_reviews set state='running' where state='queued'`;
  await recoverDemand(db);
  assert.equal((await state()).business?.demand?.failed, 1);
  assert.equal(await startDemand(db, undefined, true), 1);
  await runDemand(db, signal, async () => {
    throw new Error("synthetic error");
  });
  assert.equal(await runDemand(db, signal), false);
  assert.equal(await startDemand(db, undefined, true), 1);
  await runDemand(db, signal, async () => {
    await db.begin((tx) => withdraw(tx, a));
    return [{ kind: "repeat", action: "track", object: null }];
  });
  assert.equal((await db`select 1 from radar.demand_reviews where evidence_id=${a}`).length, 0);
  await db`update radar.sources set quarantined=true where id=${id}`;
  assert.equal((await state()).business?.demand?.analyzed, 0);
  assert.equal((await db`select state from radar.demand_reviews where evidence_id=${b}`)[0].state, "ready");
});

test("信源分组：跨组与授权拒绝，定时执行，周期、暂停和冷却可恢复", async (t) => {
  const { db, dir, cleanup } = await isolated(t);
  await initialize(db);
  const { sources } = await import("../backend/store.ts");
  const host = "127.0.0.1:3071",
    access = randomUUID();
  const app = privateApi(db, { port: 3071, build: dir, access, clients: {}, youtube: false, workerOk: () => true });
  cleanup.defer(() => app.close());
  let authorization = "";
  const send = (url: string, payload: object) =>
    app.inject({
      url,
      method: "POST",
      payload,
      headers: { host, origin: "http://" + host, authorization, "content-type": "application/json", "x-radar": "1" },
    });
  const plan = (group: string, ids: number[], action = "start") => send("/api/schedule", { action, group, ids });
  const broad = await addSource(db, { kind: "explore", target: "hn", name: "广域" }, false);
  const direct = await addSource(db, { kind: "hn", target: "spreadsheets", name: "定向" }, false);
  const supply = await addSource(
    db,
    { kind: "rss", target: "https://example.org/updates", name: "动态", supplyOnly: true, authorized: true },
    false,
  );
  const [locked] =
    await db`insert into radar.sources(kind,name,target) values('redditfeed','未批准','r/saas/new') returning id`;
  assert.equal((await plan("broad", [broad])).statusCode, 401);
  assert.equal((await send("/api/ai", {})).statusCode, 401);
  authorization = "Bearer " + (await send("/api/login", { access })).json().session;
  assert.equal(
    (await send("/api/ai", { provider: "openai", version: 1, model: "gpt-4.1-mini", dailyLimit: 10 })).statusCode,
    400,
  );
  assert.equal(
    (await send("/api/ai", { provider: "openai", version: 1, model: "gpt-4.1-mini", dailyLimit: 1, approved: true }))
      .statusCode,
    409,
  );
  const byId = async (id: number) => (await sources(db)).find((s) => s.id === id)!;
  assert.equal((await plan("broad", [broad, direct])).statusCode, 409);
  assert.equal((await plan("targeted", [direct, locked.id])).statusCode, 409);
  assert.equal((await byId(direct)).enabled, false);
  assert.equal((await plan("broad", [broad, broad])).statusCode, 409);
  await db`update radar.sources set trial_ends_at=now()+interval '1 hour',enabled=true where id=${broad}`;
  assert.equal((await plan("broad", [broad])).statusCode, 409);
  await db`update radar.sources set trial_ends_at=now()-interval '1 hour',blocked_until=now()+interval '1 hour' where id=${broad}`;
  assert.equal((await plan("broad", [broad])).statusCode, 200);
  assert.equal((await byId(broad)).intervalHours, 6);
  assert.ok(Date.parse((await byId(broad)).nextAt!) > Date.now() + 3500000);
  assert.equal((await plan("broad", [broad])).statusCode, 409);
  assert.equal((await plan("targeted", [direct])).statusCode, 200);
  const capture = async () => Response.json({ nbHits: 0, hits: [] });
  assert.equal(await runNext(db, { fetcher: capture }), true);
  const once = await byId(direct);
  assert.equal(once.state, "ok");
  assert.equal(once.intervalHours, 24);
  assert.ok(Date.parse(once.nextAt!) > Date.now() + 23 * 3600000);
  await recover(db);
  assert.equal((await byId(direct)).nextAt, once.nextAt);
  assert.equal(await runNext(db, { fetcher: capture }), false);
  await db`update radar.sources set next_at=now() where id=${direct}`;
  assert.equal(await runNext(db, { fetcher: capture }), true);
  assert.equal((await byId(direct)).requests, 2);
  assert.equal((await plan("supply", [supply])).statusCode, 200);
  assert.equal((await byId(supply)).intervalHours, 168);
  assert.equal((await plan("supply", [supply], "pause")).statusCode, 200);
  assert.equal((await byId(supply)).nextAt, null);
  assert.equal((await byId(supply)).enabled, false);
  assert.equal((await byId(broad)).enabled, true);
});

test("私有机会变化：实际确认、批量新关联、原卡证据升级、到期及持久已读；拒绝越权或猜测键", async (t) => {
  const { db, dir, cleanup } = await isolated(t);
  await initialize(db);
  const access = randomUUID();
  const host = "127.0.0.1:3079";
  let app = privateApi(db, { port: 3079, build: dir, access, youtube: false, workerOk: () => false });
  cleanup.defer(() => app.close());
  const post = (url: string, payload: object, authorization = "", origin = "http://" + host) =>
    app.inject({ method:"POST", url, payload, headers:{host,authorization,origin,"x-radar":"1","content-type":"application/json"} });
  const login = async () => "Bearer " + (await post("/api/login", {access})).json().session;
  let auth = await login();
  const get = (authorization = auth) => app.inject({method:"GET",url:"/api/workspace",headers:{host,authorization}});
  const snapshot = async () => {
    const res = await get();
    assert.equal(res.statusCode, 200, res.body);
    return res.json<Dashboard>();
  };
  const evidence = (id: string, title: string, authorKey: string, platform = "hn") => ({
    externalId: id, threadId: id, platform, type: "comment", url:"https://example.org/" + id,
    title, text:"我每周手动核对订单：" + title, authorKey, publishedAt: new Date().toISOString(),
  });
  const add = async (value: ReturnType<typeof evidence>) => {
    const res = await post("/api/evidence", value, auth);
    assert.equal(res.statusCode, 200, res.body);
    return res.json().id as number;
  };
  const fields = {
    title:"实际核实机会", buyer:"工作室", problem:"对账", alternative:"手工", gap:"时间", channel:"公开社区",
    nextStep:"问实际成本", stopRule:"免费方案足够则停", rationale:"待重新核实", decision:"watch",
    reviewOn:"2020-01-01", ratings:{},
  };
  const a = await add(evidence("a","原始困难甲","first"));
  const b = await add(evidence("b","原始困难乙","second"));
  const c = await add(evidence("c","反证丙","third"));
  const created = await post("/api/cards",{...fields,evidenceIds:[a,b,c]},auth);
  assert.equal(created.statusCode,200,created.body);
  const cardId = created.json().id as number;
  const current = async () => (await snapshot()).cards.find((card) => card.id === cardId)!;
  const reviewOne = async (id: number, values: Record<string, unknown> = {}) => {
    const row = (await snapshot()).evidence.find((e) => e.id === id)!;
    const res = await post("/api/evidence/" + id + "/review", {
      revision:row.revision, kind:"pain",level:1,cost:false,confirmed:true,proofFor:null,group:null,resolved:false,
      reason:"实际人工核对这项证据",...values,
    },auth);
    assert.equal(res.statusCode,200,res.body);
  };
  const ack = (key: string, authorization = auth, target = cardId, origin?: string) =>
    post("/api/cards/" + target + "/acknowledge",{key},authorization,origin);
  assert.equal((await get("")).statusCode,401);
  assert.equal((await current()).progress?.events.filter((e) => e.pending).length,1);
  assert.equal((await current()).progress?.events[0].kind,"due");
  assert.equal((await db`select event_key from radar.opportunity_events`).length,0); // GET does not create receipts
  const due = (await current()).progress!.events[0];
  assert.equal((await ack(due.key,"")).statusCode,401);
  assert.equal((await ack(due.key,auth,cardId,"https://other.example.org")).statusCode,403);
  assert.equal((await ack("0".repeat(64))).statusCode,409);
  assert.equal((await ack(due.key)).statusCode,200);
  const auth2 = await login();
  assert.equal((await ack(due.key,auth2)).statusCode,200);
  await reviewOne(a);
  await reviewOne(a,{reason:"第二次核对同一内容，不是新事实"});
  await reviewOne(b,{person:"同一跨平台人工代号"});
  await reviewOne(b,{level:2,proofFor:cardId,person:"同一跨平台人工代号"});
  await reviewOne(b,{level:3,proofFor:cardId,person:"同一跨平台人工代号"});
  await reviewOne(b,{level:4,proofFor:cardId,person:"同一跨平台人工代号",reason:"人工核实本方案试点实际付款的证据"});
  await reviewOne(c,{kind:"counter",level:0,reason:"核实已有替代，仍待评估"});
  let events = (await current()).progress!.events;
  assert.deepEqual(events.filter((e) => e.pending).map((e) => e.kind).sort(),["counter","demand","demand","pilot"]);
  assert.equal(events.filter((e) => e.kind === "intent").length,1);
  assert.equal(events.find((e) => e.kind === "intent")?.pending,false);
  const pilot = events.find((e) => e.kind === "pilot")!;
  assert.equal((await ack(pilot.key)).statusCode,200);
  const [receipt] = await db`select acknowledged_at from radar.opportunity_events where event_key=${pilot.key}`;
  assert.equal((await ack(pilot.key,auth2)).statusCode,200);
  assert.deepEqual((await db`select acknowledged_at from radar.opportunity_events where event_key=${pilot.key}`)[0],receipt);
  // Real process reconstruction of the same private API (session must log in again) preserves the ack.
  await app.close();
  app = privateApi(db, { port:3079,build:dir,access,youtube:false,workerOk:()=>false });
  auth = await login();
  assert.equal((await current()).progress!.events.find((e) => e.key === pilot.key)?.pending,false);
  const x = await add(evidence("x","新关联困难丁","dup","hn"));
  const y = await add(evidence("y","新关联困难戊","dup","github"));
  await reviewOne(x,{person:"新关联同一个人工身份"});
  await reviewOne(y,{person:"新关联同一个人工身份"});
  assert.equal((await current()).progress!.events.filter((e) => e.kind === "demand").length,2);
  const update = async (values: Record<string,unknown> = {}) => {
    const existing = await current();
    const res = await post("/api/cards/" + cardId,{...fields,evidenceIds:[a,b,c,x,y],version:existing.updatedAt,...values},auth);
    assert.equal(res.statusCode,200,res.body);
  };
  await update();
  events = (await current()).progress!.events;
  assert.equal(events.filter((e) => e.kind === "demand").length,3);
  assert.equal(events.find((e) => e.evidenceId === x && e.kind === "demand")?.pending,true);
  assert.ok(!events.some((e) => e.evidenceId === y));
  await update({decision:"paused"});
  assert.equal((await current()).progress!.events.length,0);
  assert.equal((await ack(pilot.key)).statusCode,409);
  await update();
  assert.equal((await current()).progress!.events.find((e) => e.key === pilot.key)?.pending,false);
  const row = (await snapshot()).evidence.find((e) => e.id === b)!;
  assert.equal((await post("/api/evidence/" + b + "/withdraw",{revision:row.revision},auth)).statusCode,200);
  events = (await current()).progress!.events;
  assert.ok(!events.some((e) => e.evidenceId === b));
  assert.equal((await ack(pilot.key)).statusCode,409);
  // 新卡的旧已核事实基线不是事件，解除再关联及上游无关修订复核不能重发。
  const { savePage } = await import("../backend/store.ts");
  const feed = await addSource(db,{name:"离线测试源",kind:"hn",target:"test-workflow"},false);
  const capture = { ...evidence("known","既有已核问题","existing"),type:"comment" as const };
  const saved = await db.begin((tx) => savePage(tx,feed,"hn",[capture],{historical:false}));
  const known = saved.ids.get("known")!;
  await reviewOne(known);
  const baselineCard = (await post("/api/cards",{...fields,title:"既有事实基线",reviewOn:null,evidenceIds:[known]},auth)).json().id as number;
  let old = (await snapshot()).cards.find((row) => row.id === baselineCard)!;
  assert.deepEqual(old.progress!.events,[]);
  const baselineRows = await db`select event_key,occurred_at,acknowledged_at from radar.opportunity_events where card_id=${baselineCard} and baseline`;
  assert.equal(baselineRows.length,2);
  assert.ok(baselineRows.every((r) => r.occurredAt == null && r.acknowledgedAt == null));
  assert.equal((await ack(baselineRows[0].eventKey,auth,baselineCard)).statusCode,409);
  assert.equal((await post("/api/cards/" + baselineCard,{...fields,reviewOn:null,evidenceIds:[],version:old.updatedAt},auth)).statusCode,200);
  old = (await snapshot()).cards.find((row) => row.id === baselineCard)!;
  assert.equal((await post("/api/cards/" + baselineCard,{...fields,reviewOn:null,evidenceIds:[known],version:old.updatedAt},auth)).statusCode,200);
  await db.begin((tx) => savePage(tx,feed,"hn",[{...capture,text:capture.text+"，原文补充标点。"}],{historical:false}));
  await reviewOne(known);
  old = (await snapshot()).cards.find((row) => row.id === baselineCard)!;
  assert.deepEqual(old.progress!.events,[]);
  assert.equal((await db`select event_key from radar.opportunity_events where card_id=${baselineCard} and not baseline`).length,0);
  await reviewOne(known,{level:2,proofFor:baselineCard});
  const upgraded = (await snapshot()).cards.find((row) => row.id === baselineCard)!;
  const intentNotice = upgraded.progress!.events.find((e) => e.kind === "intent")!;
  assert.ok(intentNotice.pending);
  await db`update radar.sources set quarantined=true where id=${feed}`;
  assert.equal((await ack(intentNotice.key,auth,baselineCard)).statusCode,409);
  assert.deepEqual((await snapshot()).cards.find((row) => row.id === baselineCard)?.progress?.events,[]);
  await db`update radar.sources set quarantined=false where id=${feed}`;
  assert.equal((await ack(intentNotice.key,auth,baselineCard)).statusCode,200);
  await db`update radar.sources set quarantined=true where id=${feed}`;
  await db`update radar.sources set quarantined=false where id=${feed}`;
  assert.equal((await snapshot()).cards.find((row) => row.id === baselineCard)?.progress?.events.find((e) => e.key === intentNotice.key)?.pending,false);

  const persisted = await db`select event_key from radar.opportunity_events order by event_key`;
  await get(); await get();
  assert.deepEqual([...(await db`select event_key from radar.opportunity_events order by event_key`)], [...persisted]);
});

test("本机 Agent opt-in 私有只读会话、窄查询和诊断：跨卡与失权、私密/敏感、无写与独立登录边界",async(t)=>{
  const {db,dir,cleanup}=await isolated(t);
  await initialize(db);
  const {savePage,saveCard,review}=await import("../backend/store.ts");
  const feed=await addSource(db,{name:"合成公开反馈",kind:"hn",target:"fixture"},false);
  const denied=await addSource(db,{name:"合成待授权",kind:"rss",target:"https://example.org/feed",authorized:true},false);
  const stamp=new Date().toISOString();
  const raw=(id:string,url:string,body:string,person:string)=>({externalId:id,threadId:id,type:"comment" as const,
    url,title:"合成样本",text:body,authorKey:person,publishedAt:stamp});
  const batch=await db.begin((tx)=>savePage(tx,feed,"hn",[
    raw("a","https://news.ycombinator.com/item?id=123","I manually reconcile invoices every Friday and have to check unmatched entries.","private-alias-a"),
    raw("b","https://news.ycombinator.com/item?id=124","I already paid for this alternative and it works.","private-alias-b"),
    raw("c","https://example.org/report?x=synthetic-secret","I manually verify every delivery.","private-alias-c"),
    raw("d","https://example.org/account/settings","My order export fails repeatedly.","private-alias-d"),
    raw("e","https://example.org/0123456789abcdef1234567890abcdef","I have to fix the reports each week.","private-alias-e"),
    raw("f","https://news.ycombinator.com/item?id=125","I encountered private token=abc in the report.","private-alias-f"),
  ],{historical:false}));
  const invisible=await db.begin((tx)=>savePage(tx,denied,"rss",[raw("hidden","https://example.org/not-shown","I have to reconcile invoices.","private-alias-hidden")],{historical:false}));
  await db`update radar.sources set approved_at=null where id=${denied}`;
  const access=randomUUID(),host="127.0.0.1:3078";
  let generation:string|null=null;
  const app=privateApi(db,{port:3078,build:dir,access,youtube:false,workerOk:()=>false,agentReadGeneration:()=>generation});
  cleanup.defer(()=>app.close());
  const post=(url:string,payload:object,authorization="",origin="http://"+host)=>app.inject({
    method:"POST",url,payload,headers:{host,authorization,origin,"x-radar":"1","content-type":"application/json"}});
  const get=(url:string,authorization="",origin?:string)=>app.inject({method:"GET",url,headers:{host,authorization,...(origin?{origin}:{})}});
  const sign=async(reader=false)=>{
    const res=await post("/api/login",{access,...(reader?{scope:"reader"}:{})});
    assert.equal(res.statusCode,200,res.body);
    return "Bearer "+res.json().session;
  };
  const ui=await sign();
  assert.equal((await post("/api/login",{access,scope:"reader"})).statusCode,403);
  assert.equal((await get("/api/agent/cards",ui)).statusCode,403);
  const inserted=await post("/api/evidence",{...raw("manual","https://news.ycombinator.com/item?id=126","原始私有手工笔记：登录码:1234","private-alias-manual"),platform:"hn"},ui);
  assert.equal(inserted.statusCode,200,inserted.body);
  const manual=inserted.json().id as number;
  const fields={title:"token=abc",buyer:"登录码:1234",problem:"每周对账",alternative:"手工",gap:"重复核对",channel:"公开社区",
    nextStep:"核对一次",stopRule:"已有方案则停止",decision:"watch" as const,rationale:"不允许复制的私有原始日志",reviewOn:null,ratings:{}};
  const other=await db.begin((tx)=>saveCard(tx,{...fields,title:"其他卡",evidenceIds:[batch.ids.get("b")!]}));
  const cardId=await db.begin((tx)=>saveCard(tx,{...fields,evidenceIds:[...batch.ids.values(),...invisible.ids.values(),manual]}));
  const verify=async(id:number,level:1|4,proofFor:number|null)=>{
    const [row]=await db`select revision from radar.evidence where id=${id}`;
    await db.begin((tx)=>review(tx,id,{revision:row.revision,kind:"pain",level,cost:level===4,
      reason:"实际离线人工复核",confirmed:true,proofFor,group:null,resolved:false}));
  };
  await verify(batch.ids.get("a")!,1,null);
  await verify(batch.ids.get("b")!,4,other);
  generation="epoch1";
  const reader=await sign(true);
  assert.equal((await get("/api/workspace",reader)).statusCode,403);
  assert.equal((await post("/api/logout",{},reader)).statusCode,403);
  assert.equal((await post("/api/cards",{...fields,evidenceIds:[]},reader)).statusCode,403);
  assert.equal((await post("/api/demand",{action:"start"},reader)).statusCode,403);
  assert.equal((await get("/api/agent/cards",reader,"https://outside.example.org")).statusCode,403);
  assert.equal((await get("/api/agent/cards?limit=999",reader)).statusCode,400);
  assert.equal((await get("/api/agent/cards?url=https://example.org",reader)).statusCode,400);
  assert.equal((await get("/api/agent/cards")).statusCode,401);
  const before=await db`select event_key,acknowledged_at from radar.opportunity_events order by event_key`;
  const first=await get("/api/agent/cards?limit=1",reader);
  assert.equal(first.statusCode,200,first.body);
  const next=first.json().nextAfter;
  const page=(await get("/api/agent/cards?afterId="+next+"&limit=1",reader)).json();
  assert.equal(page.items[0].id,cardId);
  assert.equal(page.items[0].title,null);
  assert.equal(page.items[0].assessment.highestLevel,1);
  let after=0;
  const refs=[];
  for(let p=0;p<10;p++){
    const res=await get(`/api/agent/cards/${cardId}/evidence?limit=1&afterId=${after}`,reader);
    assert.equal(res.statusCode,200,res.body);
    const value=res.json();
    refs.push(...value.items);
    if(value.nextAfter==null)break;
    after=value.nextAfter;
  }
  assert.ok(refs.some((r)=>r.id===batch.ids.get("a")&&r.excerpt));
  assert.ok(refs.some((r)=>r.id===manual&&r.excerpt===null));
  assert.ok(refs.some((r)=>r.id===batch.ids.get("f")&&r.excerpt===null));
  assert.ok(!refs.some((r)=>["b","c","d","e"].some((id)=>r.id===batch.ids.get(id))||r.id===invisible.ids.get("hidden")));
  assert.doesNotMatch(JSON.stringify(refs),/synthetic-secret|private-alias|原始私有手工笔记|token=abc|登录码:1234|authorKey/);
  const brief=await get("/api/agent/cards/"+cardId+"/brief",reader);
  assert.equal(brief.statusCode,200,brief.body);
  assert.doesNotMatch(brief.body,/token=abc|登录码:1234|不允许复制的私有原始日志|private-alias|实际离线人工复核/);
  assert.match(brief.body,/最高 E1/);
  const events=await get("/api/agent/cards/"+cardId+"/changes",reader);
  assert.equal(events.statusCode,200,events.body);
  assert.ok(events.json().items.some((r:{kind:string})=>r.kind==="demand"));
  assert.doesNotMatch(events.body,/eventKey|acknowledgedAt/);
  const diag=await get("/api/diagnostics",reader);
  assert.equal(diag.statusCode,200,diag.body);
  assert.equal(diag.json().workerOnline,false);
  assert.equal(diag.json().demand.exactEligibleUnprocessed,null);
  assert.equal(diag.json().model.remoteOnline,null);
  assert.equal(diag.json().model.supplierCharge,null);
  assert.doesNotMatch(diag.body,/baseUrl|keyBaseUrl|private-alias|synthetic-secret/);
  assert.deepEqual([...(await db`select event_key,acknowledged_at from radar.opportunity_events order by event_key`)],[...before]);
  assert.equal((await get("/api/mcp",reader)).statusCode,403);
  generation=null;
  assert.equal((await get("/api/agent/cards",reader)).statusCode,403);
  generation="epoch2";
  assert.equal((await get("/api/agent/cards",reader)).statusCode,401);
  const newer=await sign(true);
  generation="epoch3";
  assert.equal((await get("/api/agent/cards",newer)).statusCode,401);
  const last=await sign(true);
  for(let i=0;i<9;i++)await sign(true);
  assert.equal((await get("/api/diagnostics",last)).statusCode,401);
  assert.equal((await get("/api/workspace",ui)).statusCode,200);
});

test("整流授权与默认用途、状态提交通知、证据池按需全库筛选及稳定分页",async t=>{
  const {db,dir,cleanup}=await isolated(t);
  await initialize(db);
  const {savePage}=await import("../backend/store.ts");
  const base={kind:"rss",target:"https://example.org/whole.rss",name:"合成整流",authorized:true,broadIntake:true};
  const broad=await addSource(db,base,false);
  const precise=await addSource(db,{...base,target:"https://example.org/filtered.rss",query:"inventory",broadIntake:false},false);
  const denied=await addSource(db,{...base,target:"https://example.org/denied.rss"},false);
  await assert.rejects(addSource(db,{...base,broadIntake:false},false),/已存在/);
  await assert.rejects(addSource(db,{...base,target:"https://example.org/invalid.rss",authorized:false},false),/确认/);
  const [before]=await db`select broad_intake,enabled,interval_hours from radar.sources where id=${broad}`;
  assert.deepEqual({...before},{broadIntake:true,enabled:false,intervalHours:0});
  const oldWhole=await addSource(db,{...base,target:"https://example.org/existing.rss",broadIntake:false,intervalHours:24},false);
  await db`update radar.sources set enabled=true,next_at=now()+interval '1 day' where id=${oldWhole}`;
  const now=new Date(Date.now()-86400000).toISOString();
  const raw=(n:string,title:string)=>({externalId:n,threadId:n,type:"post" as const,url:"https://example.org/"+n,title,text:title,publishedAt:now,authorKey:null});
  const first=await db.begin(tx=>savePage(tx,broad,"rss",[raw("old","rare 100%_ marker"),...Array.from({length:65},(_,i)=>raw("later"+i,i===0?"ÉDITION · 店铺对账":i===1?"Kilo · 普通手工": "Different raw intake "+i))],{historical:false}));
  await db.begin(tx=>savePage(tx,precise,"rss",[raw("old","rare 100%_ marker")],{historical:false}));
  await db.begin(tx=>savePage(tx,denied,"rss",[raw("hidden","rare 100%_ marker hidden")],{historical:false}));
  await db`update radar.sources set approved_at=null where id=${denied}`;
  await db`update radar.evidence set discovered_at=now()-interval '3 days' where id=${first.ids.get("old")!}`;
  const host="127.0.0.1:3078",access=randomUUID();
  const app=privateApi(db,{port:3078,build:dir,access,youtube:false,workerOk:()=>true,agentReadGeneration:()=>"test"});
  cleanup.defer(()=>app.close());
  const login=(scope?:"reader")=>app.inject({method:"POST",url:"/api/login",headers:{host,origin:"http://"+host,"x-radar":"1","content-type":"application/json"},payload:{access,...(scope?{scope}:{})}});
  const ui="Bearer "+(await login()).json().session,reader="Bearer "+(await login("reader")).json().session;
  const get=(url:string,authorization=ui)=>app.inject({method:"GET",url,headers:{host,authorization}});
  assert.equal((await get("/api/workspace/status","")).statusCode,401);
  assert.equal((await get("/api/pool/context",reader)).statusCode,403);
  assert.equal((await get("/api/evidence/page",reader)).statusCode,403);
  const purpose=(id:number,authorization=ui,payload={broadIntake:true,expected:false})=>app.inject({method:"POST",url:"/api/sources/"+id+"/purpose",headers:{host,authorization,origin:"http://"+host,"x-radar":"1","content-type":"application/json"},payload});
  const saved=(await db`select to_jsonb(s)-'broad_intake' as data from radar.sources s where id=${oldWhole}`)[0].data;
  assert.equal((await purpose(oldWhole,reader)).statusCode,403);
  assert.equal((await purpose(precise)).statusCode,409);
  assert.equal((await purpose(denied)).statusCode,409);
  assert.equal((await purpose(oldWhole)).statusCode,200);
  assert.deepEqual((await db`select to_jsonb(s)-'broad_intake' as data from radar.sources s where id=${oldWhole}`)[0].data,saved);
  assert.equal((await db`select broad_intake from radar.sources where id=${oldWhole}`)[0].broadIntake,true);
  assert.equal((await purpose(oldWhole)).statusCode,409);
  assert.equal((await purpose(oldWhole,ui,{broadIntake:false,expected:true})).statusCode,200);
  const context=(await get("/api/pool/context")).json();
  assert.equal(context.poolOnly,true);assert.equal(context.poolCount,66);
  assert.deepEqual(context.evidence,[]);
  const result=await get("/api/evidence/page?q=100%25_&state=intake&limit=1");
  assert.equal(result.statusCode,200,result.body);
  assert.deepEqual(result.json().items.map((x:{id:number})=>x.id),[first.ids.get("old")]);
  for(const [term,id] of [["édition","later0"],["店铺对账","later0"],["kilo","later1"]]){
    const unicode=await get("/api/evidence/page?q="+encodeURIComponent(term)+"&limit=2");
    assert.equal(unicode.statusCode,200,unicode.body);
    assert.deepEqual(unicode.json().items.map((x:{id:number})=>x.id),[first.ids.get(id)]);
  }
  const seen:number[]=[];
  let cursor:null|string=null;
  do{
    const res=await get("/api/evidence/page?state=intake&limit=12"+(cursor?"&cursor="+encodeURIComponent(cursor):""));
    assert.equal(res.statusCode,200,res.body);
    const page=res.json();
    seen.push(...page.items.map((e:{id:number})=>e.id));cursor=page.nextCursor;
  }while(cursor);
  assert.equal(seen.length,66);assert.equal(new Set(seen).size,66);
  const {readEvidencePage,evidencePageQuery}=await import("../backend/evidence-page.ts");
  // The anchor moves within a batch sharing an exact discovered_at. Keep a
  // fixed explicit version to reproduce the interval before NOTIFY delivery.
  const equal=await db`select id from radar.evidence where external_id in ('later2','later3','later4')`;
  const tie=equal.map(x=>x.id as number);
  await db`update radar.evidence set discovered_at='2026-12-01T10:00:00.123456Z',
    published_at=case when id=${tie[0]} then '2026-11-30T00:00:00.222223Z'::timestamptz
      when id=${tie[1]} then '2026-11-30T00:00:00.222222Z'::timestamptz else null end where id=any(${tie}::int[])`;
  const query={ids:tie.join(","),limit:"1"};
  const a=await readEvidencePage(db,evidencePageQuery.parse(query));
  assert.equal(a.items[0].id,tie[0]);
  const b=await readEvidencePage(db,evidencePageQuery.parse({...query,cursor:a.nextCursor!}));
  assert.equal(b.items[0].id,tie[1]);
  const c=await readEvidencePage(db,evidencePageQuery.parse({...query,cursor:b.nextCursor!}));
  assert.equal(c.items[0].id,tie[2]);
  await db`update radar.evidence set published_at='2026-12-01T00:00:00.444444Z' where id=${tie[1]}`;
  await assert.rejects(readEvidencePage(db,evidencePageQuery.parse({...query,cursor:b.nextCursor!})),/排序时间已变化/);
  await db`update radar.evidence set published_at=null,
    discovered_at=case when id=${tie[0]} then '2026-12-01T10:00:00.123457Z'::timestamptz
      when id=${tie[1]} then '2026-12-01T10:00:00.123456Z'::timestamptz else '2026-12-01T10:00:00.123455Z'::timestamptz end
    where id=any(${tie}::int[])`;
  const exact=await readEvidencePage(db,evidencePageQuery.parse(query));
  assert.equal(exact.items[0].id,tie[0]);
  const adjacent=await readEvidencePage(db,evidencePageQuery.parse({...query,cursor:exact.nextCursor!}));
  assert.equal(adjacent.items[0].id,tie[1]);
  const last=await readEvidencePage(db,evidencePageQuery.parse({...query,cursor:adjacent.nextCursor!}));
  assert.equal(last.items[0].id,tie[2]);
  const sample=(await get("/api/evidence/page?limit=1")).json();
  assert.equal((await get("/api/evidence/page?limit=1&q=changed&cursor="+sample.nextCursor)).statusCode,400);
  const status=async()=>{const r=await get("/api/workspace/status");assert.equal(r.statusCode,200,r.body);return r.json();};
  await new Promise(r=>setTimeout(r,50));
  const start=await status();
  await db`update radar.sources set state='running' where id=-1`;
  await new Promise(r=>setTimeout(r,50));
  assert.equal((await status()).version,start.version);
  await db.begin(async tx=>{await tx`update radar.sources set state='running' where id=${broad}`;throw new Error("rollback");}).catch(()=>{});
  await new Promise(r=>setTimeout(r,50));
  assert.equal((await status()).version,start.version);
  await db`update radar.sources set state='running' where id=${broad}`;
  let changed=await status();
  for(let i=0;i<20&&changed.version===start.version;i++){await new Promise(r=>setTimeout(r,25));changed=await status();}
  assert.notEqual(changed.version,start.version);assert.equal(changed.working,true);
  await db`update radar.sources set quarantined=true where id=${broad}`;
  const visible=(await get("/api/evidence/page?state=intake")).json();
  assert.deepEqual(visible.items,[]);
  // The shared lawful original remains accessible via precise origin only.
  assert.equal((await get("/api/evidence/"+first.ids.get("old"))).statusCode,200);
  assert.equal((await get("/api/evidence/"+first.ids.get("later0"))).statusCode,404);
});

test("发现中心独立背景、当前原文单例、人工二例与反证、失权草稿和真实预填授权",async t=>{
  const {db,dir,cleanup}=await isolated(t);
  await initialize(db);
  const {savePage,review}=await import("../backend/store.ts");
  const {saveMarketPage}=await import("../backend/market-context.ts");
  const {collectPage}=await import("../backend/collect.ts");
  const {readDiscoveryOverview}=await import("../backend/discovery-center.ts");
  const empty=await readDiscoveryOverview(db,false);
  assert.equal(empty.raw.status,"unavailable");assert.deepEqual(empty.brief.items,[]);

  const target="https://example.org/discovery.rss",contextTarget="https://example.org/market.rss";
  const broad=await addSource(db,{name:"合成未知场景",kind:"rss",target,authorized:true,broadIntake:true},false);
  const second=await addSource(db,{name:"第二原文来源",kind:"rss",target:"https://another.example.org/discovery.rss",authorized:true,broadIntake:true},false);
  const contextBase={name:"合成政策背景",kind:"rss",target:contextTarget,authorized:true,marketContext:true,supplyOnly:true};
  const context=await addSource(db,contextBase,false);
  const syndicated=await addSource(db,{...contextBase,target:"https://another.example.org/context.rss"},false);
  await assert.rejects(addSource(db,{...contextBase,target:"https://example.org/denied.rss",authorized:false},false),/确认/);
  await assert.rejects(addSource(db,{...contextBase,target:"https://example.org/invalid.rss",supplyOnly:false},false),/背景/);
  await assert.rejects(addSource(db,{...contextBase,target:"https://example.org/conflict.rss",broadIntake:true},false),/背景|整流/);
  const stamp=new Date().toISOString();
  const rss=`<rss><channel><item><guid>article-a</guid><title>Unfamiliar workshop workflow marker</title><link>https://example.org/a</link>
    <pubDate>${stamp}</pubDate><author>alias-a</author><description>I have to hand-sort pottery samples every week; this takes hours.</description></item>
    <item><guid>article-b</guid><title>Market change bulletin across workshops</title><link>https://example.org/b</link><pubDate>${stamp}</pubDate><description>Context bulletin illustrates a change.</description></item></channel></rss>`;
  const fake=async()=>new Response(rss);
  const sample=await collectPage({kind:"rss",target,query:"",cursor:{}},{fetcher:fake});
  const before=await db.begin(tx=>savePage(tx,broad,"rss",[{...sample.items[0],kind:"noise",level:0}],{historical:false}));
  const a=before.ids.get(sample.items[0].externalId)!;
  let network=0,evidenceRuns=0;
  const snapshots=()=>db`select (select count(*) from radar.demand_reviews) demand,(select count(*) from radar.product_research) studies,
    (select count(*) from radar.inquiries) inquiries,(select count(*) from radar.receipts) receipts,(select count(*) from radar.receipt_attempts) attempts`;
  const host="127.0.0.1:3078",access=randomUUID();
  let held:Promise<void>|null=null,entered:()=>void=()=>{};
  const app=privateApi(db,{port:3078,build:dir,access,youtube:false,workerOk:()=>true,agentReadGeneration:()=>"synthetic",
    clients:{fetcher:async(input)=>{
      network++;
      if(String(input).includes("hn.algolia.com")){
        entered();if(held)await held;
        return Response.json({nbHits:1,hits:[{objectID:"12345",story_id:123,created_at:stamp,author:"synthetic",comment_text:"synthetic preview should not be exposed"}]});
      }
      return new Response(rss);
    }}});
  cleanup.defer(()=>app.close());
  const post=(url:string,payload:object,authorization="")=>app.inject({method:"POST",url,payload,headers:{host,authorization,origin:"http://"+host,"x-radar":"1","content-type":"application/json"}});
  const ui="Bearer "+(await post("/api/login",{access})).json().session;
  const reader="Bearer "+(await post("/api/login",{access,scope:"reader"})).json().session;
  const get=(url:string,authorization=ui)=>app.inject({method:"GET",url,headers:{host,authorization}});
  assert.equal((await get("/api/discovery/overview","")).statusCode,401);
  for(const path of ["overview","context","directions","brief"])assert.equal((await get("/api/discovery/"+path,reader)).statusCode,403);
  const initial=(await get("/api/discovery/overview")).json();
  assert.equal(initial.raw.status,"unobserved");
  assert.equal(initial.raw.counts.total,1);
  assert.ok(initial.brief.items.some((i:{id:number;type:string})=>i.type==="raw"&&i.id===a));
  const rawView=(await get("/api/evidence/page?state=explore")).json();
  assert.ok(rawView.items.some((e:{id:number;kind:string})=>e.id===a&&e.kind==="noise"));
  // Same captured singleton would not enter the old grouped-topic index.
  assert.ok(!(await dashboard(db,false)).topics?.some(t=>t.ids.includes(a)));
  await db`insert into radar.source_runs(source_id,started_at,finished_at,outcome) values(${second},now(),now(),'error')`;
  const incomplete=(await get("/api/discovery/overview")).json();
  assert.equal(incomplete.raw.status,"incomplete");
  assert.equal(incomplete.raw.counts.total,1);
  // Coverage is by actual completion time, including an overlapping batch
  // that began before the Beijing calendar day.
  const {beijingMidnight,beijingDate}=await import("@aihot/contracts/time");
  const midnight=beijingMidnight(beijingDate(new Date()));
  await db`insert into radar.source_runs(source_id,started_at,finished_at,outcome)
    values(${broad},${new Date(midnight.getTime()-3600000)},${midnight},'complete')`;
  const across=(await get("/api/discovery/overview")).json();
  assert.equal(across.raw.completeSources,1);
  assert.equal(across.sources.find((s:{id:number})=>s.id===broad).complete,1);



  const confirm=async(evidenceId:number,kind:"pain"|"counter",person:string,resolved=false)=>{
    const [r]=await db`select revision from radar.evidence where id=${evidenceId}`;
    await db.begin(tx=>review(tx,evidenceId,{revision:r.revision,kind,level:kind==="pain"?1:0,cost:false,
      confirmed:true,proofFor:null,group:null,reason:resolved?"核实免费现成替代的适用性":"已核原文具体任务",person,resolved}));
  };
  await confirm(a,"pain","same-a");
  const beforeContext=await db`select to_jsonb(e) as data from radar.evidence e where id=${a}`;
  const oldJobs=await snapshots();
  await setSource(db,context,"sync");
  assert.equal(await runNext(db,{fetcher:async()=>{network++;return new Response(rss);}},()=>evidenceRuns++),true);
  assert.equal(evidenceRuns,0);
  assert.deepEqual([...(await snapshots())],[...oldJobs]);
  assert.deepEqual([...(await db`select to_jsonb(e) as data from radar.evidence e where id=${a}`)],[...beforeContext]);
  assert.equal((await db`select count(*)::int n from radar.market_context_items where source_id=${context}`)[0].n,2);
  const fromContextToRaw=await db.begin(tx=>savePage(tx,broad,"rss",[sample.items[1]],{historical:false}));
  const [original]=await db`select supply_locked from radar.evidence where id=${fromContextToRaw.ids.get(sample.items[1].externalId)!}`;
  assert.equal(original.supplyLocked,false);
  await db.begin(tx=>saveMarketPage(tx,syndicated,[{...sample.items[0],url:"https://another.example.org/reprint",externalId:"reprint"},{...sample.items[0],externalId:"same-canonical"}],false));
  const contextPage=(await get("/api/discovery/context")).json();
  const merged=contextPage.items.find((i:{title:string})=>i.title===sample.items[0].title);
  assert.ok(merged);
  assert.equal(merged.observations,3);assert.equal(merged.urls,2);assert.equal(merged.sourceCount,2);
  assert.equal((await get("/api/discovery/overview")).json().context.completeSources,1);
  const full=await dashboard(db,false);
  assert.ok(full.sourceQuality!.periods.every(p=>p.sources.every(s=>s.sourceId!==context&&s.sourceId!==syndicated)));
  assert.match(full.report,/市场背景覆盖（非买家证据）/);

  const created=await post("/api/discovery/directions",{title:"Sensitive old anchor marker",query:"old-query-marker",evidenceId:a},ui);
  assert.equal(created.statusCode,200,created.body);
  const direction=created.json().id;
  const list=async()=>{const r=await get("/api/discovery/directions");assert.equal(r.statusCode,200,r.body);return r.json().items.find((d:{id:number})=>d.id===direction);};
  let item=await list();assert.equal(item.assessment.independentCases,1);
  const secondItems=await db.begin(tx=>savePage(tx,second,"rss",[
    {externalId:"second-case",threadId:"second-case",type:"post",url:"https://another.example.org/second",title:"Other actual task",text:"We label ceramics again at every weekly batch.",authorKey:"different",publishedAt:stamp},
    {externalId:"free-alternative",threadId:"free-alternative",type:"post",url:"https://another.example.org/free",title:"Free built-in workaround",text:"A free built-in workflow can handle this.",authorKey:"other",publishedAt:stamp},
  ],{historical:false}));
  const b=secondItems.ids.get("second-case")!,c=secondItems.ids.get("free-alternative")!;
  await confirm(b,"pain","same-b");
  await confirm(c,"counter","other",true);
  async function mutate(payload:object){
    const r=await post("/api/discovery/directions/"+direction,{version:item.version,...payload},ui);
    assert.equal(r.statusCode,200,r.body);item=await list();
  }
  await mutate({action:"link",evidenceId:b});
  assert.equal(item.assessment.independentCases,2);
  await mutate({action:"link",evidenceId:c});
  assert.equal(item.assessment.freeAlternatives,1);
  assert.equal((await db`select count(*)::int n from radar.cards`)[0].n,0);
  const guard={id:direction,version:item.version};
  const draft=await get("/api/discovery/directions/"+direction+"/prefill?version="+guard.version);
  assert.equal(draft.statusCode,200,draft.body);assert.equal(draft.json().query,"old-query-marker");
  const beforeExternal=network;
  await db`update radar.sources set approved_at=null where id=${broad}`;
  item=await list();assert.equal(item.title,null);assert.equal(item.query,null);assert.equal(item.evidence.length,2);assert.equal(item.needsFreshText,true);
  assert.doesNotMatch((await get("/api/discovery/overview")).body,/Sensitive old anchor marker|old-query-marker/);
  assert.equal((await get("/api/discovery/directions/"+direction+"/prefill?version="+guard.version)).statusCode,409);
  const draftSource={kind:"hn",name:"Guarded precise",target:"ordinary search",directionGuard:guard};
  assert.equal((await post("/api/sources/preview",draftSource,ui)).statusCode,409);
  assert.equal((await post("/api/sources",draftSource,ui)).statusCode,409);
  assert.equal(network,beforeExternal);
  await mutate({action:"detachUnavailable"});assert.equal(item.title,null);
  await mutate({action:"link",evidenceId:b});assert.equal(item.title,null);
  await mutate({action:"update",title:"Fresh task hypothesis",query:"new task wording",freshText:true});
  assert.equal(item.title,"Fresh task hypothesis");assert.equal(item.assessment.independentCases,1);
  const afterGuard={id:direction,version:item.version};
  const configured=await post("/api/sources",{...draftSource,target:"new task wording",directionGuard:afterGuard},ui);
  assert.equal(configured.statusCode,200,configured.body);
  assert.equal((await db`select enabled from radar.sources where id=${configured.json().id}`)[0].enabled,false);
  assert.equal(network,beforeExternal);
  // An explicitly approved request already in flight is not retried, but
  // its result must not return after source permission was revoked.
  let release=()=>{};
  held=new Promise<void>(r=>{release=r;});
  const started=new Promise<void>(r=>{entered=r;});
  const preview=post("/api/sources/preview",{...draftSource,target:"new task wording",directionGuard:afterGuard},ui);
  let timeout:ReturnType<typeof setTimeout>|undefined;
  try{
    await Promise.race([started,new Promise<never>((_r,reject)=>{timeout=setTimeout(()=>reject(new Error("guarded preview did not start")),2000);})]);
    await db`update radar.sources set approved_at=null where id=${second}`;
  }finally{clearTimeout(timeout);release();}
  const stale=await preview;
  assert.equal(stale.statusCode,409,stale.body);
  assert.equal(stale.json().items,undefined);
  assert.doesNotMatch(stale.body,/synthetic preview should not be exposed/);
  assert.equal(network,beforeExternal+1);
  await db`update radar.sources set approved_at=null where id=${context}`;
  const remaining=(await get("/api/discovery/context")).json().items;
  assert.ok(remaining.every((r:{references:{sourceId:number}[]})=>r.references.every(ref=>ref.sourceId!==context)));
  const brief=await get("/api/discovery/brief");
  assert.equal(brief.statusCode,200,brief.body);assert.doesNotMatch(brief.body,/Sensitive old anchor marker|old-query-marker/);
});
