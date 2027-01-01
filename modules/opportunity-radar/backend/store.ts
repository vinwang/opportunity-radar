import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { beijingDate, addDays, beijingMidnight } from "@aihot/contracts/time";
import { dbOptions } from "../scripts/db.ts";
import { connectorKinds, permissionNotice } from "../types.ts";
import type { Card, Dashboard, DecisionLog, Evidence, Opportunity, Source } from "../types.ts";
import { assess, classify, releaseNotice, suggestGroup } from "./judge.ts";
import { alias, onlyThisTask, Problem, validLink, type CardInput, type Inbound, type ReviewInput } from "./schema.ts";
import type { Capture } from "./collect.ts";
import { identityKeyForUrl } from "@aihot/backend/lib/url";
import { DAILY_LIMIT } from "../topic-routing.ts";
import { productsFor, type Setting, type ResearchRow } from "./product-engine.ts";
import { discover } from "./discover.ts";
import { deletedTopic, hasOldForumFooter, isTopicNotice, sameForumTopic } from "./web-sources.ts";
import { renderReport } from "./report.ts";
import { aiSettings, aiAvailable, researchModel } from "./ai.ts";
import { applyDemand } from "./demand-worker.ts";
import { attachInquiries } from "./inquiry-view.ts";
import { sourceQuality } from "./source-quality.ts";
import { attachOpportunityProgress, initializeOpportunityBaselines, lockOpportunityMutations, recordOpportunityBaseline, recordOpportunityChange } from "./card-followup.ts";

export type Tx = postgres.TransactionSql;
export type Db = postgres.Sql;
export type Query = Db | Tx;
export const REQUEST_LIMIT = 36;

export function connect(dir: string): Db {
  return postgres({ ...dbOptions(dir), onnotice: () => {}, transform: { column: { from: postgres.toCamel } } });
}

