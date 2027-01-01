import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import undici from "undici";
import { DEFAULT_BASE_URL, normalizeBaseUrl, validModel } from "../openai.ts";
import {
  aiSettings,
  cloudDemand,
  cloudSearch,
  cloudStudy,
  configureAI,
  demandModel,
  researchModel,
} from "../backend/ai.ts";
import { gptBlocks, gptJson, gptKeyReady, reviewGpt } from "../backend/gpt.ts";
import { connect, initialize } from "../backend/store.ts";
import { startDb, stopDb } from "../scripts/db.ts";

const model = "gpt-4.1-mini";
const sensitive = "non-public-test-text";

async function isolated(t: TestContext) {
  const base = resolve(import.meta.dirname, "../../../.data/opportunity-radar");
  mkdirSync(base, { recursive: true, mode: 0o700 });
  assert.equal(realpathSync.native(base), base);
  const dir = mkdtempSync(join(base, "gpt-check-"));
  const file = join(dir, "openai.key");
  const secret = "sk-" + randomUUID();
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
  await initialize(db);

  const sent: string[] = [];
  const mock: { respond: () => Response | Promise<Response> } = { respond: () => Response.json({}) };
  const fake: typeof fetch = async (url, options) => {
    assert.equal(String(url), "https://api.openai.com/v1/chat/completions");
    assert.equal(options?.method, "POST");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal);
    assert.ok(new Headers(options.headers).get("authorization") === "Bearer " + secret);
    const params = JSON.parse(String(options.body));
    assert.equal(params.store, false);
    assert.ok(params.max_completion_tokens > 0);
    assert.equal(params.model, model);
    assert.equal(params.response_format.type, "json_object");
    assert.ok(!("tools" in params));
    sent.push(params.messages[1].content);
    return mock.respond();
  };
  t.mock.method(globalThis, "fetch", fake);
  function reply(data: unknown) {
    mock.respond = () =>
      Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(data) } }] });
  }
  const approve = async (dailyLimit: number) =>
    configureAI(db, { provider: "openai", model, dailyLimit, approved: true, version: (await aiSettings(db)).version });
  return { db, file, secret, mock, sent, reply, approve };
}

test("GPT 专库：授权、并发预算、复用、拒绝、输出过滤与未知冻结", async (t) => {
  const { db, file, secret, mock, sent, reply, approve } = await isolated(t);
  const run = (i: number, limit = 1) =>
    gptJson(db, model, limit, "demand", "Choose one.", { i, sensitive }, (data) => {
      if ((data as { choice: string }).choice !== "A") throw new Error(sensitive);
      return { choice: "A" };
    });
  await assert.rejects(approve(1), /密钥/);
  writeFileSync(file + ".tmp", secret, { mode: 0o600 });
  symlinkSync(file + ".tmp", file);
  await assert.rejects(run(1), /密钥/);
  unlinkSync(file);
  writeFileSync(file, secret, { mode: 0o600 });
  assert.equal(gptKeyReady(db), true);
  await assert.rejects(run(1), /上限/);
  await approve(1);
  await assert.rejects(run(1, 2), /授权/);
  assert.equal(sent.length, 0);
  reply({ choice: "A", extra: secret });
  const race = await Promise.allSettled([run(1), run(2)]);
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
  const first = race[0].status === "fulfilled" ? 1 : 2;
  assert.deepEqual(await run(first), { choice: "A" });
  await assert.rejects(run(3 - first), /上限/);
  assert.equal(sent.length, 1);
  await approve(10);
  mock.respond = () => new Response(secret, { status: 401 });
  await assert.rejects(run(3 - first, 10), /拒绝/);
  const [denied] = await reviewGpt(db);
  assert.equal(denied.httpStatus, 401);
  assert.equal((await aiSettings(db)).unknown, 1);
  await assert.rejects(run(3, 10), /拒绝/);
  await assert.rejects(reviewGpt(db, 0), /编号/);
  await assert.rejects(reviewGpt(db, denied.id + 1), /不存在/);
  assert.equal(sent.length, 2);
  assert.ok((await reviewGpt(db, denied.id))[0].reviewedAt);
  await assert.rejects(reviewGpt(db, denied.id), /已核对/);
  await assert.rejects(run(3 - first, 10), /不重发/);
  assert.equal(await gptBlocks(db), 0);
  reply({ choice: sensitive });
  await assert.rejects(run(3, 10), /校验/);
  await assert.rejects(run(3, 10), /校验/);
  assert.equal(sent.length, 3);
  mock.respond = () => {
    throw new Error(sensitive + secret);
  };
  await assert.rejects(run(4, 10), /计费未知/);
  await assert.rejects(run(4, 10), /计费未知/);
  await assert.rejects(run(5, 10), /未知回执/);
  assert.equal(sent.length, 4);
  const receipts = await db`select * from radar.receipts order by id`;
  const attempts = await db`select * from radar.receipt_attempts order by id`;
  assert.deepEqual(
    receipts.map((r) => r.status),
    ["completed", "failed", "completed", "unknown"],
  );
  assert.equal(attempts.length, 4);
  assert.ok(!JSON.stringify([receipts, attempts]).includes(secret));
  assert.ok(!JSON.stringify([receipts, attempts]).includes(sensitive));
  assert.equal((await aiSettings(db)).unknown, 1);
  await assert.rejects(approve(10), /账单/);
  const [pending] = await reviewGpt(db);
  assert.equal(pending.status, "unknown");
  assert.equal(pending.baseUrl, DEFAULT_BASE_URL);
  assert.deepEqual(Object.keys(pending).sort(), [
    "baseUrl",
    "createdAt",
    "httpStatus",
    "id",
    "model",
    "purpose",
    "reviewedAt",
    "status",
  ]);
  await reviewGpt(db, pending.id);
  assert.equal(await gptBlocks(db), 0);
  await assert.rejects(run(4, 10), /计费未知/);
  reply({ choice: "A" });
  assert.deepEqual(await run(5, 10), { choice: "A" });
  assert.equal(sent.length, 5);
  assert.equal((await aiSettings(db)).used, 5);
});

