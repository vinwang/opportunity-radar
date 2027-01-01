import { z } from "zod";
import type { Inquiry, InquiryStep } from "../inquiry.ts";
import type { Product } from "../product.ts";
import type { Dashboard } from "../types.ts";
import type { Options } from "./collect.ts";
import { CollectError } from "./collect-net.ts";
import { dashboard, type Db, type Tx } from "./store.ts";
import { alias, Problem } from "./schema.ts";
import { checkReferences, getProduct, productKey, fingerprint } from "./product-state.ts";
import { eligible, inquirySlots } from "./inquiry-view.ts";
import { limitUntil, rememberLimit } from "./limits.ts";
import { cloudSearch, checkAI } from "./ai.ts";
import { planSearch } from "./local-research.ts";
import { searchPublic, validQuery } from "./inquiry-search.ts";
import { searchTexts, termsFor, nextStep, addHits, conclude } from "./inquiry-logic.ts";

const request = z.union([
  z.strictObject({ action: z.literal("start"), aiVersion: z.int().positive().optional() }),
  z.strictObject({
    action: z.literal("start"),
    aiVersion: z.int().positive().optional(),
    keys: z.tuple([productKey]),
    fingerprint,
  }),
  z.strictObject({ action: z.literal("stop"), keys: z.array(productKey).min(1).max(8) }),
]);
function blank(p: Product): Inquiry {
  return {
    targetId: alias(p.search),
    state: "queued",
    updated: new Date().toISOString(),
    terms: [],
    steps: [],
    leads: [],
    sources: [],
    angles: [],
    requests: 0,
    independent: 0,
    verdict: "",
    next: "",
    note: "已排队，等待本机核对。",
  };
}
async function allowed(tx: Tx, p: Product, d: Dashboard) {
  const refs = await checkReferences(tx, p, d);
  const [row] = await tx`select version,reason,risks from radar.product_settings where product_key=${p.key} for share`;
  if ((row?.version ?? 0) !== p.version || row?.reason === "dismiss" || row?.risks.length || !eligible(p, d))
    throw new Problem("方向已排除或刚有修改，请刷新后再调查。", 409);
  if (
    p.cardId &&
    !(await tx`select 1 from radar.cards where id=${p.cardId} and decision not in ('paused','dropped') for share`)
      .length
  )
    throw new Problem("这张卡已暂停。", 409);
  return refs;
}