export async function initialize(db: Db,cloud?:{cluster:string;port:number}) {
  await db.begin(async (tx) => {
    if(cloud&&(!/^radar_cloud_[a-f0-9]{20}$/.test(cloud.cluster)||!Number.isInteger(cloud.port)||cloud.port<49152||cloud.port>65535))
      throw new Error("云端专用实例标识无效");
    const [own] = cloud?await tx`select current_database()='opportunity_radar' and current_user='opportunity_radar'
      and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=${cloud.port} and current_setting('cluster_name')=${cloud.cluster}
      and exists(select 1 from pg_roles where rolname=current_user and not rolsuper) as ok`:
      await tx`select current_database()='opportunity_radar' and current_user='opportunity_radar'
      and inet_server_addr() is null and current_setting('cluster_name')='opportunity_radar' as ok`;
    if (!own.ok) throw new Error("非专用数据库，已停止");
    await tx`select pg_advisory_xact_lock(5831074)`;
    const [state] = await tx`select to_regnamespace('radar') is not null as installed`;
    if (!state.installed) {
      const script = await readFile(new URL("../db/0001_radar.sql", import.meta.url), "utf8");
      await tx.unsafe(script).simple();
    }
    const [history] = await tx`select to_regclass('radar.monitor_changes') is not null as upgraded`;
    if (!history.upgraded) {
      const script = await readFile(new URL("../db/0002_sources.sql", import.meta.url), "utf8");
      await tx.unsafe(script).simple();
    }
    const [log] = await tx`select to_regclass('radar.daily_review') is not null as installed`;
    if (!log.installed)
      await tx.unsafe(await readFile(new URL("../db/0003_daily_review.sql", import.meta.url), "utf8")).simple();
    const [feedback] = await tx`select exists(select 1 from pg_attribute where attrelid='radar.evidence'::regclass
      and attname='mentioned_urls' and not attisdropped) as installed`;
    if (!feedback.installed)
      await tx.unsafe(await readFile(new URL("../db/0004_feedback.sql", import.meta.url), "utf8")).simple();
    const [budget] = await tx`select to_regclass('radar.credential_budget') is not null as installed`;
    if (!budget.installed)
      await tx.unsafe(await readFile(new URL("../db/0005_credential_budget.sql", import.meta.url), "utf8")).simple();
    const [origin] = await tx`select exists(select 1 from pg_attribute where attrelid='radar.evidence'::regclass
      and attname='first_source_id' and not attisdropped) as installed`;
    if (!origin.installed)
      await tx.unsafe(await readFile(new URL("../db/0006_first_source.sql", import.meta.url), "utf8")).simple();
    const [products] = await tx`select to_regclass('radar.product_settings') is not null as installed`;
    if (!products.installed)
      await tx.unsafe(await readFile(new URL("../db/0007_products.sql", import.meta.url), "utf8")).simple();
    const [network] =
      await tx`select pg_get_constraintdef(oid) as rule from pg_constraint where conrelid='radar.sources'::regclass and conname='sources_kind_check'`;
    if (!network?.rule.includes("'network'"))
      await tx.unsafe(await readFile(new URL("../db/0008_network.sql", import.meta.url), "utf8")).simple();
    const [inquiries] = await tx`select to_regclass('radar.inquiries') is not null as installed`;
    if (!inquiries.installed)
      await tx.unsafe(await readFile(new URL("../db/0009_inquiries.sql", import.meta.url), "utf8")).simple();
    const [demand] = await tx`select to_regclass('radar.demand_reviews') is not null as installed`;
    if (!demand.installed)
      await tx.unsafe(await readFile(new URL("../db/0010_demand.sql", import.meta.url), "utf8")).simple();
    const [ai] = await tx`select to_regclass('radar.ai_config') is not null as installed`;
    if (!ai.installed)
      await tx.unsafe(await readFile(new URL("../db/0010b_ai_config.sql", import.meta.url), "utf8")).simple();
    const [receipts] = await tx`select to_regclass('radar.receipts') is not null as installed`;
    if (!receipts.installed)
      await tx.unsafe(await readFile(new URL("../db/0011_gpt.sql", import.meta.url), "utf8")).simple();
    const [compatible] = await tx`select exists(select 1 from pg_attribute where attrelid='radar.ai_config'::regclass
      and attname='base_url' and not attisdropped) as installed`;
    if (!compatible.installed)
      await tx.unsafe(await readFile(new URL("../db/0012_compatible.sql", import.meta.url), "utf8")).simple();
    const [runs] = await tx`select to_regclass('radar.source_runs') is not null as installed`;
    if (!runs.installed)
      await tx.unsafe(await readFile(new URL("../db/0013_source_runs.sql", import.meta.url), "utf8")).simple();
    const [originSeen] = await tx`select exists(select 1 from pg_attribute where attrelid='radar.origins'::regclass
      and attname='first_seen_at' and not attisdropped) as installed`;
    if (!originSeen.installed)
      await tx.unsafe(await readFile(new URL("../db/0014_origin_seen.sql", import.meta.url), "utf8")).simple();
    const [qualityComments] = await tx`select obj_description('radar.source_runs'::regclass,'pg_class') is not null
      and not exists(select 1 from pg_attribute where attrelid='radar.source_runs'::regclass and attnum>0 and not attisdropped
        and col_description(attrelid,attnum) is null)
      and exists(select 1 from pg_attribute where attrelid='radar.origins'::regclass and attname='first_seen_at' and not attisdropped
        and col_description(attrelid,attnum) is not null) as installed`;
    if (!qualityComments.installed)
      await tx.unsafe(await readFile(new URL("../db/0015_quality_comments.sql", import.meta.url), "utf8")).simple();
    const [opportunityEvents] = await tx`select to_regclass('radar.opportunity_events') is not null as installed`;
    if (!opportunityEvents.installed) {
      await tx.unsafe(await readFile(new URL("../db/0016_opportunity_events.sql", import.meta.url), "utf8")).simple();
      await initializeOpportunityBaselines(tx);
    }
    const [broadIntake] = await tx`select exists(select 1 from pg_attribute where attrelid='radar.sources'::regclass
      and attname='broad_intake' and not attisdropped) as installed`;
    if (!broadIntake.installed)
      await tx.unsafe(await readFile(new URL("../db/0017_broad_intake.sql", import.meta.url), "utf8")).simple();
    const [workspaceNotice] = await tx`select to_regprocedure('radar.notice_workspace_change()') is not null as installed`;
    if (!workspaceNotice.installed)
      await tx.unsafe(await readFile(new URL("../db/0018_workspace_notice.sql", import.meta.url), "utf8")).simple();
    const [discoveryCenter]=await tx`select to_regclass('radar.discovery_directions') is not null as installed`;
    if(!discoveryCenter.installed)
      await tx.unsafe(await readFile(new URL("../db/0019_discovery_center.sql",import.meta.url),"utf8")).simple();

  });
}

