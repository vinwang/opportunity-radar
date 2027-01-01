import type postgres from "postgres";
import { setTimeout as pause } from "node:timers/promises";
import { collectPage, CollectError, validateSource, type Options, type Source as FetchSource } from "./collect.ts";
import { scheduleHours, sourceGroup, isScheduled, canSchedule } from "../schedule.ts";
import { REQUEST_LIMIT, savePage, sources, withdraw, type Db, type Tx } from "./store.ts";
import { isLocal, limitUntil, rememberLimit } from "./limits.ts";
export { limitScope, limitUntil, rememberLimit } from "./limits.ts";
import { recoverInquiries, runInquiry, autoInvestigate } from "./inquiry-worker.ts";
import type { ExplorePage } from "./explore.ts";
import { Problem, sourceSchema } from "./schema.ts";
import { currentDirectionDraft } from "./discovery-center.ts";
import { saveMarketPage } from "./market-context.ts";
import { permissionNotice } from "../types.ts";
import { recoverStudies, runStudy, queueTopStudies } from "./research-worker.ts";
import { recoverDemand, runDemand, startDemand } from "./demand-worker.ts";
import { redditAccess, type RedditApp } from "./collect-net.ts";

export type Collectors = Options & { redditApp?: RedditApp };

export async function readSource(s: FetchSource, opts: Collectors, beforeRequest?: () => Promise<void>) {
  let reddit = opts.reddit;
  if (s.kind === "reddit" && !reddit) {
    if (!opts.redditApp) throw new CollectError("permission", "未配置获批的 Reddit 应用");
    reddit = await redditAccess(opts.redditApp, { ...opts, allowPublicDns: s.allowPublicDns }, beforeRequest);
  }
  if (s.kind === "youtube" && !opts.youtubeKey) throw new CollectError("permission", "需独立 YouTube 密钥");
  if (!isLocal(s)) await beforeRequest?.();
  try {
    return await collectPage(s, {
      fetcher: opts.fetcher,
      signal: opts.signal,
      now: opts.now,
      youtubeKey: opts.youtubeKey,
      reddit,
      readX: opts.readX,
    });
  } catch (e) {
    if (s.kind === "reddit" && opts.redditApp && e instanceof CollectError && e.kind === "permission")
      delete opts.redditApp.cached;
    throw e;
  }
}

type Feed = FetchSource & {
  id: number;
  supplyOnly: boolean;
  marketContext: boolean;
  lastSuccess: Date | null;
  intervalHours: number;
  approvedAt: Date | null;
  trialEndsAt: Date | null;
};
export const MAX_PAGES = 8;

export function checkedSource(body: unknown, allowYoutube: boolean, allowReddit = false) {
  const s = sourceSchema.parse(body);
  if(s.directionGuard&&(s.kind!=="hn"||s.supplyOnly||s.marketContext||s.broadIntake))throw new Problem("该方向预填仅用于可编辑的 HN 精准追踪");
  const error = validateSource(s.kind, s.target, s.query);
  if (error) throw new Problem(error);
  if(s.marketContext&&(!["rss","json"].includes(s.kind)||!s.supplyOnly||s.broadIntake))
    throw new Problem("市场背景仅限明确供给锁定、获准的 RSS 或 JSON，不作为需求证据");
  if (s.broadIntake && (s.kind !== "rss" || s.query || s.supplyOnly))
    throw new Problem("整流发现仅限无关键词、非供给专用的获准 RSS");
  if (s.supplyOnly && (s.kind === "explore" || s.kind === "network"))
    throw new Problem("广域探索只读取任务反馈，不支持仅跟踪供给");
  if (s.kind === "youtube" && !allowYoutube) throw new Problem("未配置独立 YouTube 密钥。可以改用授权导入。");
  if (s.kind === "reddit" && !allowReddit) throw new Problem("未配置具有读取许可的 Reddit 应用");
  const custom = ["rss", "json", "html"].includes(s.kind);
  if (permissionNotice(s.kind) && !s.authorized) throw new Problem("请先确认该来源允许免费自动读取、保留及本机研究");
  if (Buffer.byteLength(s.target + s.query) > 2450) throw new Problem("链接与映射过长，请简化到 2450 字节内");
  if (!custom && !["youtube", "reddit"].includes(s.kind) && !(s.kind === "x" && !isLocal(s)) && s.allowPublicDns)
    throw new Problem("此来源不接受自定义 DNS 设置");
  return {
    ...s,
    target: ["github", "linuxdo", "v2ex", "bluesky", "reddit", "redditfeed"].includes(s.kind)
      ? s.target.toLowerCase()
      : s.target,
    supplyOnly: s.kind === "producthunt" || s.kind === "ytfeed" || s.supplyOnly,
    needsConsent: !!permissionNotice(s.kind),
  };
}