test("GPT 三类任务只保存校验后的枚举与编号；不追随重定向", async (t) => {
  const { db, file, secret, mock, sent, reply, approve } = await isolated(t);
  writeFileSync(file, secret, { mode: 0o600 });
  await approve(10);
  const settings = await aiSettings(db);
  const signal = new AbortController().signal;
  const text = "I have to check shipping labels every week.";
  const example = { id: 123, text };
  const input = { task: "核验", buyer: sensitive, proposal: "离线复核", examples: [example] };
  reply({ votes: [{ row: 0, kind: "repeat", action: "verify", object: 0 }] });
  const tags = await cloudDemand(db, settings, [{ text, options: ["shipping labels"] }], signal);
  assert.equal(tags[0].kind, "repeat");
  reply({ indices: [0] });
  assert.equal((await cloudSearch(db, settings, [example], signal)).length, 1);
  reply({ votes: { A: "A" }, primary: "A", opposite: null, alternative: "B", trial: "C", risk: "D" });
  assert.deepEqual((await cloudStudy(db, settings, input, signal)).refs, [123]);
  assert.equal(sent.length, 3);
  assert.ok(!sent.some((s) => s.includes(sensitive) || s.includes(secret)));
  const receipts = await db`select * from radar.receipts order by id`;
  assert.deepEqual(
    receipts.map((r) => r.purpose),
    ["demand", "search", "research"],
  );
  assert.ok(!JSON.stringify(receipts).includes("shipping"));
  mock.respond = () => Response.redirect("https://example.invalid/", 302);
  const next = [{ ...example, text: "I need invoice matching every morning." }];
  await assert.rejects(cloudSearch(db, settings, next, signal), /计费未知/);
  assert.equal(sent.length, 4);
});

test("GPT 不能核销在途请求；空拒绝正文也会熔断；崩溃遗留占位不重发", async (t) => {
  const { db, file, secret, mock, sent, approve } = await isolated(t);
  writeFileSync(file, secret, { mode: 0o600 });
  await approve(10);
  const run = (n: number) => gptJson(db, model, 10, "search", "Choose one.", { n }, () => [0]);
  for (const status of [401, 403, 429]) {
    mock.respond = () => new Response(null, { status });
    await assert.rejects(run(status), /拒绝/);
    await assert.rejects(run(6), /拒绝/);
    const [record] = await reviewGpt(db);
    assert.equal(record.httpStatus, status);
    await reviewGpt(db, record.id);
    await assert.rejects(run(status), /不重发/);
  }
  assert.equal(sent.length, 3);
  const start = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<Response>();
  mock.respond = () => {
    start.resolve();
    return finish.promise;
  };
  const running = run(7);
  await start.promise;
  const [record] = await reviewGpt(db);
  assert.equal(record.status, "pending");
  try {
    await db`update radar.receipts set updated_at=now()-interval '11 minutes' where id=${record.id}`;
    await assert.rejects(reviewGpt(db, record.id), /在途/);
  } finally {
    finish.resolve(new Response(null, { status: 403 }));
    await assert.rejects(running, /拒绝/);
  }
  // 模拟进程退出后遗留的 pending，不退额度、不重放。
  await db`update radar.receipts set status='pending' where id=${record.id}`;
  await assert.rejects(reviewGpt(db, record.id), /在途/);
  await db`update radar.receipts set updated_at=now()-interval '11 minutes' where id=${record.id}`;
  await reviewGpt(db, record.id);
  await assert.rejects(run(7), /未知/);
  assert.equal(await gptBlocks(db), 0);
  assert.equal(sent.length, 4);
});

