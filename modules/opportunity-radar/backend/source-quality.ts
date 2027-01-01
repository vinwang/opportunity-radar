import { beijingDate, beijingMidnight, addDays } from "@aihot/contracts/time";
import { identityKeyForUrl } from "@aihot/backend/lib/url";
import { knownAuthor, type Card, type Evidence, type Source, type SourceQuality, type QualityPeriod } from "../types.ts";
import { onlyThisTask, validLink } from "./schema.ts";
import type { Tx } from "./store.ts";

type RunOutcome = "complete" | "partial" | "error" | "blocked" | "limited" | "interrupted";
type Run = { sourceId: number; startedAt: Date; finishedAt: Date | null; outcome: RunOutcome | null };
type Origin = { sourceId: number; evidenceId: number; firstSeenAt: Date | null };
type Daily = { sourceId: number; day: string; count: number };
type Reservation = Daily & { outcome: string };
type Tracking = { sourceId: number; first: Date };

const startOf = (now: Date, days: number) => beijingMidnight(addDays(beijingDate(now), 1 - days));
const ratio = (n: number, d: number) => (d ? n / d : null);
const isPain = (e: Evidence) =>
  e.confirmed && e.kind === "pain" && !e.resolved && !e.supplyLocked && knownAuthor(e.authorKey) && !!e.threadId.trim();
// Store aliases already include platform unless the user explicitly linked the
// same person across sources. Do not split a confirmed cross-platform alias.
const author = (e: Evidence) => e.authorKey!.normalize("NFKC").trim().toLowerCase();
const content = (e: Evidence) => e.text.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const originLink = (e: Evidence) => identityKeyForUrl(e.url, { keepFragment: true });
const thread = (e: Evidence) => e.platform + ":" + e.threadId;