export async function addSource(db: Db | Tx, body: unknown, allowYoutube: boolean, allowReddit = false) {
  const s = checkedSource(body, allowYoutube, allowReddit);
  const insert=async(q:Db|Tx)=>{
    if(s.directionGuard)await currentDirectionDraft(q,s.directionGuard);
  const [row] =
    await q`insert into radar.sources(name,kind,target,query,interval_hours,supply_only,broad_intake,market_context,allow_public_dns,approved_at)
    values(${s.name},${s.kind},${s.target},${s.query},${s.intervalHours},${s.supplyOnly},${s.broadIntake},${s.marketContext},${s.allowPublicDns},${s.needsConsent ? new Date() : null})
    on conflict do nothing returning id`;
  if (!row) throw new Problem("此订阅已存在，请在原信源上继续", 409);
  return row.id as number;
  };
  return s.directionGuard&&"begin" in db?db.begin((tx)=>insert(tx)):insert(db);
}

// Existing whole-feed subscriptions need not be cloned or re-scheduled.
export function setSourcePurpose(db:Db,id:number,broadIntake:boolean,expected:boolean) {
  return db.begin(async tx=>{
    const [s]=await tx`select kind,query,supply_only,broad_intake,archived,quarantined,approved_at,state from radar.sources where id=${id} for update`;
    if(!s||s.kind!=="rss"||s.query||s.supplyOnly||s.archived||s.quarantined||!s.approvedAt||["blocked","running","queued"].includes(s.state))
      throw new Problem("仅可调整当前已获准、无关键词、非供给的有效 RSS；采集结束后再操作",409);
    if(s.broadIntake!==expected)throw new Problem("信源用途已变化，请刷新核对",409);
    if(s.broadIntake!==broadIntake)await tx`update radar.sources set broad_intake=${broadIntake} where id=${id}`;
    return {ok:true};
  });
}

export async function setSource(
  db: Db,
  id: number,
  action: "sync" | "pause" | "configure" | "archive" | "restore" | "reset",
  hours?: number,
  authorized = false,
) {
  return db.begin(async (tx) => {
    await releaseExpired(tx);
    const [s] = await tx`select * from radar.sources where id=${id} and kind<>'manual' for update`;
    if (!s) throw new Problem("未找到可采集的来源", 404);
    if (s.state === "running") throw new Problem("正在处理当前批次，请在批次结束后操作", 409);
    if (action === "archive" || action === "restore") {
      await tx`update radar.sources set archived=${action === "archive"},enabled=false,trial_ends_at=null,next_at=null,state='idle',
        message=${action === "archive" ? "已归档，保留历史证据" : "已恢复；请手动启用"} where id=${id}`;
      return;
    }
    if (s.archived) throw new Problem("请先恢复此信源");
    if (action === "reset") {
      await tx`update radar.sources set enabled=false,trial_ends_at=null,state='idle',cursor=case when cursor ? 'known' then jsonb_build_object('key',cursor->'key','known',cursor->'known') else '{}'::jsonb end,checkpoint=false,next_at=null,last_success=null,
        message='已重置进度。保留历史证据，再次采集建立基线' where id=${id}`;
      return;
    }
    if (action === "pause") {
      await tx`update radar.sources set enabled=false,trial_ends_at=null,next_at=null,state='idle',message='已暂停，保留进度' where id=${id}`;
    } else if (action === "configure") {
      if (hours === undefined) throw new Problem("请指定间隔");
      await tx`update radar.sources set interval_hours=${hours},trial_ends_at=null,next_at=case when enabled and ${hours}::int>0
        then now()+${hours}::int*interval '1 hour' end where id=${id}`;
    } else {
      if (permissionNotice(s.kind) && !s.approvedAt) {
        if (!authorized) throw new Problem("请先确认此来源的读取及使用许可");
        await tx`update radar.sources set approved_at=now() where id=${id}`;
      }
      if (s.state === "queued") throw new Problem("该信源已在队列中", 409);
      const until = await limitUntil(tx, { kind: s.kind, target: s.target });
      if (until) throw new Problem("该站仍在限流期，请在 " + until + " 后再试", 429);
      if (s.blockedUntil && s.blockedUntil > new Date()) throw new Problem("尚在限流期，请到期后继续", 429);
      await tx`update radar.sources set enabled=true,state='queued',trial_ends_at=case when trial_ends_at>now() then trial_ends_at end,next_at=null,message='排队中' where id=${id}`;
    }
  });
}