async function enqueue(db: Db, d: Dashboard, products: Product[], auto = false, expected?: number) {
  return db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(83491601)`;
    await checkAI(tx, auto ? d.business?.ai?.version : expected);
    const slots = await inquirySlots(tx);
    if (!slots || products.length > slots) {
      if (auto) return 0;
      throw new Problem("滚动 24 小时调查名额或请求余额不足，请稍后刷新再查。", 429);
    }
    let count = 0;
    for (const p of products) {
      const examples = searchTexts(p, d.evidence);
      if (!examples.length) {
        if (auto) continue;
        throw new Problem("没有可用的公开原文，不发送查询。");
      }
      const revisions = await allowed(tx, p, d);
      if (
        auto &&
        (
          await tx`select 1 from radar.inquiries where product_key=${p.key}
       and (fingerprint=${p.fingerprint} or requested_at>now()-interval '24 hours' or (state='stopped' and fingerprint<>'' and id=(select max(id) from radar.inquiries where product_key=${p.key}))) limit 1`
        ).length
      )
        continue;
      const rows = await tx`insert into radar.inquiries(product_key,fingerprint,revisions,state,report)
       values(${p.key},${p.fingerprint},${tx.json(revisions)},'queued',${tx.json({ ...blank(p), aiVersion: d.business?.ai?.version })}) on conflict do nothing returning id`;
      if (!rows.length && !auto) throw new Problem("已有进行中的调查，请刷新。", 409);
      count += rows.length;
    }
    return count;
  });
}
export async function submitInquiries(db: Db, body: unknown, workerOk: boolean) {
  const input = request.parse(body);
  if (input.action === "stop") {
    const stopped = await db`update radar.inquiries set state='stopped',updated_at=clock_timestamp()
   where product_key=any(${input.keys}::text[]) and state in ('queued','running')`;
    return { count: stopped.count };
  }
  if (!workerOk) throw new Problem("调查进程离线，请先重启本机服务。", 503);
  const d = await dashboard(db, false);
  const items =
    "keys" in input
      ? [getProduct(d.business, input.keys[0], input.fingerprint)]
      : (d.business?.investigate ?? []).map((k) => getProduct(d.business, k));
  return { count: await enqueue(db, d, items, false, input.aiVersion) };
}

// 只随用户后来启用的常规广域订阅推进，不重开试跑、手动来源或定时器。
export async function autoInvestigate(db: Db, since: Date) {
  const feeds = await db`select id from radar.sources where kind in ('explore','network') and enabled and not archived
  and not quarantined and state='ok' and interval_hours>0 and trial_ends_at is null and last_success>=${since} and last_new>0`;
  if (!feeds.length) return 0;
  const ids = new Set(feeds.map((r) => r.id));
  const d = await dashboard(db, false);
  const fresh = new Set(
    d.evidence
      .filter((e) => ids.has(e.firstSourceId) && Date.parse(e.discoveredAt) >= since.getTime())
      .map((e) => e.id),
  );
  const items = d
    .business!.products.filter((p) => p.inquiryEligible && !p.cardId && p.ids.some((id) => fresh.has(id)) && !p.inquiry)
    .sort((a, b) => Number(b.feedback === "like") - Number(a.feedback === "like") || Number(b.novel) - Number(a.novel));
  return enqueue(db, d, items.slice(0, 1), true);
}

export async function recoverInquiries(db: Db) {
  await db`update radar.inquiries set state='failed',updated_at=clock_timestamp(),
   report=jsonb_set(report,'{note}',to_jsonb('上次调查中断，保留此前结果。需要时手动重试。'::text))
   where state='running' or (state='queued' and requested_at<now()-interval '1 hour')`;
}
type Job = { id: number; productKey: string; fingerprint: string; report: Inquiry };
async function persist(db: Db, job: Job) {
  const r =
    await db`update radar.inquiries set report=${db.json(job.report)},state=${job.report.state},updated_at=clock_timestamp()
   where id=${job.id} and state='running'
   and not exists(select 1 from radar.evidence e where e.withdrawn and e.platform in ('hn','github')
      and ${db.json(job.report.leads)}::jsonb @> jsonb_build_array(jsonb_build_object('platform',e.platform,'externalId',e.external_id)))`;
  if (!r.count)
    await db`update radar.inquiries set state='stopped',report='{}',fingerprint='',revisions='{}',updated_at=clock_timestamp() where id=${job.id} and state='running'`;
  return r.count > 0;
}
async function reserve(db: Db, job: Job, p: Product, d: Dashboard, s: InquiryStep) {
  return db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(83491601)`;
    await allowed(tx, p, d);
    if (!(await tx`select 1 from radar.inquiries where id=${job.id} and state='running' for update`).length)
      return false;
    const source = { kind: "explore", target: s.route === "hn" ? "hn" : "github" };
    const until = await limitUntil(tx, source);
    if (until) return "该平台正在冷却，未发出请求。可重试时间：" + until;
    const [budget] = await tx`select count(*)::int as total,count(*)filter(where inquiry_id=${job.id})::int as current
    from radar.inquiry_calls where created_at>now()-interval '24 hours'`;
    if (budget.total >= 24 || budget.current >= 4) return "已达到免费请求上限，未发出请求。";
    await tx`insert into radar.inquiry_calls(inquiry_id,route)values(${job.id},${s.route})`;
    job.report.requests++;
    s.state = "running";
    await tx`update radar.inquiries set report=${tx.json(job.report)},updated_at=clock_timestamp() where id=${job.id}`;
    return true;
  });
}
export async function runInquiry(
  db: Db,
  signal: AbortSignal,
  opts: Pick<Options, "fetcher"> = {},
  planner: typeof planSearch = planSearch,
) {
  if (signal.aborted) return false;
  const [job] = await db<Job[]>`update radar.inquiries set state='running',updated_at=clock_timestamp()
  where id=(select id from radar.inquiries where state='queued' order by id for update skip locked limit 1)
  returning id,product_key,fingerprint,report`;
  if (!job) return false;
  const q = job.report;
  q.state = "running";
  q.note = "本机正在提取公开任务短语。";
  try {
    const d = await dashboard(db, false);
    const p = getProduct(d.business, job.productKey, job.fingerprint);
    if (q.targetId && q.targetId !== alias(p.search)) throw new Problem("调查目标已变更，未发出请求。");
    if (!p.inquiryEligible || !(await persist(db, job))) throw new Problem("方向已暂停或排除。");
    const examples = searchTexts(p, d.evidence);
    const prior = p.priorInquiry;
    let ai: string[] = [];
    const config = d.business!.ai!;
    q.note = "所选模型不可用，仅按公开原文选词。";
    if (
      planner !== planSearch ||
      (d.business?.modelReady && (config.provider === "local" || config.version === q.aiVersion))
    ) {
      try {
        ai =
          config.provider === "openai"
            ? await cloudSearch(db, config, examples, signal)
            : await planner(examples, signal);
        q.note = ai.length ? config.model + " 选词，结合原文交叉检索。" : "AI 未选出可用短语，仅按原文检索。";
      } catch {
        q.note = "模型未返回可用结果，仅按公开原文选词。";
      }
    }
    q.terms = termsFor(p, examples, ai);
    if (!q.terms.length) throw new Problem("未提取到安全的公开任务短语，本轮没有发出请求。");
    if (ai.length && !ai.some((term) => q.terms.includes(term)))
      q.note = "AI 未提供匹配的扩展词，使用已核对的公开任务词。";
    const seen = new Set<string>();
    const original = d.evidence.filter((e) => p.ids.includes(e.id));
    for (let n = 0; n < 4; n++) {
      if (signal.aborted) throw new Problem("本机调查已中断。");
      const step = nextStep(q, prior?.steps);
      if (!step) break;
      q.steps.push(step);
      const permit = await reserve(db, job, p, d, step);
      if (!permit) return true;
      if (typeof permit === "string") {
        step.state = "skipped";
        step.note = permit;
        continue;
      }
      if (signal.aborted) throw new Problem("本机调查已中断。");
      try {
        if (!validQuery(step.query)) throw new Problem("查询不符合公开条件。");
        const hits = await searchPublic(step.route, step.query, { fetcher: opts.fetcher, signal });
        const blocked =
          await db`select platform,external_id from radar.evidence where external_id=any(${hits.map((h) => h.externalId)}::text[])`;
        const fresh = hits.filter(
          (h) => !blocked.some((r) => r.platform === h.platform && r.externalId === h.externalId),
        );
        addHits(q, step, fresh, original, seen);
        step.received = hits.length;
        step.state = "done";
        if (!step.retained) step.note = hits.length ? "仅有重复、弱匹配或已收录内容。" : "当前窗口未见可用结果。";
      } catch (e) {
        step.state = "failed";
        if (e instanceof CollectError && e.retryAt)
          await rememberLimit(db, { kind: "explore", target: step.route === "hn" ? "hn" : "github" }, e.retryAt);
        step.note = e instanceof CollectError ? e.message : "本次搜索中断，未推断为没有需求。";
        if (e instanceof CollectError && e.kind === "permission") break;
      }
      if (!(await persist(db, job))) return true;
    }
    if (signal.aborted) throw new Problem("本机调查已中断。");
    await db.begin((tx) => allowed(tx, p, d));
    conclude(q, p);
    await persist(db, job);
  } catch (e) {
    q.state = "failed";
    q.note = e instanceof Problem ? e.message : "本机调查未完成，请检查来源和任务状态。";
    await persist(db, job);
  }
  return true;
}