test("切换 GPT 后旧页面不能发起外呼，私密原文与姓名不能外发", async (t) => {
  const { db, file, secret, approve, sent } = await isolated(t);
  const { startDemand } = await import("../backend/demand-worker.ts");
  const { submitInquiries } = await import("../backend/inquiry-worker.ts");
  writeFileSync(file, secret, { mode: 0o600 });
  const before = await aiSettings(db);
  await approve(3);
  const settings = await aiSettings(db);
  await assert.rejects(startDemand(db, undefined, undefined, before.version), /设置已变更/);
  await assert.rejects(startDemand(db), /设置已变更/);
  await assert.rejects(submitInquiries(db, { action: "start", aiVersion: before.version }, true), /设置已变更/);
  await assert.rejects(configureAI(db, { provider: "local", version: before.version }), /设置已更新/);
  const signal = new AbortController().signal;
  for (const quote of [
    "My PIN is 9876. I cannot file reports.",
    "I'm Alice Smith, my customer ID is AB-5531.",
    "My account number is 1234 and I need an export.",
  ]) {
    await assert.rejects(cloudDemand(db, settings, [{ text: quote, options: [] }], signal));
    await assert.rejects(
      cloudStudy(
        db,
        settings,
        { task: "核验", proposal: "核对", buyer: "", examples: [{ id: 1, text: quote }] },
        signal,
      ),
    );
  }
  assert.deepEqual(
    await cloudSearch(
      db,
      settings,
      [{ id: 1, text: "I need help reviewing alice smith records every Friday." }],
      signal,
    ),
    [],
  );
  await configureAI(db, { provider: "local", version: settings.version });
  assert.equal((await aiSettings(db)).dailyLimit, 0);
  assert.equal(sent.length, 0);
});

test("兼容接口：服务基址和模型编号不接受凭据、内网或路径穿越", () => {
  assert.equal(normalizeBaseUrl("https://api.openai.com/"), DEFAULT_BASE_URL);
  assert.equal(
    normalizeBaseUrl("https://GATEWAY.example.com:8443/custom/v1/chat/completions/"),
    "https://gateway.example.com:8443/custom/v1",
  );
  for (const raw of [
    "file:///tmp/test",
    "http://gateway.example.com/v1",
    "https://localhost:8080/v1",
    "https://127.0.0.1",
    "https://0x7f000001",
    "https://[::1]/v1",
    "https://g.internal/v1",
    "https://user:pass@example.com/v1",
    "https://example.com/?apiKey=x",
    "https://example.com/#fragment",
    "https://example.com/a/../v1",
    "https://example.com/v1%2F..",
    "https://example.com/sk-secret",
    "https://localhost.",
  ]) {
    assert.equal(normalizeBaseUrl(raw), null, raw);
  }
  assert.equal(normalizeBaseUrl("https://gateway.example.com/v1/chat/completions/chat/completions"), null);
  assert.ok(validModel("Vendor/Model_v2.5:free"));
  for (const value of ["", "sk-demo", "https://key?token=x", "model\\n\\r", "a".repeat(129)])
    assert.equal(validModel(value), false);
});