// 只调整用户确认的那一组编号。列表过期则整批拒绝，避免误启新订阅或改掉手动周期。
export async function scheduleGroup(
  db: Db,
  group: keyof typeof scheduleHours,
  action: "start" | "pause",
  ids: number[],
) {
  return db.begin(async (tx) => {
    await tx`select id from radar.sources where id=any(${ids}::int[]) order by id for update`;
    const chosen = (await sources(tx)).filter((s) => ids.includes(s.id));
    const start = action === "start";
    if (
      !ids.length ||
      chosen.length !== ids.length ||
      chosen.some(
        (s) =>
          sourceGroup(s) !== group ||
          (start ? !canSchedule(s) || isScheduled(s) : !isScheduled(s) || s.state === "running"),
      )
    )
      throw new Problem("信源状态有变化或正在采集，请刷新后再试。", 409);
    for (const s of chosen) {
      if (!start) {
        await tx`update radar.sources set enabled=false, next_at=null, state='idle', message='已暂停，保留进度' where id=${s.id}`;
        continue;
      }
      const cooldown = await limitUntil(tx, s);
      await tx`update radar.sources set enabled=true,interval_hours=${scheduleHours[group]},trial_ends_at=null,
        next_at=greatest(now(),blocked_until,${cooldown ?? null}::timestamptz),
        message='已启用定期采集，等待下一轮' where id=${s.id}`;
    }
    return { count: chosen.length };
  });
}

// 使用现有 worker，常规频率保持为零；关机错过的时间不延长试跑。
export function startTrial(db: Db, ids: number[]) {
  return db.begin(async (tx) => {
    // 面板只展示一期试跑；并发开启两批会使先一批从统计中消失。
    await tx`select pg_advisory_xact_lock(83491593)`;
    const [active] = await tx`select id from radar.sources where trial_ends_at>now() limit 1`;
    if (active) throw new Problem("当前有试跑正在进行，不重复启动或延长", 409);
    const feeds = await tx`select id,kind,approved_at,interval_hours,archived,state,quarantined,market_context
      from radar.sources where id in ${tx(ids)} order by id for update`;
    if (
      !ids.length ||
      feeds.length !== ids.length ||
      feeds.some(
        (s) =>
          s.kind === "manual" ||
          s.marketContext ||
          s.archived ||
          s.quarantined ||
          s.intervalHours ||
          (permissionNotice(s.kind) && !s.approvedAt) ||
          !["ok", "idle", "partial"].includes(s.state),
      )
    )
      throw new Problem("仅接受有读取许可、未归档、未在运行的手动需求/供给来源，市场背景另行同步", 409);
    const rows = await tx`update radar.sources set enabled=true,trial_ends_at=now()+interval '48 hours',
      next_at=now(), message='已开启 48 小时试跑，等待首次读取'
      where id in ${tx(ids)} returning trial_ends_at`;
    return { count: rows.length, endsAt: rows[0].trialEndsAt.toISOString() };
  });
}

