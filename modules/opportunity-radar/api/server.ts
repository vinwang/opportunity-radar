import Fastify from "fastify";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { CollectError } from "../backend/collect.ts";
import {
  addSource,
  checkedSource,
  readSource,
  setSource,
  setSourcePurpose,
  scheduleGroup,
  reserveCredential,
  pauseCredential,
  startTrial,
  limitUntil,
  rememberLimit,
  type Collectors,
} from "../backend/worker.ts";
import { cardSchema, inbound, importSchema, Problem, reviewSchema, sourceSchema,directionGuardSchema } from "../backend/schema.ts";
import { day, dashboard, importItems, review, saveCard, withdraw, type Db } from "../backend/store.ts";
import { isTopicNotice } from "../backend/web-sources.ts";
import { researchBrief } from "../backend/brief.ts";
import {
  productKey,
  fingerprint,
  getProduct,
  updateSettings,
  enqueueStudy,
  checkReferences,
} from "../backend/product-state.ts";
import { researchInput } from "../backend/research-worker.ts";
import { configureAI } from "../backend/ai.ts";
import { startDemand } from "../backend/demand-worker.ts";
import { submitInquiries } from "../backend/inquiry-worker.ts";
import { renderReport,renderDiscoveryBrief } from "../backend/report.ts";
import { acknowledgeOpportunity, lockOpportunityMutations } from "../backend/card-followup.ts";
import { listAgentCards,readAgentEvidence,readAgentBrief,readAgentChanges,readDiagnostics } from "../backend/agent-read.ts";
import { contextQuery,directionsQuery,readMarketContext,readDiscoveryOverview,readDirections,createDirection,editDirection,currentDirectionDraft } from "../backend/discovery-center.ts";
import { evidencePageQuery, poolContext, readEvidencePage, readPoolEvidence } from "../backend/evidence-page.ts";
import { agentPaths,diagnosticsPath,agentCardQuery,agentEvidenceQuery,agentChangesQuery,agentTrust } from "../agent-protocol.ts";

const itemId = (params: unknown) =>
  z.object({ id: z.coerce.number().int().positive().max(2147483647) }).parse(params).id;
const types: Record<string, string> = { js: "text/javascript", css: "text/css", svg: "image/svg+xml" };
const lifetime = 7 * 86400;