const iso = (t: Date | null) => t?.toISOString() ?? null;
export const day = beijingDate;
const notCurrent = () => new Problem("记录有更新，已保留原数据。请刷新后再确认。", 409);

// 已收录的作者删除占位不是反馈。只隐藏严格同帖标志，保留原编号和用户的关联以便复核。
export function availableEvidence(q: Query) {
  return q`not e.withdrawn and not (e.platform='rss' and not e.manual and e.type='post' and e.thread_id=e.external_id
    and e.body=${deletedTopic} and e.url ~ '^https://[^/]+/t/([^/]+/)?[1-9][0-9]*/?$'
    and substring(e.external_id from 17) = concat(':', split_part(e.url,'/',3), '-topic-',substring(e.url from '/([0-9]+)/?$')))`;
}

const permissionRequiredKinds=connectorKinds.filter(k=>!!permissionNotice(k));
export async function sources(q: Query): Promise<Source[]> {
  const rows =
    await q`select s.id,s.name,s.kind,(s.approved_at is not null) as approved,s.target,s.query,s.state,s.enabled,s.last_success,s.last_attempt,s.next_at,
    s.interval_hours,s.trial_ends_at,s.allow_public_dns,s.supply_only,s.broad_intake,s.market_context,s.archived,s.message,s.last_new,s.last_changed,s.checkpoint,s.blocked_until,s.quarantined,
    (select count(*)::int from radar.activity a where a.source_id=s.id and a.event='complete'
      and a.occurred_at>=s.trial_ends_at-interval '48 hours' and a.occurred_at<s.trial_ends_at) as trial_runs,
    (select min(a.occurred_at) from radar.activity a where a.source_id=s.id and a.event='complete'
      and a.occurred_at>=s.trial_ends_at-interval '48 hours' and a.occurred_at<s.trial_ends_at) as trial_first_at,
    (case when s.market_context then (select count(*)::int from radar.market_context_items m where m.source_id=s.id and not m.withdrawn
      and not s.quarantined and s.state<>'blocked' and s.approved_at is not null)
    else (select count(*)::int from radar.origins o join radar.evidence e on e.id=o.evidence_id
      where o.source_id=s.id and ${availableEvidence(q)} and not s.quarantined and s.state<>'blocked' and (s.kind<>all(${permissionRequiredKinds}::text[]) or s.approved_at is not null) and (s.kind<>'manual' or e.manual)) end) as total,
    (select count(*)::int from radar.requests r where r.source_id=s.id and created_at>=date_trunc('day',now(),'Asia/Shanghai')) requests
    from radar.sources s order by s.id`;
  return rows.map(
    (s) =>
      ({
        ...s,
        lastSuccess: iso(s.lastSuccess),
        lastAttempt: iso(s.lastAttempt),
        nextAt: s.trialEndsAt && s.trialEndsAt <= new Date() ? null : iso(s.nextAt),
        trialEndsAt: iso(s.trialEndsAt),
        trialFirstAt: iso(s.trialFirstAt),
        blockedUntil: iso(s.blockedUntil),
        requestLimit: REQUEST_LIMIT,
        needsApproval: !!permissionNotice(s.kind) && !s.approved,
      }) as Source,
  );
}