export async function reserveCredential(q: Tx | Db, kind: string) {
  if (kind !== "youtube" && kind !== "reddit") return;
  const [budget] = await q`insert into radar.credential_budget as b(platform,day,used)
    values(${kind},(now() at time zone 'Asia/Shanghai')::date,1)
    on conflict(platform) do update set day=excluded.day,used=case when b.day=excluded.day then b.used+1 else 1 end
    where b.day<>excluded.day or b.used<${REQUEST_LIMIT} returning used`;
  if (!budget) {
    const [r] = await q`select date_trunc('day',now(),'Asia/Shanghai')+interval '24 hours' as tomorrow`;
    throw new CollectError("rate", "该平台今日免费请求预留已达上限，预览与采集共用", r.tomorrow.toISOString());
  }
}

export async function pauseCredential(q: Tx | Db, kind: string) {
  if (kind !== "reddit" && kind !== "youtube") return;
  await q`update radar.sources set enabled=false,state='blocked',quarantined=true,next_at=null,
    message='专用凭据已被拒绝，同一凭据的采集已暂停，请检查配置后手动恢复'
    where kind=${kind} and not archived and state<>'running'`;
}

async function reserve(tx: Tx, feed: Feed) {
  const [budget] = await tx`select count(*)::int as n from radar.requests where source_id=${feed.id}
      and created_at>=date_trunc('day',now(),'Asia/Shanghai')`;
  if (budget.n >= REQUEST_LIMIT) {
    const [row] = await tx`select date_trunc('day',now(),'Asia/Shanghai')+interval '24 hours' as tomorrow`;
    return { until: row.tomorrow.toISOString() as string };
  }
  await reserveCredential(tx, feed.kind);
  const [r] = await tx`insert into radar.requests(source_id) values(${feed.id}) returning id`;
  return { id: Number(r.id) };
}

// 到期时只取消仍在队列、从未发出的任务；不打断已发出的页面，也不补派错过的请求。
async function releaseExpired(q: Db | Tx) {
  await q`update radar.sources set state='idle',next_at=null,message='试跑已结束，已取消未发出的请求'
    where state='queued' and trial_ends_at<=now()`;
}

