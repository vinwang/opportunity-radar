import { createHash } from "node:crypto";
import { beijingDate, beijingMidnight, addDays } from "@aihot/contracts/time";
import { identityKeyForUrl } from "@aihot/backend/lib/url";
import { knownAuthor, permissionNotice, type Card, type Decision, type DemandComparison, type DemandWindow,
  type Evidence, type OpportunityEvent, type OpportunityEventKind, type Source, type SourceKind } from "../types.ts";
import { onlyThisTask, Problem, validLink } from "./schema.ts";
import { evidenceList, type Tx } from "./store.ts";

type Saved = { id: number; decision: Decision; reviewOn: string | null; productKey?: string | null; evidenceIds: number[] };
type Receipt = {
  eventKey: string; cardId: number; evidenceId: number | null; kind: OpportunityEventKind;
  baseline: boolean; occurredAt: Date | null; dueOn: string | null; acknowledgedAt: Date | null;
};
type Coverage = { sourceId: number; day: string; complete: number; incomplete: number; legacy: number };
type Tracking = { sourceId: number; first: Date };

const active = (card: Saved, blocked: ReadonlySet<string>) =>
  card.decision !== "paused" && card.decision !== "dropped" && (!card.productKey || !blocked.has(card.productKey));
const aliasOf = (e: Evidence) => e.authorKey?.normalize("NFKC").trim().toLowerCase() ?? "";
const thread = (e: Evidence) => e.platform + ":" + e.threadId;
const body = (e: Evidence) => e.text.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const mirror = (a: Evidence, b: Evidence) =>
  identityKeyForUrl(a.url, { keepFragment: true }) === identityKeyForUrl(b.url, { keepFragment: true }) ||
  (!!body(a) && body(a) === body(b));
const sameAuthor = (a: Evidence, b: Evidence) => knownAuthor(a.authorKey) && aliasOf(a) === aliasOf(b);
const sameCase = (a: Evidence, b: Evidence) => sameAuthor(a, b) || thread(a) === thread(b) || mirror(a, b);
const pain = (e: Evidence, cardId: number) =>
  onlyThisTask(e, cardId).confirmed && e.kind === "pain" && !e.resolved && !e.supplyLocked;
const identified = (e: Evidence, cardId: number) => pain(e, cardId) && knownAuthor(e.authorKey) && !!e.threadId.trim();
const payment = (e: Evidence | null, cardId: number) => e && identified(e, cardId) && e.proofFor === cardId ? e.level : 0;
const counter = (e: Evidence, cardId: number) =>
  onlyThisTask(e, cardId).confirmed && (e.kind === "counter" || e.kind === "supply" || e.resolved);
const gradeFor = { intent: 2, spend: 3, pilot: 4 } as const;
const keyFor = (cardId: number, kind: OpportunityEventKind, subject: string) =>
  createHash("sha256").update(JSON.stringify(["opportunity-event-v1", cardId, kind, subject])).digest("hex");
const dueKey = (cardId: number, dueOn: string) => keyFor(cardId, "due", dueOn);

function permitted(e: Evidence, allowed: ReadonlySet<number>) {
  return !e.withdrawn && validLink(e.url) && (e.sourceIds ?? [e.sourceId]).some((id) => allowed.has(id));
}
function allowedSources(sources: Pick<Source, "id" | "quarantined" | "needsApproval">[]) {
  return new Set(sources.filter((s) => !s.quarantined && !s.needsApproval).map((s) => s.id));
}

// Every manual card/review/withdraw/ack transaction takes the same lock before
// touching card, evidence or link rows. The existing collector does not take it.
export async function lockOpportunityMutations(tx: Tx) {
  await tx`select pg_advisory_xact_lock(83491603)`;
}

export function importantChanges(cardId: number, previous: Evidence | null, item: Evidence, others: Evidence[]) {
  const changes: { key: string; kind: OpportunityEventKind }[] = [];
  const distinct = others.filter((e) => e.id !== item.id);
  if (identified(item, cardId) && (!previous || !identified(previous, cardId)) &&
      !distinct.some((e) => identified(e, cardId) && sameCase(e, item)))
    changes.push({ key: keyFor(cardId, "demand", aliasOf(item)), kind: "demand" });
  const oldGrade = Math.max(payment(previous, cardId), ...distinct.filter((e) => sameAuthor(e, item) || mirror(e, item)).map((e) => payment(e, cardId)));
  const grade = payment(item, cardId);
  if (grade >= 2 && grade > oldGrade) {
    const kind = grade === 4 ? "pilot" : grade === 3 ? "spend" : "intent";
    changes.push({ key: keyFor(cardId, kind, aliasOf(item)), kind });
  }
  if (counter(item, cardId) && (!previous || !counter(previous, cardId)) &&
      !distinct.some((e) => counter(e, cardId) && mirror(e, item)))
    changes.push({ key: keyFor(cardId, "counter", String(item.id)), kind: "counter" });
  return changes;
}