// A blocked feed is not public evidence. Reappear only after a successful complete recheck.
export async function evidenceList(q: Query, ids?: number[], allowedOrigins?: number[]): Promise<Evidence[]> {
  const rows =
    await q`select e.id,e.platform,e.first_source_id,e.mentioned_urls,e.external_id,e.thread_id,e.type,e.url,e.title,e.body as text,e.author_key,
    e.published_at,e.discovered_at,e.updated_at,e.seen_at,e.historical,e.withdrawn,e.resolved,e.revision,e.kind,e.level,
    e.cost,e.reason,e.supply_locked,e.prior_note,e.confirmed,e.proof_for,e.group_label as "group",e.manual,
    origin.ids[1] as source_id,origin.ids as source_ids,origin.name as source_name
    from radar.evidence e join lateral(
      select array_agg(s.id order by s.id) ids,string_agg(s.name,'、' order by s.id) name
      from radar.origins o join radar.sources s on s.id=o.source_id
      where o.evidence_id=e.id and (s.kind='manual' and e.manual or s.kind<>'manual' and not s.quarantined and s.state<>'blocked'
          and (s.kind<>all(${permissionRequiredKinds}::text[]) or s.approved_at is not null))
        ${allowedOrigins ? q`and s.id=any(${allowedOrigins}::int[])` : q``}
    ) origin on origin.ids is not null
    where ${availableEvidence(q)} ${ids ? q`and e.id in ${ids.length ? q(ids) : q`(-1)`}` : q``}
    order by e.discovered_at desc,e.published_at desc nulls last,e.id desc`;
  return rows.map(
    (e) =>
      ({
        ...e,
        // 仅重读未人工处理的首版公开帖子，保留之后的核实、撤销和人工分类。
        ...(e.revision === 1 && !e.manual && !e.confirmed && !e.supplyLocked && !e.resolved && e.type === "post"
          ? releaseNotice(e.title, e.text)
          : undefined),
        publishedAt: iso(e.publishedAt),
        discoveredAt: iso(e.discoveredAt),
        updatedAt: iso(e.updatedAt),
        seenAt: iso(e.seenAt),
      }) as Evidence,
  );
}

function cardWithEvidence(card: Opportunity, all: Evidence[], now: Date): Card {
  const assessment = assess(
    card,
    all.map((e) => onlyThisTask(e, card.id)),
    now,
  );
  return { ...card, assessment, evidenceIds: all.map((e) => e.id), recommended: false };
}

export async function dashboard(db: Db, youtubeConfigured: boolean, now = new Date()): Promise<Dashboard> {
  return db.begin("isolation level repeatable read read only", async (q) => {
    const feeds = await sources(q);
    const evidence = await evidenceList(q);
    const byId = new Map(evidence.map((e) => [e.id, e]));
    const links = await q`select card_id,evidence_id from radar.links`;
    const attached = new Map<number, Evidence[]>();
    for (const link of links) {
      const item = byId.get(link.evidenceId);
      if (!item) continue;
      if (!attached.has(link.cardId)) attached.set(link.cardId, []);
      attached.get(link.cardId)!.push(item);
    }
    const rows = await q`select *,review_on::text as review_day from radar.cards order by updated_at desc,id asc`;
    const cards = rows.map(({ reviewDay, ...c }) =>
      cardWithEvidence(
        { ...c, reviewOn: reviewDay, updatedAt: iso(c.updatedAt) } as Opportunity,
        attached.get(c.id) ?? [],
        now,
      ),
    );
    // One evidence event belongs to one local calendar day. Imports and edits cannot manufacture growth.
    const settings = await q<
      Setting[]
    >`select product_key,domain,reason,ratings,risks,version from radar.product_settings`;
    const blocked = new Set(settings.filter((s) => s.reason === "dismiss" || s.risks.length).map((s) => s.productKey));
    const totalLinks = new Map<number, number>();
    for (const link of links) totalLinks.set(link.cardId, (totalLinks.get(link.cardId) ?? 0) + 1);
    await attachOpportunityProgress(q, cards, evidence, feeds, blocked, now, totalLinks);
    const ranked = cards
      .filter(
        (c) =>
          (!c.productKey || !blocked.has(c.productKey)) &&
          c.assessment.eligible &&
          attached
            .get(c.id)
            ?.some(
              (e) =>
                e.confirmed &&
                !e.historical &&
                e.kind !== "noise" &&
                e.kind !== "related" &&
                (e.level < 2 || e.proofFor === c.id) &&
                day(new Date(e.discoveredAt)) === day(now),
            ),
      )
      .sort((a, b) => b.assessment.level - a.assessment.level || b.assessment.score - a.assessment.score);
    for (const c of ranked.slice(0, DAILY_LIMIT)) c.recommended = true;
    const decisions =
      await q`select id,card_id,decision,note,created_at,score::float8,unknown,level from radar.decisions order by created_at desc,id desc`;
    const logs = decisions.map((d) => ({ ...d, createdAt: iso(d.createdAt) }) as DecisionLog);
    // Report only currently visible evidence; source withdrawals must not survive in derived views.
    const edits = await q`select id,evidence_id,revision,previous,current_excerpt as current,changed_at
      from radar.monitor_changes order by changed_at desc,id desc limit 100`;
    const changes = edits
      .filter((x) => byId.has(x.evidenceId))
      .map((x) => ({
        id: x.id,
        evidenceId: x.evidenceId,
        revision: x.revision,
        previous: x.previous,
        current: x.current,
        changedAt: x.changedAt.toISOString(),
      }));
    const today = day(now);
    const coverage = Array.from({ length: 14 }, (_, i) => ({
      date: addDays(today, i - 13),
      arrived: 0,
      revised: 0,
      verified: 0,
      actions: 0,
      sources: 0,
    }));
    const days = new Map(coverage.map((x) => [x.date, x]));
    const activity = await q`select event,source_id,evidence_id,occurred_at from radar.activity
      where occurred_at>=${beijingMidnight(coverage[0].date)} and occurred_at<=${now}`;
    const once = new Set<string>();
    const backgroundIds=new Set(feeds.filter(s=>s.marketContext).map(s=>s.id));
    for (const v of activity) {
      if(v.event==="complete"&&backgroundIds.has(v.sourceId))continue;
      if (v.evidenceId && !byId.has(v.evidenceId)) continue;
      const d = days.get(day(v.occurredAt));
      const key = [d?.date, v.event, v.evidenceId ?? v.sourceId].join("/");
      if (!d || once.has(key)) continue;
      once.add(key);
      if (v.event === "complete") d.sources++;
      if (v.event === "edit") d.revised++;
      if (v.event === "review") d.verified++;
    }
    for (const e of evidence) {
      const d = days.get(day(e.discoveredAt));
      if (d && !e.historical) d.arrived++;
    }
    for (const entry of logs) {
      const d = days.get(day(entry.createdAt));
      if (d) d.actions++;
    }
    const reviews = await q<
      import("../types.ts").DailyReview[]
    >`select day::text,minutes,finding,action,version from radar.daily_review
      where day between ${coverage[0].date} and ${today} order by day desc`;
    const data = {
      coverage,
      sourceQuality: await sourceQuality(q, feeds.filter(s=>!s.marketContext), evidence, cards, now),
      changes,
      reviews,
      generatedAt: now.toISOString(),
      cards,
      evidence,
      sources: feeds,
      logs,
      youtubeConfigured,
      topics: discover(evidence),
      exportVersion: 1,
    };
    const research = await q<
      ResearchRow[]
    >`select product_key,evidence_revisions,state,model,result,note,finished_at from radar.product_research`;
    const ai = await aiSettings(db, q);
    const demand = await applyDemand(q, evidence, ai);
    const business = productsFor(data, settings, research, now, aiAvailable(ai), researchModel(ai));
    business.ai = ai;
    business.demand = demand;
    await attachInquiries(q, business, data);
    return { ...data, business, report: renderReport({ ...data, business }) };
  });
}