export function summarizeSourceQuality(
  sources: Source[],
  evidence: Evidence[],
  cards: Card[],
  origins: Origin[],
  runs: Run[],
  tracking: Tracking[],
  legacyCompletions: Daily[],
  reservations: Reservation[],
  now: Date,
): SourceQuality {
  // Use the same visible origins as evidenceList. A source can only get credit
  // for its current permitted association, never the minimum origin ID.
  const allowed = new Set(sources.filter((s) => !s.quarantined && !s.needsApproval).map((s) => s.id));
  const visible = new Map(
    evidence.filter((e) => !e.withdrawn && validLink(e.url) && (e.sourceIds ?? [e.sourceId]).some((id) => allowed.has(id)))
      .map((e) => [e.id, e]),
  );
  const attached = new Map<number, Set<number>>(
    cards.map((c) => [c.id, new Set(c.evidenceIds.filter((id) => visible.has(id)))]),
  );
  const second = new Set<number>();
  // A conservative candidate second case: same saved card, different current
  // author aliases and discussion plus distinct links and content. No inferred
  // cross-platform identity matching, nor proof that aliases are actual people.
  for (const [cardId, ids] of attached) {
    const cases = [...ids].map((id) => onlyThisTask(visible.get(id)!, cardId)).filter(isPain);
    for (const e of cases)
      if (cases.some((other) => author(e) !== author(other) && thread(e) !== thread(other)
        && originLink(e) !== originLink(other) && content(e) !== content(other))) second.add(e.id);
  }
  const observed = new Map<number, { time: number | null; evidence: Evidence }[]>();
  const seen = new Set<string>();
  for (const o of origins) {
    const e = visible.get(o.evidenceId);
    const key = o.sourceId + "/" + o.evidenceId;
    if (!e || !allowed.has(o.sourceId) || !(e.sourceIds ?? [e.sourceId]).includes(o.sourceId) || seen.has(key)) continue;
    seen.add(key);
    // A detached origin may have been reattached after the first global
    // discovery. Use the actual current association time whenever recorded.
    const entered = o.firstSeenAt?.getTime() ??
      (e.firstSourceId === o.sourceId ? Date.parse(e.discoveredAt) : NaN);
    const time = Number.isFinite(entered) ? entered : null;
    if (!observed.has(o.sourceId)) observed.set(o.sourceId, []);
    observed.get(o.sourceId)!.push({ time, evidence: e });
  }
  const runBySource = Map.groupBy(runs, (r) => r.sourceId);
  const trackingBySource = new Map(tracking.map((r) => [r.sourceId, r.first]));
  const legacyBySource = Map.groupBy(legacyCompletions, (d) => d.sourceId);
  const requestsBySource = Map.groupBy(reservations, (r) => r.sourceId);
  const until = now.getTime();
  const period = (days: 7 | 30): QualityPeriod => {
    const start = startOf(now, days);
    const day = beijingDate(start);
    const since = start.getTime();
    const within = (value: number) => value >= since && value <= until;
    const unique = new Set<number>();
    const firstUnique = new Set<number>();
    const entries = sources.filter((s) => s.kind !== "manual").map((s) => {
      const logged = (runBySource.get(s.id) ?? []).filter((r) => within(r.startedAt.getTime()));
      const counts = { complete: 0, partial: 0, error: 0, blocked: 0, limited: 0, interrupted: 0, running: 0 };
      for (const r of logged) counts[r.outcome && r.finishedAt && r.finishedAt <= now ? r.outcome : "running"]++;
      const finished = logged.length - counts.running;
      const trackedFrom = trackingBySource.get(s.id)?.toISOString() ?? null;
      const legacy = (legacyBySource.get(s.id) ?? []).filter((d) => d.day >= day);
      const legacyComplete = legacy.reduce((n, d) => n + d.count, 0);
      const recordedDays = new Set([...logged.map((r) => beijingDate(r.startedAt)), ...legacy.map((x) => x.day)]).size;
      const req = (requestsBySource.get(s.id) ?? []).filter((r) => r.day >= day);
      const requestReservations = req.reduce((n, r) => n + r.count, 0);
      const notSent = req.filter((r) => r.outcome === "not_sent").reduce((n, r) => n + r.count, 0);
      const uncertainRequests = req.filter((r) => r.outcome === "reserved" || r.outcome === "interrupted").reduce((n, r) => n + r.count, 0);
      const associations = observed.get(s.id) ?? [];
      const cohort = associations.filter((o) => o.time != null && within(o.time)).map((o) => o.evidence);
      const first = cohort.filter((e) => e.firstSourceId === s.id && within(Date.parse(e.discoveredAt)));
      const dated = first.filter((e) => Number.isFinite(Date.parse(e.publishedAt ?? "")) && Date.parse(e.publishedAt!) <= until);
      const fresh = dated.filter((e) => !e.historical);
      const historical = dated.filter((e) => e.historical).length;
      const overlap = cohort.filter((e) => e.firstSourceId != null && e.firstSourceId !== s.id).length;
      const reviewed = cohort.filter((e) => e.confirmed).length;
      const pain = cohort.filter(isPain);
      const payment = pain.filter((e) => e.level >= 2 && e.proofFor != null && attached.get(e.proofFor)?.has(e.id));
      const counter = cohort.filter((e) => e.confirmed && (e.kind === "counter" || e.resolved)).length;
      const hasAccess = allowed.has(s.id);
      for (const e of cohort) unique.add(e.id);
      for (const e of first) firstUnique.add(e.id);
      const suggestion = !hasAccess ? "先核实读取许可；隔离资料不计入质量。"
        : !logged.length ? "新批次记录不足，先观察实际采集。"
          : counts.blocked || counts.limited || counts.error || counts.interrupted || counts.partial
            ? "复查不完整批次、权限或限额；不要据此判断需求少。"
            : !cohort.length ? "尚无已知日期的新增关联；复查范围与断点。"
              : !reviewed ? "先人工抽查样本，不能从候选判断真需求。"
                : overlap === cohort.length ? "本期均为已知其他首收录来源的重叠；可人工检查是否降频。"
                  : "继续观察独立痛点及反证；不自动调整周期。";
      return {
        sourceId: s.id, trackedFrom, recordedDays, fullWindowTracked: !!trackedFrom && Date.parse(trackedFrom) <= since,
        loggedRuns: logged.length, finishedRuns: finished, ...counts, completeRate: ratio(counts.complete, finished), legacyComplete,
        requestReservations, notSent, uncertainRequests,
        evidence: hasAccess ? {
          observed: cohort.length, firstCollected: first.length, fresh: fresh.length, historical,
          firstTimeUnknown: first.length - fresh.length - historical,
          overlap, unknownFirstSource: cohort.filter((e) => e.firstSourceId == null).length,
          undatedAssociations: associations.filter((o) => o.time == null).length, reviewed,
          pain: pain.length, authors: new Set(pain.map(author)).size, threads: new Set(pain.map(thread)).size,
          secondCase: pain.filter((e) => second.has(e.id)).length,
          intent: payment.filter((e) => e.level === 2).length, priorSpend: payment.filter((e) => e.level === 3).length,
          pilotPaid: payment.filter((e) => e.level === 4).length, counter,
          reviewRate: ratio(reviewed, cohort.length), painRate: ratio(pain.length, reviewed),
        } : null,
        suggestion,
      };
    });
    return { days, start: start.toISOString(), end: now.toISOString(), uniqueEvidence: unique.size, uniqueFirstCollected: firstUnique.size, sources: entries };
  };
  return { periods: [period(7), period(30)] };
}

export async function sourceQuality(q: Tx, sources: Source[], evidence: Evidence[], cards: Card[], now: Date) {
  const start = startOf(now, 30);
  const origins = await q<Origin[]>`select o.source_id,o.evidence_id,o.first_seen_at from radar.origins o
    join radar.sources s on s.id=o.source_id where not s.quarantined`;
  const runs = await q<Run[]>`select source_id,started_at,finished_at,outcome from radar.source_runs
    where started_at>=${start} and started_at<=${now}`;
  const tracking = await q<Tracking[]>`select source_id,min(started_at) as first from radar.source_runs
    where started_at<=${now} group by source_id`;
  const legacy = await q<Daily[]>`select a.source_id,(a.occurred_at at time zone 'Asia/Shanghai')::date::text as day,count(*)::int as count
    from radar.activity a where a.event='complete' and a.source_id is not null
    and a.occurred_at>=${start} and a.occurred_at<=${now}
    and not exists(select 1 from radar.source_runs r where r.source_id=a.source_id and r.started_at<=a.occurred_at)
    group by a.source_id,day`;
  const reservations = await q<Reservation[]>`select source_id,(created_at at time zone 'Asia/Shanghai')::date::text as day,
    outcome,count(*)::int as count from radar.requests where created_at>=${start} and created_at<=${now}
    group by source_id,day,outcome`;
  return summarizeSourceQuality(sources, evidence, cards, origins, runs, tracking, legacy, reservations, now);
}