async function visibility(tx: Tx) {
  const sources = await tx<{ id: number; kind: SourceKind; quarantined: boolean; approved: boolean }[]>`select id,kind,quarantined,
    approved_at is not null as approved from radar.sources`;
  return new Set(sources.filter((s) => !s.quarantined && (!permissionNotice(s.kind) || s.approved)).map((s) => s.id));
}

async function relevantCards(tx: Tx, itemId: number) {
  return tx<{ id: number; decision: Decision; productKey: string | null }[]>`select c.id,c.decision,c.product_key
    from radar.cards c join radar.links l on l.card_id=c.id where l.evidence_id=${itemId}
    and c.decision not in ('paused','dropped')
    and not exists(select 1 from radar.product_settings p where p.product_key=c.product_key
      and (p.reason='dismiss' or cardinality(p.risks)>0)) order by c.id`;
}
async function cardEvidence(tx: Tx, cardId: number, allowed: ReadonlySet<number>) {
  const links = await tx<{ evidenceId: number }[]>`select evidence_id from radar.links where card_id=${cardId}`;
  return (await evidenceList(tx, links.map((l) => l.evidenceId))).filter((e) => permitted(e, allowed));
}

// A new card or the first installation starts from the currently permitted
// known facts. Store semantic keys, not events or invented timestamps. The
// extra evidence-local key also protects a known case after alias correction.
export function baselineFacts(cardId: number, items: Evidence[]) {
  const rows = new Map<string, { key: string; evidenceId: number; kind: OpportunityEventKind }>();
  const add = (item: Evidence, kind: OpportunityEventKind, subject: string) => {
    const key = keyFor(cardId, kind, subject);
    const evidenceKey = keyFor(cardId, kind, "baseline-evidence/" + item.id);
    for (const value of [key,evidenceKey])
      if (!rows.has(value)) rows.set(value,{key:value,evidenceId:item.id,kind});
  };
  for (const item of items) {
    if (identified(item,cardId)) add(item,"demand",aliasOf(item));
    const grade = payment(item,cardId);
    if (grade >= 2) add(item,"intent",aliasOf(item));
    if (grade >= 3) add(item,"spend",aliasOf(item));
    if (grade >= 4) add(item,"pilot",aliasOf(item));
    if (counter(item,cardId)) add(item,"counter",String(item.id));
  }
  return [...rows.values()];
}

async function rememberFacts(tx: Tx, cardId: number, items: Evidence[]) {
  for (const row of baselineFacts(cardId,items))
    await tx`insert into radar.opportunity_events(event_key,card_id,evidence_id,kind,baseline)
      values(${row.key},${cardId},${row.evidenceId},${row.kind},true) on conflict do nothing`;
}
export async function recordOpportunityBaseline(tx: Tx, cardId: number, allowed?: ReadonlySet<number>) {
  await rememberFacts(tx,cardId,await cardEvidence(tx,cardId,allowed ?? await visibility(tx)));
}
export async function initializeOpportunityBaselines(tx: Tx) {
  await lockOpportunityMutations(tx);
  const allowed = await visibility(tx);
  for (const card of await tx<{id:number}[]>`select id from radar.cards order by id`)
    await recordOpportunityBaseline(tx,card.id,allowed);
}

// Called only after the real review or existing-card link update, inside that
// transaction. New cards start from their current facts, without old events.
export async function recordOpportunityChange(tx: Tx, itemId: number, previous: Evidence | null, onlyCard?: number, laterLinks = new Set<number>()) {
  const allowed = await visibility(tx);
  const [item] = (await evidenceList(tx, [itemId])).filter((e) => permitted(e, allowed));
  if (!item) return;
  // Permission-invalid prior labels must not revive old evidence as a new signal.
  if (previous && !permitted(previous, allowed)) return;
  for (const card of await relevantCards(tx, itemId)) {
    if (onlyCard !== undefined && card.id !== onlyCard) continue;
    const others = (await cardEvidence(tx, card.id, allowed)).filter((e) => !laterLinks.has(e.id));
    for (const change of importantChanges(card.id, previous, item, others))
      await tx`insert into radar.opportunity_events(event_key,card_id,evidence_id,kind,occurred_at)
        select ${change.key},${card.id},${item.id},${change.kind},clock_timestamp()
        where not exists(select 1 from radar.opportunity_events
          where card_id=${card.id} and evidence_id=${item.id} and kind=${change.kind}) on conflict do nothing`;
    // A duplicate or already attained grade is also known, even when there is
    // no notification. Keep its evidence key so later corrections cannot
    // manufacture a new event. Actual events inserted above win key conflicts.
    await rememberFacts(tx,card.id,[item]);
  }
}