type Input = Capture & Partial<Pick<Inbound, "kind" | "cost" | "level" | "reason" | "group">>;
export async function savePage(
  tx: Tx,
  sourceId: number,
  platform: string,
  items: Input[],
  opts: { manual?: boolean; historical: boolean; supplyOnly?: boolean; since?: Date | null },
) {
  let added = 0,
    changed = 0;
  const ids = new Map<string, number>();
  const revised: number[] = [];
  for (const raw of items) {
    if (!raw.externalId || !raw.threadId || (!raw.withdrawn && !validLink(raw.url)))
      throw new Problem("来源包含无效链接或标识，本页未入库");
    const [prev] =
      await tx`select id,revision,kind,supply_locked,manual,manual_block,withdrawn,title,body,url,mentioned_urls,upstream_author,thread_id,source_resolved,published_at,updated_at
      from radar.evidence where platform=${platform} and external_id=${raw.externalId} for update`;
    if (raw.withdrawn) {
      if (!prev && platform === "reddit") {
        // 两条官方路径可能有先后延迟，只留已删除 ID，不能让旧订阅把已撤回内容带回来。
        await tx`insert into radar.evidence(platform,external_id,thread_id,type,url,title,body,historical,kind,level,reason,withdrawn)
          values('reddit',${raw.externalId},${raw.threadId},${raw.type},'','','',true,'noise',0,'',true) on conflict do nothing`;
      }
      if (prev && !prev.withdrawn) {
        await withdraw(tx, prev.id);
        changed++;
      }
      continue;
    }
    // A manual re-import must never overwrite newer online data, reinstate a withdrawn item, or reset a review.
    if (prev?.manualBlock || (prev?.withdrawn && (opts.manual || platform === "reddit" || platform === "x"))) continue;
    if (raw.detach && !prev) continue;
    if (platform === "rss" && !opts.manual && (!prev || prev.manual || prev.withdrawn) && isTopicNotice(raw)) continue;
    const pub = raw.publishedAt ? new Date(raw.publishedAt) : null;
    const author = raw.authorKey ? alias((opts.manual ? "manual" : platform) + ":" + raw.authorKey) : null;
    if (prev && platform === "x" && prev.threadId !== raw.threadId)
      throw new Problem("X 帖子编号与原有讨论归属冲突，未覆盖旧证据");
    if (
      prev &&
      !prev.withdrawn &&
      ["rss", "html", "json"].includes(platform) &&
      identityKeyForUrl(prev.url, { keepFragment: true }) !== identityKeyForUrl(raw.url, { keepFragment: true }) &&
      !(
        platform === "rss" &&
        !opts.manual &&
        !prev.manual &&
        author &&
        prev.upstreamAuthor === author &&
        pub &&
        iso(pub) === iso(prev.publishedAt) &&
        sameForumTopic(prev.url, raw)
      )
    )
      throw new Problem("同域同一标识指向不同原文，已拒绝覆盖。请核实 ID 映射或使用独立链接。");
    const mentioned = raw.mentionedUrls ?? [];
    if (mentioned.length > 8 || mentioned.some((url) => !validLink(url))) throw new Problem("外部原文链接无效");
    let itemId: number;
    const title = raw.title.trim(),
      body = raw.text.trim();
    const incoming = raw.updatedAt ? new Date(raw.updatedAt) : null;
    const resolved = !!raw.resolved;
    const postedTitle = raw.type === "comment" ? "" : title;
    const supply =
      !!prev?.supplyLocked ||
      (platform === "producthunt" && raw.type === "post") ||
      (!opts.manual && (raw.kind === "supply" || !!opts.supplyOnly));
    const prediction = supply
      ? { kind: "supply" as const, level: 0, cost: false, reason: "供给信息或厂商发布，不代表买家支付" }
      : classify(postedTitle, body, resolved);
    const group = raw.group ?? suggestGroup(postedTitle, body);
    if (!prev) {
      const old =
        opts.historical ||
        !pub ||
        !!(opts.since && pub < opts.since) ||
        pub.getTime() < Date.now() - 48 * 3600_000 ||
        pub.getTime() > Date.now() + 300_000;
      const [item] =
        await tx`insert into radar.evidence(first_source_id,platform,external_id,thread_id,type,url,mentioned_urls,title,body,author_key,upstream_author,published_at,
        updated_at,historical,resolved,source_resolved,kind,level,cost,reason,group_label,manual,supply_locked)
        values(${sourceId},${platform},${raw.externalId},${raw.threadId},${raw.type},${raw.url},${mentioned},${title},${body},${author},${opts.manual ? null : author},${pub},
        ${incoming},${old},${resolved},${resolved},${supply ? "supply" : (raw.kind ?? prediction.kind)},${supply ? 0 : (raw.level ?? prediction.level)},
        ${supply ? false : (raw.cost ?? prediction.cost)},${supply ? prediction.reason : raw.reason || prediction.reason},${group},${!!opts.manual},${supply}) returning id`;
      itemId = item.id;
      revised.push(itemId);
      added++;
    } else {
      itemId = prev.id;
      if (!opts.manual && !(incoming && prev.updatedAt && incoming < prev.updatedAt)) {
        const bodyChanged =
          prev.body !== body &&
          !(
            platform === "rss" &&
            raw.discourseFooter &&
            hasOldForumFooter(prev.body, raw.discourseFooter === "only" ? "" : body)
          );
        if (
          prev.supplyLocked !== supply ||
          prev.withdrawn ||
          prev.manual ||
          prev.upstreamAuthor !== author ||
          prev.title !== title ||
          bodyChanged ||
          prev.url !== raw.url ||
          JSON.stringify(prev.mentionedUrls) !== JSON.stringify(mentioned) ||
          prev.threadId !== raw.threadId ||
          prev.sourceResolved !== resolved ||
          iso(prev.publishedAt) !== iso(pub)
        ) {
          if (!prev.withdrawn && !prev.manual && (bodyChanged || prev.title !== title)) {
            await tx`insert into radar.activity(event,evidence_id) values('edit',${itemId})`;
            if (supply || prev.kind === "supply") {
              await tx`insert into radar.monitor_changes(evidence_id,revision,previous,current_excerpt)
                values(${itemId},${prev.revision + 1},${(prev.title + " · " + prev.body).slice(0, 800)},${(title + " · " + body).slice(0, 800)})`;
            }
          }
          await tx`update radar.evidence set title=${title},body=${body},mentioned_urls=${mentioned},thread_id=${raw.threadId},url=${raw.url},author_key=${author},
            withdrawn=false,supply_locked=${supply},upstream_author=${author},source_resolved=${resolved},
            prior_note=case when manual then concat(title,'：',body,' · ',reason,' · ',group_label)
              when confirmed then left(concat(prior_note,' / 前版 E',level,'：',reason,' · ',group_label),4000) else prior_note end,
            resolved=${resolved},updated_at=${incoming},seen_at=now(),published_at=${pub},revision=revision+1,
            confirmed=false,proof_for=null,kind=${prediction.kind},level=${prediction.level},cost=${prediction.cost},
            reason=${prediction.reason},group_label=${group},manual=false where id=${itemId}`;
          revised.push(itemId);
          changed++;
        } else
          await tx`update radar.evidence set seen_at=now(),updated_at=coalesce(${incoming},updated_at),body=${body} where id=${itemId}`;
      }
    }
    ids.set(raw.externalId, itemId);
    if (raw.detach) await tx`delete from radar.origins where source_id=${sourceId} and evidence_id=${itemId}`;
    else
      await tx`insert into radar.origins (source_id,evidence_id,first_seen_at) values(${sourceId},${itemId},now()) on conflict do nothing`;
  }
  return { added, changed, ids, revised };
}