export async function runNext(db: Db, opts: Collectors = {}, onEvidenceRun?:()=>void) {
  const claimed = await db.begin(async (tx) => {
    const [feed] = await tx<(Feed & { lastAttempt: Date })[]>`update radar.sources set state='running',last_attempt=now(),message='正在读取',
      last_new=0,last_changed=0,next_at=null where id=(
    select id from radar.sources where not archived and enabled and kind<>'manual' and (state='queued' or
      (state not in ('running','blocked') and (interval_hours>0 or trial_ends_at>now()) and next_at<=now()))
      and (trial_ends_at is null or trial_ends_at>now())
      and (blocked_until is null or blocked_until<=now())
    order by (state='queued') desc,last_attempt nulls first,id for update skip locked limit 1)
    returning id,kind,target,query,cursor,last_success,last_attempt,interval_hours,supply_only,market_context,allow_public_dns,approved_at,trial_ends_at`;
    if (!feed) return;
    const [run] = await tx`insert into radar.source_runs(source_id,started_at)
      values(${feed.id},${feed.lastAttempt}) returning id`;
    return { feed, runId: run.id as string };
  });
  if (!claimed) {
    await releaseExpired(db);
    return false;
  }
  const { feed, runId } = claimed;
  if(!feed.marketContext)onEvidenceRun?.();
  let requestId: number | undefined;
  let savedPages = 0;
  const period = feed.trialEndsAt ? 6 : feed.intervalHours;
  const next = (retryAt?: string) => {
    if (!period) return null;
    const when = new Date(Math.max(Date.now() + period * 3600000, retryAt ? Date.parse(retryAt) : 0));
    return feed.trialEndsAt && when >= feed.trialEndsAt ? null : when;
  };
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      if (opts.signal?.aborted) throw new CollectError("temporary", "已停止，保留进度");
      if (feed.supplyOnly && (feed.kind === "explore" || feed.kind === "network"))
        throw new CollectError("invalid", "原广域配置误设为供给，已停止，未更改原始反馈");
      if (permissionNotice(feed.kind) && !feed.approvedAt)
        throw new CollectError("permission", "该来源尚未确认用途许可，请先确认后再启用");
      const until = await limitUntil(db, feed);
      if (until) throw new CollectError("rate", "该站仍在限流期，尚未发送请求", until);
      const result: ExplorePage = await readSource(feed, opts, async () => {
        // 首次申请 Reddit 应用令牌与读取内容各占一次预留；本地文件不消耗网络额度。
        if (requestId) {
          await db`update radar.requests set outcome='ok' where id=${requestId}`;
          requestId = undefined;
        }
        if (feed.trialEndsAt && feed.trialEndsAt.getTime() <= Date.now())
          throw new CollectError("temporary", "试跑已结束，不再发起请求");
        const slot = await db.begin((tx) => reserve(tx, feed));
        if (slot.until) throw new CollectError("rate", "今日请求额度用完", slot.until);
        requestId = slot.id;
        if (opts.signal?.aborted || (feed.trialEndsAt && feed.trialEndsAt.getTime() <= Date.now())) {
          await db`update radar.requests set outcome='not_sent' where id=${requestId!}`;
          requestId = undefined;
          throw new CollectError("temporary", "请求预留期间已停止或到期，未发送");
        }
      });
      const finished = !result.more;
      const done = finished && !result.incomplete;
      const end = finished || page === MAX_PAGES - 1;
      const changedIds = await db.begin(async (tx) => {
        const platform =
          feed.kind === "explore"
            ? feed.target
            : feed.kind === "redditfeed"
              ? "reddit"
              : feed.kind === "hnlinks"
                ? "hn"
                : feed.kind;
        const isolate = feed.kind === "explore" && finished && !!result.unavailable?.length;
        if (isolate) {
          await tx`delete from radar.origins o using radar.evidence e
            where o.source_id=${feed.id} and o.evidence_id=e.id and e.platform=${platform}
            and e.external_id=any(${result.unavailable!}::text[])`;
        }
        const { added, changed, revised } = feed.marketContext ? await saveMarketPage(tx,feed.id,result.items,!feed.lastSuccess) : await savePage(tx, feed.id, platform, result.items, {
          historical: !feed.lastSuccess,
          supplyOnly: feed.supplyOnly,
          since: ["github", "hn"].includes(feed.kind) ? null : feed.lastSuccess,
        });
        if (done) await tx`insert into radar.activity(event,source_id) values('complete',${feed.id})`;
        if (end) await tx`update radar.source_runs set outcome=${done ? "complete" : "partial"},finished_at=greatest(now(),started_at)
          where id=${runId} and outcome is null`;
        if (requestId) await tx`update radar.requests set outcome='ok' where id=${requestId}`;
        await tx`update radar.sources set cursor=${tx.json(result.cursor as postgres.JSONValue)},
          checkpoint=${!finished},last_new=last_new+${added},last_changed=last_changed+${changed},
          state=${done ? "ok" : end ? "partial" : "running"},message=${finished ? result.note || "已完成" : end ? "已保存断点，还有后续页面" : "正在翻页"},
          last_success=case when ${done} then now() else last_success end,
          quarantined=case when ${done || isolate} then false when ${result.cursor.verify === "repository"} then true else quarantined end,
          blocked_until=null,next_at=${end ? next() : null}
          where id=${feed.id}`;
        return revised;
      });
      savedPages++;
      requestId = undefined;
      if (!feed.marketContext&&changedIds.length) {
        try {
          await startDemand(db, changedIds);
        } catch {
          console.error("原文已入库，初筛未入队。可在今日雷达手动分析。");
        }
      }
      if (finished) break;
      feed.cursor = result.cursor;
    }
  } catch (e) {
    const error =
      e instanceof CollectError
        ? e
        : e instanceof Problem
          ? new CollectError("invalid", e.message)
          : new CollectError("temporary", "本页无法处理，已保留断点。请核查数据和连接。");
    const denied = error.kind === "permission";
    const state = denied
      ? "blocked"
      : error.kind === "rate"
        ? "limited"
        : error.kind === "invalid"
          ? "error"
          : "partial";
    await db.begin(async (tx) => {
      if (requestId) await tx`update radar.requests set outcome=${error.kind} where id=${requestId}`;
      const outcome = denied ? "blocked" : error.kind === "rate" ? "limited" : opts.signal?.aborted ? "interrupted"
        : savedPages > 0 ? "partial" : "error";
      await tx`update radar.source_runs set outcome=${outcome},finished_at=greatest(now(),started_at) where id=${runId} and outcome is null`;
      await tx`update radar.sources set state=${state},message=${error.message},checkpoint=true,
        enabled=enabled and not ${denied || state === "error"},quarantined=quarantined or ${denied},
        blocked_until=${error.retryAt ?? null},next_at=${denied || state === "error" ? null : next(error.retryAt)} where id=${feed.id}`;
      if (error.kind === "rate" && error.retryAt && error.message !== "今日请求额度用完") {
        await rememberLimit(tx, feed, error.retryAt);
      }
      if (error.credential) await pauseCredential(tx, feed.kind);
    });
  }
  return true;
}