export function privateApi(
  db: Db,
  config: {
    port: number;
    build: string;
    access: string;
    youtube: boolean;
    clients?: Collectors;
    redditIssue?: boolean;
    webParser?: boolean;
    workerOk: () => boolean;
    agentReadGeneration?: () => string | null;
    isolatedOffline?:boolean;
    instance?:string;
  },
) {
  if (config.access.length < 20) throw new Error("本机访问口令未配置");
  const clients = config.clients ?? {};
  const redditConfigured = !!clients.redditApp;
  const app = Fastify({ logger: false, bodyLimit: 1_048_576, requestTimeout: 12000, trustProxy: false });
  const hosts = new Set([`127.0.0.1:${config.port}`, `localhost:${config.port}`]);
  const sessions = new Map<string, number>();
  // Opt-in readers have no workspace or mutation capability and cannot evict
  // normal interactive sessions. Revocation is checked on every reader GET.
  const readers = new Map<string, number>();
  const agentRoutes = new Set<string>(agentPaths);
  const readRoutes = new Set<string>([...agentPaths, diagnosticsPath]);
  let readerGeneration:string|null=null;
  const readerRequests=new WeakMap<object,string>();
  const agentEnabled = () => {
    const generation=config.agentReadGeneration?.()??null;
    if(generation!==readerGeneration) readers.clear();
    readerGeneration=generation;
    return generation!==null;
  };
  // Host cookies also go to other ports on localhost. Keep a per-tab, origin-scoped bearer instead.
  const session = (header = "") => header.match(/^Bearer ([a-f0-9]{64})$/)?.[1] ?? "";
  let attempts: number[] = [], readerAttempts:number[]=[];
  const restricted = new Set(["/api/login", "/api/health"]);
  app.addHook("onRequest", async (req, reply) => {
    const host = req.headers.host ?? "";
    reply.headers({
      "cache-control": "private, no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "cross-origin-resource-policy": "same-origin",
      "content-security-policy":
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
    });
    if (!hosts.has(host)) throw new Problem("仅限本机入口", 403);
    const origin = req.headers.origin;
    if (
      (origin && origin !== "http://" + host) ||
      (req.method !== "GET" &&
        req.method !== "HEAD" &&
        (origin !== "http://" + host ||
          req.headers["x-radar"] !== "1" ||
          req.headers["content-type"]?.split(";")[0] !== "application/json"))
    )
      throw new Problem("请求来源校验未通过", 403);
    // Only public routes explicitly declared below skip authentication. Never use the raw URL as the boundary.
    const route = req.routeOptions.url ?? "";
    if (["/", "/assets/:file", "/mark.svg"].includes(route) || restricted.has(route)) return;
    const supplied = session(req.headers.authorization);
    if (readers.has(supplied)) {
      if (!agentEnabled() || req.method !== "GET" || !readRoutes.has(route))
        throw new Problem("此只读会话无权访问该入口",403);
      if ((readers.get(supplied)??0) <= Date.now()) throw new Problem("只读会话已失效",401);
      readerRequests.set(req,readerGeneration!);
      return;
    }
    if ((sessions.get(supplied) ?? 0) <= Date.now())
      throw new Problem("请先登录本机雷达", 401);
    if (agentRoutes.has(route)) {
      if (!agentEnabled()) throw new Problem("未启用本机 Agent 只读入口",403);
      readerRequests.set(req,readerGeneration!);
    }
  });
  app.addHook("onSend",async(req,reply,payload)=>{
    const generation=readerRequests.get(req);
    if(generation!==undefined&&(!agentEnabled()||readerGeneration!==generation)){
      reply.code(403).type("application/json");
      return JSON.stringify({error:"本机 Agent 只读授权已变化"});
    }
    return payload;
  });
  // Explicit isolated deployment is a staging workspace, not a live source
  // runner. Keep local imports/review and no-network source saving available.
  if(config.isolatedOffline)app.addHook("preHandler",async req=>{
    const route=req.routeOptions.url??"";
    if(req.method!=="POST")return;
    const body=req.body as {action?:string}|undefined;
    if(["/api/sources/preview","/api/sources/trial","/api/ai","/api/demand","/api/inquiries","/api/products/:key/research"].includes(route)||
      route==="/api/schedule"&&body?.action==="start"||route==="/api/sources/:id"&&body?.action==="sync")
      throw new Problem("云端隔离验收：不执行真实采集、模型或外部调查；本机导入与核对仍可用",403);
  });
  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, _req, reply) => {
    if (err instanceof Problem) return reply.code(err.status).send({ error: err.message });
    if (err instanceof z.ZodError) {
      const first = err.issues[0];
      return reply.code(400).send({
        error: `${first.path.join(".") || "记录"}：${first.code === "custom" ? first.message : "请检查必填项、格式和长度"}`,
      });
    }
    if (err.statusCode === 413) return reply.code(413).send({ error: "单次导入请小于 1 MB" });
    if (err.statusCode === 400) return reply.code(400).send({ error: "请求格式无效" });
    if (err.code === "23505" || err.code === "40001" || err.code === "40P01")
      return reply.code(409).send({ error: "记录已被更新，请刷新后核对" });
    console.error("雷达请求异常", /^[A-Z0-9_]{2,35}$/.test(err.code ?? "") ? err.code : "internal");
    return reply.code(500).send({ error: "请求未完成，请检查本机服务状态" });
  });
  app.get("/api/health", async () => {
    await db`select 1`;
    return { ok: config.workerOk(), service: "opportunity-radar", ...(config.instance?{instance:config.instance}:{}) };
  });
  app.post("/api/login", async (req) => {
    const { access, scope } = z.strictObject({ access: z.string().max(256), scope:z.literal("reader").optional() }).parse(req.body);
    if (scope==="reader" && !agentEnabled()) throw new Problem("未启用本机 Agent 只读入口",403);
    attempts = attempts.filter((t) => t > Date.now() - 60000);
    readerAttempts = readerAttempts.filter((t)=>t>Date.now()-60000);
    const failures=scope==="reader"?readerAttempts:attempts;
    if (failures.length >= (scope==="reader"?4:8)) throw new Problem("尝试次数过多，请一分钟后再试", 429);
    const submitted = Buffer.from(access.trim()),
      expected = Buffer.from(config.access);
    if (expected.length !== submitted.length || !timingSafeEqual(submitted, expected)) {
      failures.push(Date.now());
      throw new Problem("登录码不正确，请使用本机登录码文件", 401);
    }
    if(scope==="reader")readerAttempts=[];else attempts=[];
    const pool = scope==="reader" ? readers : sessions;
    const capacity = scope==="reader" ? 8 : 24;
    const seconds = scope==="reader" ? 3600 : lifetime;
    for (const [id,end] of pool) if (end <= Date.now()) pool.delete(id);
    if (pool.size >= capacity) pool.delete(pool.keys().next().value!);
    const id = randomBytes(32).toString("hex");
    pool.set(id, Date.now() + seconds * 1000);
    if(scope==="reader")readerRequests.set(req,readerGeneration!);
    return { ok: true, session: id };
  });
  app.post("/api/logout", async (req) => {
    sessions.delete(session(req.headers.authorization));
    return { ok: true };
  });
  app.get("/api/agent/cards", async (req) => ({...await listAgentCards(db,agentCardQuery.parse(req.query)),trust:agentTrust}));
  app.get("/api/agent/cards/:id/evidence",async(req)=>({...await readAgentEvidence(db,itemId(req.params),agentEvidenceQuery.parse(req.query)),trust:agentTrust}));
  app.get("/api/agent/cards/:id/brief",async(req)=>{
    z.strictObject({}).parse(req.query);
    return {...await readAgentBrief(db,itemId(req.params)),trust:agentTrust};
  });
  app.get("/api/agent/cards/:id/changes",async(req)=>({...await readAgentChanges(db,itemId(req.params),agentChangesQuery.parse(req.query)),trust:agentTrust}));
  app.get(diagnosticsPath,async(req)=>{
    z.strictObject({}).parse(req.query);
    return readDiagnostics(db,config.workerOk());
  });
  // A token changes only after a committed Radar mutation, listener recovery,
  // Beijing date boundary or worker state change. Capture before reading the
  // snapshot so a later commit cannot be swallowed by a slow dashboard read.
  let epoch=randomBytes(12).toString("hex"), revision=0,poolRevision=0,evidenceRevision=0;
  let stopNotice:(()=>Promise<unknown>)|undefined;
  app.addHook("onReady",async()=>{
    const listener=await db.listen("radar_workspace_change",lane=>{revision++;if(lane==="pool"||lane==="evidence")poolRevision++;if(lane==="evidence")evidenceRevision++;},()=>{
      epoch=randomBytes(12).toString("hex"); revision=poolRevision=evidenceRevision=0;
    });
    stopNotice=listener.unlisten;
  });
  app.addHook("onClose",async()=>{if(stopNotice)await stopNotice();});
  const version=(lane:"full"|"pool"|"evidence"="full")=>[epoch,lane==="full"?revision:lane==="pool"?poolRevision:evidenceRevision,day(new Date()),lane==="evidence"?0:Number(config.workerOk())].join(":");
  const flags=()=>({webParser:config.webParser??false,redditConfigured,redditIssue:config.redditIssue??false,
    workerOk:config.workerOk(),youtubeConfigured:config.youtube,...(config.isolatedOffline?{isolatedOffline:true}:{})});
  app.get("/api/workspace/status",async()=>{
    const [row]=await db`select exists(select 1 from radar.sources where state in ('queued','running'))
       or exists(select 1 from radar.demand_reviews where state in ('queued','running'))
       or exists(select 1 from radar.product_research where state in ('queued','running'))
       or exists(select 1 from radar.inquiries where state in ('queued','running')) as working`;
    return {version:version(),poolVersion:version("pool"),evidenceVersion:version("evidence"),workerOk:config.workerOk(),working:row.working};
  });
  app.get("/api/workspace",async()=>{
    const workspaceVersion=version(),evidenceVersion=version("evidence");
    return {...await dashboard(db,config.youtube),...flags(),workspaceVersion,evidenceVersion};
  });
  app.get("/api/pool/context",async()=>{
    const workspaceVersion=version("pool"),evidenceVersion=version("evidence");
    return {...await poolContext(db),...flags(),workspaceVersion,evidenceVersion};
  });
  app.get("/api/evidence/page",async req=>readEvidencePage(db,evidencePageQuery.parse(req.query),new Date(),version("evidence")));
  app.get("/api/evidence/:id",async req=>readPoolEvidence(db,itemId(req.params)));
  app.get("/api/discovery/overview",async(req)=>{z.strictObject({}).parse(req.query);return readDiscoveryOverview(db,config.workerOk());});
  app.get("/api/discovery/brief",async(req,reply)=>{
    z.strictObject({}).parse(req.query);
    return reply.type("text/markdown; charset=utf-8").send(renderDiscoveryBrief(await readDiscoveryOverview(db,config.workerOk())));
  });
  app.get("/api/discovery/context",async req=>readMarketContext(db,contextQuery.parse(req.query)));
  app.get("/api/discovery/directions",async req=>readDirections(db,directionsQuery.parse(req.query)));
  app.post("/api/discovery/directions",async req=>createDirection(db,req.body));
  app.post("/api/discovery/directions/:id",async req=>editDirection(db,itemId(req.params),req.body));
  app.get("/api/discovery/directions/:id/prefill",async req=>{
    const {version}=z.strictObject({version:z.coerce.number().int().positive()}).parse(req.query);
    return db.begin("isolation level repeatable read read only",tx=>currentDirectionDraft(tx,{id:itemId(req.params),version}));
  });

  app.post("/api/day", async (req) => {
    const input = z
      .strictObject({
        day: z.iso.date(),
        minutes: z.int().min(1).max(1440),
        finding: z
          .string()
          .trim()
          .min(1)
          .max(500)
          .refine((v) => !v.includes("\0")),
        action: z.enum(["verify", "observe", "pause"]),
        version: z.int().nonnegative(),
      })
      .parse(req.body);
    if (day(new Date()) !== input.day) throw new Problem("已跨过北京时间午夜，请刷新后填写今天的复盘", 409);
    const result =
      input.version === 0
        ? await db`insert into radar.daily_review(day,minutes,action,finding)
            values(${input.day},${input.minutes},${input.action},${input.finding}) on conflict do nothing returning version`
        : await db`update radar.daily_review set minutes=${input.minutes},finding=${input.finding},action=${input.action},
            version=version+1,updated_at=now() where day=${input.day} and version=${input.version} returning version`;
    if (!result.length) throw new Problem("今天的复盘已有新版本，请刷新后再确认", 409);
    return { ok: true };
  });
  app.get("/api/report", async (req, reply) => {
    const { days } = z.object({ days: z.enum(["1", "7"]).default("1") }).parse(req.query);
    const data = await dashboard(db, config.youtube);
    let report=days==="1"?data.report:renderReport(data,7);
    if(days==="1"){
      try{report+=renderDiscoveryBrief(await readDiscoveryOverview(db,config.workerOk()));}
      catch{report+="\n## 发现中心今日简报\n暂未读取成功，不代表没有待核方向。\n";}
    }
    return reply.type("text/markdown; charset=utf-8").send(report);
  });
  app.get("/api/cards/:id/brief", async (req, reply) => {
    const id = itemId(req.params);
    return reply.type("text/markdown; charset=utf-8").send(researchBrief(await dashboard(db, config.youtube), id));
  });
  app.post("/api/evidence", async (req) => {
    const item = inbound.parse(req.body);
    return db.begin(async (tx) => {
      const result = await importItems(tx, [item], false);
      if (!result.added) throw new Problem("相同证据已收录或已撤回，未覆盖原记录", 409);
      return { id: result.refs.get(item.externalId) };
    });
  });
  app.post("/api/import", async (req) => {
    const { items } = importSchema.parse(req.body);
    const { added, skipped } = await db.begin((tx) => importItems(tx, items));
    return { added, skipped };
  });
  app.post("/api/evidence/:id/review", async (req) => {
    const id = itemId(req.params),
      values = reviewSchema.parse(req.body);
    await db.begin((tx) => review(tx, id, values));
    return { id };
  });
  app.post("/api/evidence/:id/withdraw", async (req) => {
    const id = itemId(req.params),
      { revision } = z.strictObject({ revision: z.int().positive() }).parse(req.body);
    await db.begin(async (tx) => {
      await lockOpportunityMutations(tx);
      await withdraw(tx, id, revision);
    });
    return { id };
  });
  const lookup = async (params: unknown, stamp?: string) => {
    const { key } = z.object({ key: productKey }).parse(params);
    const d = await dashboard(db, config.youtube);
    return { d, p: getProduct(d.business, key, stamp) };
  };
  app.post("/api/ai", async (req) => configureAI(db, req.body));
  app.post("/api/demand", async (req) => {
    const { aiVersion } = z
      .strictObject({ action: z.literal("start"), aiVersion: z.int().positive().optional() })
      .parse(req.body);
    if (!config.workerOk()) throw new Problem("初筛进程离线，请重启本机雷达", 503);
    return { count: await startDemand(db, undefined, undefined, aiVersion) };
  });
  app.post("/api/inquiries", async (req) => submitInquiries(db, req.body, config.workerOk()));
  app.post("/api/products/:key/settings", async (req) => {
    const { d, p } = await lookup(req.params);
    return updateSettings(db, p, req.body, d);
  });
  app.post("/api/products/:key/research", async (req) => {
    if (!config.workerOk()) throw new Problem("研究进程未启动", 503);
    const input = z.strictObject({ fingerprint, aiVersion: z.int().positive().optional() }).parse(req.body);
    const { d, p } = await lookup(req.params, input.fingerprint);
    researchInput(d, p);
    return { queued: await enqueueStudy(db, d, p, undefined, input.aiVersion) };
  });
  app.post("/api/products/:key/save", async (req) => {
    const { fingerprint: stamp, card } = z.strictObject({ fingerprint, card: cardSchema }).parse(req.body);
    const { d, p } = await lookup(req.params, stamp);
    if (p.cardId) throw new Problem("已在机会库中，请直接查看", 409);
    if (p.assessment.blocked || p.feedback === "dismiss") throw new Problem("此方向已排除，请先恢复再保存", 409);
    if (!card.evidenceIds.some((id) => p.ids.includes(id))) throw new Problem("请保留至少一条本产品的原始需求反馈");
    const id = await db.begin(async (tx) => {
      await lockOpportunityMutations(tx);
      await checkReferences(tx, p, d);
      return saveCard(tx, card, undefined, p.key);
    });
    return { id };
  });
  app.post("/api/cards", async (req) => {
    const data = cardSchema.parse(req.body);
    return { id: await db.begin((tx) => saveCard(tx, data)) };
  });
  app.post("/api/cards/:id/acknowledge", async (req) => {
    const id = itemId(req.params);
    const { key } = z.strictObject({ key: z.string().regex(/^[a-f0-9]{64}$/) }).parse(req.body);
    await db.begin((tx) => acknowledgeOpportunity(tx, id, key));
    return { ok: true };
  });
  app.post("/api/cards/:id", async (req) => {
    const id = itemId(req.params),
      data = cardSchema.parse(req.body);
    await db.begin((tx) => saveCard(tx, data, id));
    return { id };
  });
  // 一次预览至多一页。平台凭据只交给对应的服务端适配器。
  const previewTimes: number[] = [];

  app.post("/api/sources/preview", async (req) => {
    const s = checkedSource(req.body, config.youtube, redditConfigured);
    if(s.directionGuard)await currentDirectionDraft(db,s.directionGuard);
    if (s.kind === "html" && !config.webParser) throw new Problem("本项目的 Scrapling 解析组件未就绪");
    const now = Date.now();
    while (previewTimes.length && previewTimes[0] < now - 60000) previewTimes.shift();
    if (previewTimes.length >= 6) throw new Problem("每分钟最多预览 6 次，请稍后再试", 429);
    const blocked =
      await db`select 1 from radar.sources where kind=${s.kind} and blocked_until>now() and target=${s.target} limit 1`;
    if (blocked.length || (await limitUntil(db, s))) throw new Problem("该站正在限流，请稍后再试", 429);
    previewTimes.push(now);
    try {
      const p = await readSource({ ...s, cursor: {} }, clients, async()=>{
        if(s.directionGuard)await currentDirectionDraft(db,s.directionGuard);
        await reserveCredential(db,s.kind);
      });
      // A previously authorized request may already have left the machine.
      // Do not return its preview if the underlying direction has since lost
      // permission or changed; never retry or refund that actual request.
      if(s.directionGuard)await currentDirectionDraft(db,s.directionGuard);
      const items = p.items.filter((e) => !e.withdrawn && !isTopicNotice(e));
      return {
        total: items.length,
        more: p.more,
        note: p.note,
        items: items.slice(0, 5).map((e) => ({
          title: e.title,
          url: e.url,
          text: e.text.slice(0, 175),
          date: e.publishedAt,
          updated: e.updatedAt,
          mentionedUrls: e.mentionedUrls,
        })),
      };
    } catch (e) {
      if (e instanceof CollectError) {
        if (e.credential) await pauseCredential(db, s.kind);
        if (e.retryAt) await rememberLimit(db, s, e.retryAt);
        throw new Problem(e.message + (e.retryAt ? "（" + e.retryAt + " 后再试）" : ""), e.kind === "rate" ? 429 : 422);
      }
      throw e;
    }
  });
  app.post("/api/sources", async (req) => ({ id: await addSource(db, req.body, config.youtube, redditConfigured) }));
  app.post("/api/schedule", async (req) => {
    const { group, action, ids } = z
      .strictObject({
        group: z.enum(["broad", "targeted", "supply"]),
        action: z.enum(["start", "pause"]),
        ids: z.array(z.int().positive().max(2147483647)).min(1).max(250),
      })
      .parse(req.body);
    if (action === "start" && !config.workerOk()) throw new Problem("后台进程未启动", 503);
    return scheduleGroup(db, group, action, ids);
  });
  app.post("/api/sources/trial", async (req) => {
    if (!config.workerOk()) throw new Problem("采集进程离线，重启后再试", 503);
    const { ids } = z
      .strictObject({ ids: z.array(z.int().positive().max(2147483647)).min(1).max(100) })
      .parse(req.body);
    return startTrial(db, ids);
  });
  app.post("/api/sources/:id/purpose",async req=>{
    const {broadIntake,expected}=z.strictObject({broadIntake:z.boolean(),expected:z.boolean()}).parse(req.body);
    return setSourcePurpose(db,itemId(req.params),broadIntake,expected);
  });
  app.post("/api/sources/:id", async (req) => {
    const id = itemId(req.params);
    const { action, intervalHours, authorized, directionGuard } = z
      .strictObject({
        action: z.enum(["pause", "sync", "configure", "archive", "restore", "reset"]),
        intervalHours: sourceSchema.shape.intervalHours.optional(),
        authorized: z.boolean().optional(),
        directionGuard:directionGuardSchema.optional(),
      })
      .parse(req.body);
    if(directionGuard){if(action!=="sync")throw new Problem("方向草稿仅限显式采集");await currentDirectionDraft(db,directionGuard);}
    if (action === "sync" && !config.workerOk()) throw new Problem("采集进程离线，重启后再试", 503);
    await setSource(db, id, action, intervalHours, authorized);
    return { ok: true };
  });
  app.get("/", async (_, reply) =>
    reply.type("text/html; charset=utf-8").send(await readFile(join(config.build, "index.html"))),
  );
  app.get("/mark.svg", async (_, reply) => reply.type(types.svg).send(await readFile(join(config.build, "mark.svg"))));
  app.get<{ Params: { file: string } }>("/assets/:file", async (req, reply) => {
    const file = req.params.file;
    const ext = /^[a-zA-Z0-9_-]+\.(js|css|svg)$/.exec(file)?.[1];
    if (!ext) throw new Problem("文件不存在", 404);
    return reply.type(types[ext]).send(await readFile(join(config.build, "assets", file)));
  });
  app.setNotFoundHandler(async () => {
    throw new Problem("没有这个接口", 404);
  });
  return app;
}
