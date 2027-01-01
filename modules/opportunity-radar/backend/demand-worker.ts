import type { Business, AISettings } from "../product.ts";
import type { Evidence } from "../types.ts";
import { Problem } from "./schema.ts";
import { evidenceList, type Db, type Tx } from "./store.ts";
import { analyzeDemand, type DemandAnalysis } from "./local-research.ts";
import { demandText, demandOptions, interpret, sampleDemand } from "./demand.ts";

import { aiSettings, aiAvailable, checkAI, cloudSafe, cloudDemand, demandModel } from "./ai.ts";
type Status = NonNullable<Business["demand"]>;
type Review = {
  evidenceId: number;
  model: string;
  revision: number;
  state: "queued" | "running" | "ready" | "failed";
  vote: DemandAnalysis | null;
};

export async function applyDemand(tx: Tx, evidence: Evidence[], ai: AISettings, scoped = false): Promise<Status> {
  const rows = await tx<Review[]>`select evidence_id, revision, model, state, vote from radar.demand_reviews
    ${scoped ? tx`where evidence_id=any(${evidence.map((e)=>e.id)}::int[])` : tx``}`;
  const reviews = new Map(rows.map((r) => [r.evidenceId, r]));
  let eligible = 0,
    analyzed = 0,
    found = 0,
    failed = 0,
    active = 0;
  for (const e of evidence) {
    const r = reviews.get(e.id);
    // 人工确认同一痛点后只沿用已选短语，不重跑、不以 AI 覆盖核实等级。
    if (e.confirmed && (e.kind !== "pain" || r?.revision !== e.revision || r.state !== "ready")) continue;
    const text = demandText(e);
    if (!text || (ai.provider === "openai" && !cloudSafe(text) && !(r?.state === "ready" && r.revision === e.revision)))
      continue;
    eligible++;
    if (!r || r.revision !== e.revision) continue;
    if (r.state === "ready" && r.vote) {
      e.demand = {
        ...interpret(r.vote, demandOptions(text), text, r.model === "Qwen3-1.7B/demand-v1"),
        model: r.model,
      };
      analyzed++;
      if (e.demand.kind === "repeat" || e.demand.kind === "pain") found++;
    } else if (r.state === "failed") failed++;
    else active++;
  }
  const state = !aiAvailable(ai)
    ? "unavailable"
    : active
      ? rows.some((r) => r.state === "running")
        ? "running"
        : "queued"
      : failed
        ? "failed"
        : "idle";
  const note =
    state === "unavailable"
      ? ai.provider === "local"
        ? "本机模型不可用，保留已有判断，其余按规则筛选。"
        : "兼容接口暂不可用，保留已有判断，未改用其他模型。"
      : active
        ? "剩余 " + active + " 条。关闭页面不会中断。"
        : failed
          ? "未完成的原文仍按规则筛选，可手动重试。"
          : "新采集的合规原文自动分析。未分析的资料按规则筛选。";
  return { eligible, analyzed, found, failed, state, note };
}