const iso = (d: Date | null) => d?.toISOString() ?? null;
export function visibleEvents(card: Saved, items: Evidence[], rows: Receipt[], blocked: ReadonlySet<string>, now: Date): OpportunityEvent[] {
  if (!active(card, blocked)) return [];
  const linked = new Set(card.evidenceIds);
  const byId = new Map(items.filter((e) => linked.has(e.id) && !e.withdrawn && validLink(e.url)).map((e) => [e.id, e]));
  const scoped = rows.filter((r) => r.cardId === card.id && !r.baseline && r.kind !== "due" && r.occurredAt && r.occurredAt <= now)
    .flatMap((r) => {
      const reference = byId.get(r.evidenceId!);
      if (!reference) return [];
      const kind = r.kind;
      const grade = kind === "intent" || kind === "spend" || kind === "pilot" ? gradeFor[kind] : 0;
      const valid = kind === "demand" ? identified(reference, card.id) :
        kind === "counter" ? counter(reference, card.id) : payment(reference, card.id) >= grade;
      if (!valid) return [];
      // Historical lower grades remain actual recorded events while the current
      // evidence still supports them, but only the strongest grade can alert.
      const current = grade === 0 || (payment(reference, card.id) === grade &&
        !items.some((e) => sameAuthor(e, reference) && payment(e, card.id) > grade));
      return [{ row: r, reference, current }];
    }).sort((a,b) => a.row.occurredAt!.getTime() - b.row.occurredAt!.getTime() || a.row.eventKey.localeCompare(b.row.eventKey));
  const events: OpportunityEvent[] = scoped.map(({ row, reference, current }, i) => {
    // Corrections may merge identities after recording. Suppress a duplicate
    // notification, including when its sibling was already acknowledged.
    const duplicate = (other: typeof scoped[number]) => other.current && other.row.kind === row.kind &&
      (row.kind === "demand" ? sameCase(reference, other.reference) :
        row.kind === "counter" ? mirror(reference, other.reference) : sameAuthor(reference, other.reference) || mirror(reference, other.reference));
    const handled = scoped.some((other) => duplicate(other) && other.row.acknowledgedAt != null);
    const earlier = scoped.slice(0, i).some(duplicate);
    return { key: row.eventKey, kind: row.kind, evidenceId: row.evidenceId, recordedAt: iso(row.occurredAt),
      dueOn: null, acknowledgedAt: iso(row.acknowledgedAt), pending: current && !row.acknowledgedAt && !handled && !earlier };
  });
  if (card.reviewOn && card.reviewOn <= beijingDate(now)) {
    const key = dueKey(card.id, card.reviewOn);
    const acknowledged = rows.find((r) => r.eventKey === key && r.cardId === card.id && r.kind === "due" && r.dueOn === card.reviewOn);
    events.push({ key, kind: "due", evidenceId: null, recordedAt: null, dueOn: card.reviewOn,
      acknowledgedAt: iso(acknowledged?.acknowledgedAt ?? null), pending: !acknowledged });
  }
  return events;
}