test("兼容网关：同名模型的基址、密钥、授权和缓存各自绑定，跨站共用总额度", async (t) => {
  const { db, file, secret, sent } = await isolated(t);
  const gateway = join(file, "..", "openai-compatible.json");
  const first = "https://gateway.example.com/compatible/v1",
    second = "https://gateway.example.com/alternate/v1";
  const apiKey = "demo." + randomUUID(),
    custom = "Vendor/Model_v2.5:free";
  const choose = async (baseUrl: string, model = custom) =>
    configureAI(db, {
      provider: "openai",
      baseUrl,
      model,
      version: (await aiSettings(db)).version,
      approved: true,
      dailyLimit: 4,
    });
  const install = (baseUrl: string) => writeFileSync(gateway, JSON.stringify({ baseUrl, apiKey }), { mode: 0o600 });
  writeFileSync(file, secret, { mode: 0o600 });
  await assert.rejects(choose(first), /密钥/);
  await assert.rejects(choose("https://example.com/?token=oops"));
  await assert.rejects(choose("https://127.0.0.1/v1"));
  install(first + "/");
  const initial = await aiSettings(db);
  assert.equal(initial.provider, "local");
  assert.equal(initial.keyBaseUrl, first);
  assert.equal(initial.officialKeyReady, true);
  assert.equal(JSON.stringify(initial).includes(apiKey), false);
  await assert.rejects(choose(second), /密钥/);
  await assert.rejects(choose(first, apiKey), /密钥/);
  await choose(first + "/chat/completions/");
  const config = await aiSettings(db);
  assert.equal(config.baseUrl, first);
  assert.equal(config.model, custom);
  assert.equal(config.keyReady, true);
  await initialize(db);
  assert.deepEqual(await aiSettings(db), config);
  const hits: string[] = [];
  let payload: unknown;
  const respond: typeof fetch = async (url, options) => {
    assert.ok(options?.signal && options.dispatcher);
    assert.equal(options.redirect, "error");
    assert.equal(new Headers(options.headers).get("authorization") === "Bearer " + apiKey, true);
    const params = JSON.parse(String(options.body));
    assert.equal(params.model, custom);
    assert.equal(params.messages[0].role, "system");
    assert.ok(params.max_tokens > 0 && !("store" in params) && !("response_format" in params));
    assert.ok(!params.messages[1].content.includes(secret));
    hits.push(String(url));
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(payload) } }] });
  };
  t.mock.method(undici, "fetch", respond);
  const text = "I have to check shipping labels every week.";
  const sample = [{ text, options: ["shipping labels"] }];
  const examples = [{ id: 1, text }];
  const signal = new AbortController().signal;
  payload = { votes: [{ row: 0, kind: "repeat", action: "verify", object: 0 }] };
  assert.equal((await cloudDemand(db, config, sample, signal))[0].kind, "repeat");
  assert.equal((await cloudDemand(db, config, sample, signal))[0].kind, "repeat");
  assert.equal(hits.length, 1);
  await configureAI(db, { provider: "local", version: config.version });
  await assert.rejects(
    cloudDemand(db, config, [{ text: "I need a second import review.", options: [] }], signal),
    /上限|授权/,
  );
  await choose(first);
  install(second);
  assert.equal((await aiSettings(db)).keyReady, false);
  await assert.rejects(cloudDemand(db, config, sample, signal), /密钥/);
  await choose(second);
  const next = await aiSettings(db);
  assert.notEqual(demandModel(config), demandModel(next));
  assert.notEqual(researchModel(config), researchModel(next));
  payload = { votes: [{ row: 0, kind: "pain", action: "verify", object: 0 }] };
  assert.equal((await cloudDemand(db, next, sample, signal))[0].kind, "pain");
  payload = { indices: [0] };
  assert.equal((await cloudSearch(db, next, examples, signal)).length, 1);
  payload = { votes: { A: "A" }, primary: "A", opposite: null, alternative: "A", trial: "C", risk: "B" };
  assert.deepEqual(
    (await cloudStudy(db, next, { task: "核验", proposal: "对照", buyer: "", examples }, signal)).refs,
    [1],
  );
  assert.deepEqual(
    hits,
    [first, second, second, second].map((base) => base + "/chat/completions"),
  );
  assert.equal((await aiSettings(db)).used, 4);
  await assert.rejects(
    cloudSearch(db, next, [{ id: 4, text: "I need invoice matching every morning." }], signal),
    /上限/,
  );
  const stored = await db`select * from radar.receipts order by id`;
  assert.deepEqual(
    stored.map((r) => r.request.baseUrl),
    [first, second, second, second],
  );
  assert.equal(JSON.stringify(stored).includes(apiKey), false);
  assert.equal(sent.length, 0);
  assert.equal(hits.length, 4);
});