export async function recover(db: Db) {
  await db.begin(async (tx) => {
    await releaseExpired(tx);
    await tx`update radar.requests set outcome='interrupted' where outcome='reserved'`;
    await tx`update radar.source_runs set outcome='interrupted',finished_at=greatest(now(),started_at) where outcome is null`;
    await tx`update radar.sources set state='partial',checkpoint=true,message='上次中断，可从已保存页继续',
      next_at=case when trial_ends_at > now() then now() when interval_hours>0 then now()+interval_hours*interval '1 hour' end where state='running'`;
  });
}

export async function expireYoutube(db: Db) {
  await db.begin(async (tx) => {
    const expired = await tx`select id from radar.evidence where platform='youtube' and not withdrawn
      and seen_at<now()-interval '30 days' for update`;
    for (const e of expired) await withdraw(tx, e.id);
  });
}

export async function work(db: Db, signal: AbortSignal, clients: Collectors, ready?: () => void) {
  const lock = await db.reserve();
  try {
    const [row] = await lock`select pg_try_advisory_lock(83491592) as acquired`;
    if (!row.acquired) throw new Error("采集进程已启动");
    await recover(db);
    await recoverDemand(db);
    await recoverStudies(db);
    await recoverInquiries(db);
    await expireYoutube(db);
    ready?.();
    let lastSweep = Date.now();
    let collected = false;
    let previousBatch = new Date();
    while (!signal.aborted) {
      if (Date.now() - lastSweep > 3600000) {
        await expireYoutube(db);
        lastSweep = Date.now();
      }
      if (await runNext(db, { ...clients, signal },()=>{collected=true;}))continue;
      if (signal.aborted) break;
      // 每批最多六条；两批之间优先检查新采集，所有本机推理共用同一后台。
      try {
        if (await runDemand(db, signal)) continue;
      } catch {
        console.error("初筛队列不可用，保留原有采集和规则判断。");
      }
      if (collected) {
        collected = false;
        try {
          await queueTopStudies(db);
          await autoInvestigate(db, previousBatch);
          previousBatch = new Date();
        } catch {
          console.error("本地候选研究入队失败；采集继续");
        }
      }
      try {
        if (await runStudy(db, signal)) continue;
        if (await runInquiry(db, signal, { fetcher: clients.fetcher })) continue;
      } catch {
        console.error("本地候选研究未完成，请检查队列");
      }
      await pause(1800, undefined, { signal }).catch(() => {});
    }
  } finally {
    await lock`select pg_advisory_unlock(83491592)`;
    lock.release();
  }
}