async function receipts(tx: Tx, cardId?: number) {
  return tx<Receipt[]>`select event_key,card_id,evidence_id,kind,baseline,occurred_at,due_on::text,acknowledged_at
    from radar.opportunity_events ${cardId === undefined ? tx`` : tx`where card_id=${cardId}`}`;
}
export async function acknowledgeOpportunity(tx: Tx, cardId: number, key: string) {
  await lockOpportunityMutations(tx);
  const [card] = await tx<{ id: number; decision: Decision; productKey: string | null; reviewOn: string | null }[]>`select id,decision,product_key,review_on::text
    from radar.cards where id=${cardId}`;
  if (!card) throw new Problem("提醒已变化，请刷新工作台", 409);
  const recorded = await receipts(tx, card.id);
  const target = recorded.find((r) => r.eventKey === key && !r.baseline && r.evidenceId != null);
  // For a recorded evidence notice, keep its exact evidence and current
  // source permissions stable through the ACK. Use evidence-before-source
  // ordering like collection; never lock all sibling evidence to acknowledge.
  if (target) {
    await tx`select id from radar.evidence where id=${target.evidenceId} for share`;
    // Manual imports lock the manual source first and do not have a
    // revocable online permission. Do not lock that row in the opposite order.
    await tx`select s.id from radar.sources s where s.kind<>'manual' and exists(select 1 from radar.origins o
      where o.evidence_id=${target.evidenceId} and o.source_id=s.id) order by s.id for share`;
  }
  const items = await cardEvidence(tx, card.id, await visibility(tx));
  const excluded = await tx<{ productKey: string }[]>`select product_key from radar.product_settings
    where reason='dismiss' or cardinality(risks)>0`;
  const eligible = visibleEvents({ ...card, evidenceIds: items.map((e) => e.id) }, items, recorded,
    new Set(excluded.map((p) => p.productKey)), new Date());
  const event = eligible.find((e) => e.key === key && (e.pending || e.acknowledgedAt));
  if (!event) throw new Problem("提醒已变化，请刷新工作台", 409);
  if (event.acknowledgedAt) return;
  if (event.kind === "due") {
    await tx`insert into radar.opportunity_events(event_key,card_id,kind,due_on,acknowledged_at)
      values(${key},${card.id},'due',${event.dueOn},clock_timestamp()) on conflict do nothing`;
  } else {
    await tx`update radar.opportunity_events set acknowledged_at=clock_timestamp()
      where event_key=${key} and card_id=${card.id} and not baseline and acknowledged_at is null`;
  }
}

function eligibleItems(card: Saved, evidence: Evidence[], allowed: ReadonlySet<number>) {
  const ids = new Set(card.evidenceIds);
  return evidence.filter((e) => ids.has(e.id) && permitted(e, allowed));
}
function uniqueCases(items: Evidence[], cardId: number) {
  const cases: Evidence[] = [];
  for (const e of items.filter((e) => identified(e, cardId)).sort((a,b) => a.id - b.id))
    if (!cases.some((x) => sameAuthor(x,e) || mirror(x,e))) cases.push(e);
  return cases;
}