// 自动任务只取本次新增或变更的资料；不在启动、查看或失败后静默补跑。
export async function startDemand(db: Db, ids?: number[], available?: boolean, expected?: number) {
  return db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(83491602)`;
    if (!ids) await checkAI(tx, expected);
    else await tx`select id from radar.ai_config where id=1 for share`;
    const ai = await aiSettings(db, tx);
    if (!(ai.provider === "local" ? (available ?? ai.localReady) : aiAvailable(ai))) {
      if (ids) return 0;
      throw new Problem("模型不可用或额度不足，请检查 AI 设置", 503);
    }
    const version = demandModel(ai);
    const current = await tx<Review[]>`select evidence_id,revision,state from radar.demand_reviews`;
    if (!ids && current.some((r) => r.state === "queued" || r.state === "running"))
      throw new Problem("已有初筛任务，请刷新进度", 409);
    const cache = new Map(current.map((r) => [r.evidenceId, r]));
    const pending = (await evidenceList(tx, ids)).filter((e) => {
      const r = cache.get(e.id);
      if (e.confirmed || (r && r.revision === e.revision && (ids || r.state !== "failed"))) return false;
      const text = demandText(e);
      return text && (ai.provider === "local" || cloudSafe(text));
    });
    const retry = pending.filter((e) => cache.get(e.id)?.state === "failed");
    const fresh = pending.filter((e) => cache.get(e.id)?.state !== "failed");
    const retries = sampleDemand(retry, fresh.length ? 6 : 36);
    const candidates = ids ? pending : [...retries, ...sampleDemand(fresh, 36 - retries.length)];
    const selected = ai.provider === "openai" ? candidates.slice(0, (ai.dailyLimit - ai.used) * 6) : candidates;
    if (!selected.length) return 0;
    const rows = await tx`insert into radar.demand_reviews as d(evidence_id,revision,model,state)
      select e.id,e.revision,${version},'queued' from radar.evidence e
      join unnest(${selected.map((e) => e.id)}::int[],${selected.map((e) => e.revision)}::int[])
        batch(id,revision) using(id,revision)
      where not e.withdrawn and not e.confirmed order by e.id for share of e
      on conflict(evidence_id) do update set revision=excluded.revision,model=excluded.model,state='queued',vote=null
      where d.revision<>excluded.revision or d.state='failed'`;
    return rows.count;
  });
}

export async function recoverDemand(db: Db) {
  await db`update radar.demand_reviews set state='failed' where state='running'
    or (state='queued' and model='Qwen3-1.7B/demand-v1')`;
}

export async function runDemand(db: Db, signal: AbortSignal, infer = analyzeDemand) {
  if (signal.aborted) return false;
  const jobs = await db<Review[]>`update radar.demand_reviews set state='running' where evidence_id in
    (select evidence_id from radar.demand_reviews where state='queued'
     order by evidence_id desc for update skip locked limit 6) returning evidence_id,revision,model`;
  if (!jobs.length) return false;
  const ids = jobs.map((j) => j.evidenceId);
  try {
    const ai = await aiSettings(db);
    const version = demandModel(ai);
    if (ai.provider === "openai" && !aiAvailable(ai)) throw new Problem("兼容接口已暂停或达到额度");
    if (jobs.some((j) => j.model !== version)) throw new Problem("已更换分析模型，请重新提交。");
    const analyze =
      ai.provider === "openai"
        ? (rows: Parameters<typeof analyzeDemand>[0]) => cloudDemand(db, ai, rows, signal)
        : infer;
    const matching = async (q: Db | Tx) =>
      (await evidenceList(q, ids)).filter(
        (e) => !e.confirmed && jobs.some((j) => j.evidenceId === e.id && j.revision === e.revision) && demandText(e),
      );
    const input = (await matching(db)).map((e) => {
      const text = demandText(e);
      return { id: e.id, revision: e.revision, text, options: demandOptions(text) };
    });
    const votes = input.length
      ? await analyze(
          input.map(({ text, options }) => ({ text, options })),
          signal,
        )
      : [];
    if (signal.aborted || votes.length !== input.length) throw new Error("初筛未完成");
    await db.begin(async (tx) => {
      const visible = await matching(tx);
      for (const [i, row] of input.entries()) {
        if (!visible.some((e) => e.id === row.id && demandText(e) === row.text)) continue;
        await tx`update radar.demand_reviews set state='ready',vote=${tx.json(votes[i])}
          where evidence_id=${row.id} and revision=${row.revision} and model=${version} and state='running'`;
      }
    });
  } catch {
    // 一批异常不能清空其他队列；保留失败标记，由用户决定何时重试。
    console.error("本批初筛未完成，仍按规则展示。");
  } finally {
    await db`update radar.demand_reviews set state='failed' where evidence_id=any(${ids}::int[]) and state='running'`;
  }
  return true;
}