export async function importItems(tx: Tx, items: Inbound[], historical = true) {
  const [manual] = await tx`select id from radar.sources where kind='manual' for update`;
  let added = 0;
  const refs = new Map<string, number>();
  for (const item of items) {
    const saved = await savePage(tx, manual.id, item.platform, [item], { manual: true, historical });
    added += saved.added;
    for (const [k, id] of saved.ids) refs.set(k, id);
  }
  return { added, skipped: items.length - added, refs };
}

export async function withdraw(tx: Tx, id: number, revision?: number) {
  const rows = await tx`update radar.evidence set withdrawn=true,confirmed=false,proof_for=null,author_key=null,
    upstream_author=null,prior_note='',manual_block=${revision !== undefined},
    title='',body='',url='',mentioned_urls='{}',reason='',group_label=null,revision=revision+1,level=0,cost=false
    where id=${id} and not withdrawn ${revision ? tx`and revision=${revision}` : tx``} returning id`;
  if (!rows.length) throw notCurrent();
  await tx`delete from radar.demand_reviews where evidence_id=${id}`;
  await tx`delete from radar.product_research where evidence_revisions ? ${String(id)}`;
  // 已消耗的本机额度不因撤回而补发；旧短摘和检索词不再保留。
  await tx`update radar.inquiries i set report='{}',revisions='{}',state='stopped',fingerprint='',updated_at=clock_timestamp()
     from radar.evidence e where e.id=${id} and (i.revisions ? ${String(id)} or i.report->'leads' @> jsonb_build_array(jsonb_build_object('platform',e.platform,'externalId',e.external_id)))`;
  await tx`delete from radar.monitor_changes where evidence_id=${id}`;
  await tx`delete from radar.activity where evidence_id=${id}`;
  await tx`delete from radar.links where evidence_id=${id}`;
}