export function demandComparisons(card: Saved, items: Evidence[], sources: Source[], history: Coverage[], tracking: Tracking[], now: Date, hiddenLinks = false) {
  const day = beijingDate(now);
  const cut = beijingMidnight(day);
  const endDate = (offset: number) => beijingMidnight(addDays(day, offset));
  const sourceIds = new Set(items.flatMap((e) => e.sourceIds ?? [e.sourceId]));
  const online = sources.filter((s) => sourceIds.has(s.id) && s.kind !== "manual" && !s.quarantined && !s.needsApproval);
  const manual = items.some((e) => e.manual);
  const trackingBySource = new Map(tracking.map((r) => [r.sourceId, r.first]));
  const knownTime = (e: Evidence) => Number.isFinite(Date.parse(e.publishedAt ?? "")) && Date.parse(e.publishedAt!) <= now.getTime();
  const window = (start: Date, end: Date, today = false) => {
    const within = (date: string | null) => {
      const time = Date.parse(date ?? "");
      return time >= start.getTime() && (today ? time <= end.getTime() : time < end.getTime());
    };
    const original = items.filter((e) => knownTime(e) && within(e.publishedAt));
    const confirmed = original.filter((e) => onlyThisTask(e, card.id).confirmed);
    const cases = confirmed.filter((e) => pain(e, card.id));
    const distinct = uniqueCases(cases, card.id);
    const collected = items.filter((e) => within(e.discoveredAt));
    const dated = collected.filter(knownTime);
    const fresh = dated.filter((e) => !e.historical && within(e.publishedAt));
    const sourceRows = online.map((s) => {
      const h = history.filter((r) => r.sourceId === s.id && r.day >= beijingDate(start) &&
        (today ? r.day <= day : r.day < beijingDate(end)));
      return {
        sourceId: s.id, completeDays: new Set(h.filter((r) => r.complete || r.legacy).map((r) => r.day)).size,
        complete: h.reduce((n,r) => n+r.complete,0), incomplete: h.reduce((n,r) => n+r.incomplete,0),
        legacy: h.reduce((n,r) => n+r.legacy,0),
      };
    });
    const metric: DemandWindow = {
      start: start.toISOString(), end: end.toISOString(), originalRows: original.length,
      originalBackfill: original.filter((e) => e.historical || (today ? Date.parse(e.discoveredAt) > end.getTime() : Date.parse(e.discoveredAt) >= end.getTime())).length,
      reviewed: confirmed.length,
      confirmedPain: cases.length, authors: distinct.length, threads: new Set(distinct.map(thread)).size,
      unknownAuthors: cases.filter((e) => !knownAuthor(e.authorKey) || !e.threadId.trim()).length,
      firstCollected: collected.length, fresh: fresh.length, backfill: dated.length - fresh.length,
      unknownOriginalTime: collected.length - dated.length, onlineSources: online.length,
      coveredSources: sourceRows.filter((s) => s.completeDays > 0).length,
      completeSourceDays: sourceRows.reduce((n,s) => n+s.completeDays,0), loggedComplete: sourceRows.reduce((n,s) => n+s.complete,0),
      loggedIncomplete: sourceRows.reduce((n,s) => n+s.incomplete,0), legacyComplete: sourceRows.reduce((n,s) => n+s.legacy,0),
    };
    return { metric, sourceRows };
  };
  const compare = (days: 7 | 30): DemandComparison => {
    const priorStart = endDate(-days*2);
    const currentStart = endDate(-days);
    const previous = window(priorStart,currentStart);
    const current = window(currentStart,cut);
    const coverageComparable = !hiddenLinks && !manual && online.length > 0 && online.every((s,i) =>
      (trackingBySource.get(s.id)?.getTime() ?? Infinity) <= priorStart.getTime() &&
      previous.sourceRows[i].completeDays > 0 &&
      previous.sourceRows[i].completeDays === current.sourceRows[i].completeDays &&
      previous.sourceRows[i].complete === current.sourceRows[i].complete &&
      !previous.sourceRows[i].incomplete && !current.sourceRows[i].incomplete &&
      !previous.sourceRows[i].legacy && !current.sourceRows[i].legacy);
    const labelled = [previous.metric, current.metric].every((m) =>
      m.reviewed > 0 && m.reviewed === m.originalRows && !m.unknownAuthors && !m.originalBackfill &&
      !m.backfill && !m.unknownOriginalTime);
    const datesKnown = items.every(knownTime);
    const comparable = coverageComparable && labelled && datesKnown && !!previous.metric.authors;
    const reason = !coverageComparable ? "来源覆盖不齐、关联暂不可见、旧日志未知或含手工样本，仅列已观察记录。" :
      !labelled || !datesKnown ? "任一窗口存在未核、回灌或未知日期/身份，暂不可比。" :
      !previous.metric.authors ? "前期没有可区分的已核作者标识，变化比例未知。" : "仅当前可见且已核样本的作者标识对照，非全市场增长。";
    return { days, current: current.metric, previous: previous.metric, comparable,
      change: comparable ? (current.metric.authors - previous.metric.authors) / previous.metric.authors : null, reason };
  };
  return { unknownPublished: items.filter((e) => !knownTime(e)).length, today: window(cut,now,true).metric,
    comparisons: [compare(7), compare(30)] };
}

export async function attachOpportunityProgress(tx: Tx, cards: Card[], evidence: Evidence[], sources: Source[],
  blocked: ReadonlySet<string>, now: Date, totalLinks: ReadonlyMap<number, number>) {
  if (!cards.length) return;
  const allowed = allowedSources(sources);
  const start = beijingMidnight(addDays(beijingDate(now), -60));
  const history = await tx<Coverage[]>`select source_id,(started_at at time zone 'Asia/Shanghai')::date::text as day,
      count(*) filter(where outcome='complete' and finished_at<=${now})::int as complete,
      count(*) filter(where outcome is distinct from 'complete' or finished_at>${now})::int as incomplete,0::int as legacy
      from radar.source_runs where started_at>=${start} and started_at<=${now} group by source_id,day
    union all
    select a.source_id,(a.occurred_at at time zone 'Asia/Shanghai')::date::text as day,
      0::int,0::int,count(*)::int from radar.activity a
      where a.event='complete' and a.source_id is not null and a.occurred_at>=${start} and a.occurred_at<=${now}
      and not exists(select 1 from radar.source_runs r where r.source_id=a.source_id and r.started_at<=a.occurred_at)
      group by a.source_id,day`;
  const tracking = await tx<Tracking[]>`select source_id,min(started_at) as first from radar.source_runs
    where started_at<=${now} group by source_id`;
  const recorded = await receipts(tx);
  for (const card of cards) {
    const items = eligibleItems(card, evidence, allowed);
    card.progress = { ...demandComparisons(card, items, sources, history, tracking, now, items.length !== (totalLinks.get(card.id) ?? 0)),
      events: visibleEvents(card, items, recorded, blocked, now) };
  }
}