export async function review(tx: Tx, id: number, input: ReviewInput) {
  await lockOpportunityMutations(tx);
  const [current] = await tx`select supply_locked from radar.evidence where id=${id} and not withdrawn for update`;
  const [previous] = await evidenceList(tx, [id]);
  if (!current || !previous) throw notCurrent();
  if (current.supplyLocked && input.kind === "pain") throw new Problem("该来源为供给监测，不可当作买家反馈");
  const proof = input.confirmed && input.level >= 2 ? input.proofFor : null;
  if (proof && !(await tx`select 1 from radar.links where evidence_id=${id} and card_id=${proof} for share`).length)
    throw new Problem("请先将证据关联到指定机会");
  const key = input.person ? alias("manual:" + input.person) : null;
  const [row] = await tx`update radar.evidence set confirmed=${input.confirmed},reason=${input.reason},
    kind=${input.kind},level=${input.level},proof_for=${proof},cost=${input.cost},group_label=${input.group || null},
    author_key=case when ${!!input.clearPerson} then null else coalesce(${key},author_key) end,
    resolved=${input.resolved},revision=revision+1
    where id=${id} and revision=${input.revision} and not withdrawn returning id`;
  if (!row) throw notCurrent();
  if (input.kind === "pain" && !input.resolved)
    await tx`update radar.demand_reviews set revision=revision+1
      where evidence_id=${id} and revision=${input.revision} and state='ready' and vote->>'kind' in ('pain','repeat')`;
  if (input.confirmed) {
    await tx`insert into radar.activity(event,evidence_id) values('review',${id})`;
    await recordOpportunityChange(tx, id, previous);
  }
}

export async function saveCard(tx: Tx, input: CardInput, id?: number, productKey?: string) {
  await lockOpportunityMutations(tx);
  const existing = id != null;
  let oldLinks = new Set<number>();
  const { evidenceIds, version, ...c } = input;
  if (evidenceIds.length) {
    const available = await evidenceList(tx, evidenceIds);
    if (available.length !== evidenceIds.length) throw new Problem("有证据已撤回或暂不可见，请刷新后重选", 409);
  }
  const fields = {
    title: c.title,
    buyer: c.buyer,
    problem: c.problem,
    alternative: c.alternative,
    gap: c.gap,
    channel: c.channel,
    next_step: c.nextStep,
    stop_rule: c.stopRule,
    decision: c.decision,
    rationale: c.rationale,
    review_on: c.reviewOn,
    ratings: tx.json(c.ratings),
  };
  if (id) {
    if (!version) throw notCurrent();
    const updated =
      await tx`update radar.cards set ${tx(fields)},updated_at=greatest(clock_timestamp(),updated_at+interval '1 millisecond')
      where id=${id} and updated_at=${version} returning id`;
    if (!updated.length) throw notCurrent();
    // During a permission outage hidden links must survive editing the visible part of a card.
    const linked = await tx`select evidence_id from radar.links where card_id=${id}`;
    oldLinks = new Set(linked.map((l) => l.evidenceId));
    const removed = (
      await evidenceList(
        tx,
        linked.map((l) => l.evidenceId),
      )
    )
      .map((e) => e.id)
      .filter((i) => !evidenceIds.includes(i));
    if (removed.length) {
      await tx`update radar.evidence set confirmed=false,proof_for=null,revision=revision+1
        where proof_for=${id} and id=any(${removed}::int[])`;
      await tx`delete from radar.links where card_id=${id} and evidence_id=any(${removed}::int[])`;
    }
  } else {
    const [saved] =
      await tx`insert into radar.cards ${tx({ ...fields, product_key: productKey ?? null })} returning id`;
    id = saved.id as number;
  }
  if (evidenceIds.length)
    await tx`insert into radar.links(card_id,evidence_id)
    select ${id}, e.id from radar.evidence e where e.id=any(${evidenceIds}::int[]) and ${availableEvidence(tx)} on conflict do nothing`;
  const evidence = await evidenceList(tx, evidenceIds);
  if (existing) {
    const added = evidence.filter((e) => !oldLinks.has(e.id) && e.confirmed).sort((a,b) => a.id - b.id);
    const later = new Set(added.map((e) => e.id));
    for (const item of added) {
      later.delete(item.id);
      await recordOpportunityChange(tx, item.id, null, id, later);
    }
  } else await recordOpportunityBaseline(tx,id!);
  const { score, level, unknown } = assess(
    { id, ...c, updatedAt: new Date().toISOString() } as Opportunity,
    evidence.map((e) => onlyThisTask(e, id!)),
  );
  const snapshot = { version: 1, ratings: c.ratings, evidence: evidence.map((e) => [e.id, e.revision]) };
  await tx`insert into radar.decisions(card_id,decision,note,score,unknown,level,snapshot)
    values(${id},${c.decision},${c.rationale},${score},${unknown},${level},${tx.json(snapshot)})`;
  return id;
}
