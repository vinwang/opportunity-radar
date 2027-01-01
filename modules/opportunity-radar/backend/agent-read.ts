import { z } from "zod";
import { assess } from "./judge.ts";
import { safeReference, researchBrief } from "./brief.ts";
import { publicExcerpt } from "./demand.ts";
import { cloudSafe } from "./ai.ts";
import { localReady } from "./local-research.ts";
import { Problem } from "./schema.ts";
import { availableEvidence, evidenceList, type Db, type Tx } from "./store.ts";
import { visibleEvents } from "./card-followup.ts";
import { permissionNotice, type Card, type Evidence, type Opportunity, type Source } from "../types.ts";

import { agentId, cardPage, evidencePage, changePage } from "../agent-protocol.ts";

type Feed = Pick<Source,"id"|"kind"|"state"|"archived"|"quarantined"|"needsApproval"|"enabled"|"checkpoint"> & {
  approved: boolean; lastSuccess:Date|null; lastAttempt:Date|null; nextAt:Date|null; trialEndsAt:Date|null; blockedUntil:Date|null; intervalHours:number;
};
async function sourceScope(tx: Tx) {
  const rows = await tx<Feed[]>`select id,kind,state,archived,quarantined,enabled,checkpoint,last_success,last_attempt,next_at,
    interval_hours,trial_ends_at,blocked_until,approved_at is not null as approved from radar.sources`;
  const feeds = rows.map((s) => ({...s,needsApproval:!!permissionNotice(s.kind) && !s.approved}));
  return {feeds, allowed:feeds.filter((s) => !s.quarantined && !s.archived && !s.needsApproval && s.state!=="blocked").map((s) => s.id)};
}
function activeCard(tx: Tx) {
  return tx`c.decision not in ('paused','dropped') and not exists(select 1 from radar.product_settings p
    where p.product_key=c.product_key and (p.reason='dismiss' or cardinality(p.risks)>0))`;
}
function visibleOrigin(tx: Tx, allowed: number[]) {
  return tx`exists(select 1 from radar.origins o join radar.sources ss on ss.id=o.source_id
    where o.evidence_id=e.id and o.source_id=any(${allowed}::int[]) and (ss.kind<>'manual' or e.manual))`;
}
type CardRow = Omit<Opportunity,"reviewOn"|"updatedAt"> & { updatedAt: Date; reviewDay: string|null };
const asCard = ({reviewDay,...c}: CardRow): Opportunity => ({...c,reviewOn:reviewDay,updatedAt:c.updatedAt.toISOString()});

async function getCard(tx: Tx,id:number) {
  const [row] = await tx<CardRow[]>`select c.*,c.review_on::text as review_day from radar.cards c
    where c.id=${id} and ${activeCard(tx)}`;
  if (!row) throw new Problem("该机会不可用或未在当前活动机会库中",404);
  return asCard(row);
}
function allowedEvidence(e:Evidence, cardId:number, allowed:ReadonlySet<number>) {
  return !e.withdrawn && e.kind!=="noise" && (e.sourceIds ?? [e.sourceId]).some((id) => allowed.has(id)) &&
    (e.level<2 || (e.confirmed && e.proofFor===cardId)) && safeAgentReference(e);
}

// Keyset scanning only within one saved card's permitted links; no entire
// workspace, topics, notes, author identifiers, or arbitrary URL requests.
async function selected(tx:Tx, cardId:number, allowed:number[], afterId:number, limit:number) {
  const rows = await tx<{id:number}[]>`select e.id from radar.links l join radar.evidence e on e.id=l.evidence_id
    where l.card_id=${cardId} and e.id>${afterId} and ${availableEvidence(tx)} and e.kind<>'noise'
      and (e.level<2 or (e.confirmed and e.proof_for=${cardId})) and ${visibleOrigin(tx,allowed)}
    order by e.id limit ${limit+1}`;
  const scanned = rows.slice(0,limit).map((r) => r.id);
  const items = scanned.length ? (await evidenceList(tx,scanned)).filter((e) => allowedEvidence(e,cardId,new Set(allowed)))
    .sort((a,b) => a.id-b.id) : [];
  return {items,omittedUnsafe:scanned.length-items.length,more:rows.length>limit, nextAfter:rows.length>limit ? scanned.at(-1)! : null};
}

const iso = (d:Date|null) => d?.toISOString() ?? null;
// Only concise business hypothesis fields, not rationale, user notes, names
// from authors, configured addresses, or logs. Suppress suspicious text rather
// than attempting to reconstruct or send it to another model for redaction.
function sensitiveAgentText(raw:string) {
  return /\b(?:bearer|secret|api[_ -]?key|token|credentials?|password|authorization|cookies?|private key|private message)\b\s*[:= ]|\b(?:key|pwd|pin|otp|ssn|passcode|recovery code|access code|verification code|login code)\b|\b(?:sk-|ghp_|github_pat_|xox[baprs]-)[a-z0-9_-]+|\beyJ[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+\b|\b(?:passport|my name is|iban|routing number|bank account|personal data)\b|登录码|验证码|恢复码|访问码|授权码|口令|身份证|私信|微信号|密码|密钥|联系方式|住址|账号|账户|客户编号|姓名|我叫|病历|银行卡|(?:^|\s)(?:sudo|curl|SELECT |Traceback|Stack trace)|[{}]{2}/i.test(raw);
}
export function agentField(value:string, cap=180) {
  const raw=value.normalize("NFKC");
  if (sensitiveAgentText(raw)) return null;
  const clean=raw.replace(/(?:https?:\/\/|www\.|\S+@|@)\S+|(?:\+?\d[\d ()-]{6,}\d)|[a-z\d_-]{24,}|[a-z]:\\\S+|\/(?:home|Users)\/\S+/gi,"〔已隐藏〕")
    .replace(/[\s\p{Cc}\p{Cf}]+/gu," ").trim();
  // Apply the same privacy predicate even to short inputs. Reject excessive
  // text instead of letting a pre-check truncation hide a credential marker.
  if(!clean||clean.length>350||!cloudSafe(clean.length<12?clean+" ordinary text":clean))return null;
  return clean.slice(0,cap);
}

// Imported or free-form links can be access URLs even on a public host. For
// this optional Agent export accept only conservative URL shapes. Never strip
// meaningful parameters and pretend the resulting link is the original.
export function safeAgentReference(e:Evidence) {
  if(!safeReference(e))return false;
  try {
    const u=new URL(e.url);
    const path=decodeURIComponent(u.pathname).normalize("NFKC");
    const host=u.hostname.toLowerCase();
    // Decoded path data may contain opaque credentials (including JWTs),
    // parameters, or encoded URL delimiters even without a query string.
    if(/[\x00-\x20@=;%?#\\<>]|\/(?:private|login|reset|invite|admin|accounts?|settings|secret|token|session|api[_-]?key|key|pwd|pin|ssn|password|passcode|credentials?|auth|signin|verification|otp|signature|signed|access|账号|账户)(?:\/|$)/i.test(path)||
      sensitiveAgentText(path)||path.split("/").some((s)=>/^[a-z0-9_.+~-]{24,}$/i.test(s)))return false;
    const hn=host==="news.ycombinator.com"&&path==="/item"&&u.searchParams.size===1&&/^\d{1,12}$/.test(u.searchParams.get("id")??"");
    const gh=host==="github.com"&&/^\/[\w.-]+\/[\w.-]+\/(?:issues|pull|discussions)\/\d+\/?$/.test(path)&&!u.search;
    const stack=/(?:^|\.)(?:stackoverflow\.com|stackexchange\.com)$/.test(host)&&/^\/questions\/\d+(?:\/[^/]+){0,2}\/?$/.test(path)&&!u.search;
    const yt=(host==="youtube.com"||host==="www.youtube.com")&&path==="/watch"&&/^[\w-]{11}$/.test(u.searchParams.get("v")??"")&&
      (u.searchParams.size===1||u.searchParams.size===2&&/^Ug[A-Za-z0-9_-]{12,70}$/.test(u.searchParams.get("lc")??""));
    if(u.search&&!hn&&!yt)return false;
    if(u.hash&&!/^#(?:(?:issuecomment|discussioncomment|pullrequestreview|answer|comment|post)-)?[0-9]{1,20}$/i.test(u.hash))return false;
    return !e.manual||hn||gh||stack||yt;
  } catch {return false;}
}

export function agentEvidence(e:Evidence, cardId:number) {
  // Called after current permitted-card reference filtering; no raw notes,
  // original title, pseudonym, external object IDs or private import excerpts.
  const safe=safeAgentReference(e);
  // The shared marker check sees the entire normalized source text before the
  // common excerpt helper can truncate it. In particular a credential named
  // later in a post must also suppress an earlier fragment of that credential.
  const text=safe&&!e.manual&&!sensitiveAgentText(e.text.normalize("NFKC"))?publicExcerpt(e):"";
  return { id:e.id, url:safe?e.url:null, kind:e.kind, level:e.level, confirmed:e.confirmed,
    resolved:e.resolved, historical:e.historical, publishedAt:e.publishedAt,
    discoveredAt:e.discoveredAt, cost:e.confirmed && e.cost && (e.level<2 || e.proofFor===cardId),
    excerpt:text&&cloudSafe(text)?agentField(text,240):null };
}

const CARD_MAX=500;
async function cardData(tx:Tx, card:Opportunity, allowed:number[], now:Date) {
  const rows=await selected(tx,card.id,allowed,0,CARD_MAX);
  const complete=!rows.more;
  const scoped:Card = {...card,evidenceIds:rows.items.map((e)=>e.id),
    assessment:assess(card,rows.items,now),recommended:false};
  return {card:scoped,items:rows.items,complete,omittedUnsafe:rows.omittedUnsafe};
}
async function cardEvents(tx:Tx,card:Card,items:Evidence[], now:Date) {
  const rows=await tx<Parameters<typeof visibleEvents>[2]>`select event_key,card_id,evidence_id,kind,baseline,occurred_at,due_on::text,acknowledged_at
    from radar.opportunity_events where card_id=${card.id} and not baseline and
      (evidence_id=any(${card.evidenceIds}::int[]) or (kind='due' and due_on=${card.reviewOn}::date))`;
  return visibleEvents(card,items,rows,new Set(),now).filter((e)=>e.pending);
}
function smallAssessment(card:Card) {
  const a=card.assessment;
  return {authors:a.people,discussions:a.threads,platforms:a.platforms,highestLevel:a.level,hasCost:a.hasCost,
    confirmedCounters:a.counterCount,eligible:a.eligible,missing:a.missing};
}
export function listAgentCards(db:Db, input:z.infer<typeof cardPage>, now=new Date()) {
  return db.begin("isolation level repeatable read read only",async(tx)=>{
    const page=cardPage.parse(input);
    const {allowed}=await sourceScope(tx);
    const rows=await tx<CardRow[]>`select c.*,c.review_on::text as review_day from radar.cards c
      where c.id>${page.afterId} and ${activeCard(tx)} order by c.id limit ${page.limit+1}`;
    const items=[];
    for (const row of rows.slice(0,page.limit)) {
      const data=await cardData(tx,asCard(row),allowed,now);
      const evidence=data.items.slice().sort((a,b)=>Number(b.confirmed)-Number(a.confirmed)||
        b.level-a.level||a.id-b.id);
      const counter=evidence.find((e)=>e.confirmed&&(e.kind==="counter"||e.kind==="supply"||e.resolved));
      const refs=[...new Map([...(counter?[counter]:[]),...evidence].map((e)=>[e.id,e])).values()].slice(0,3);
      items.push({id:data.card.id,title:agentField(data.card.title),decision:data.card.decision,
        reviewOn:data.card.reviewOn,assessment:data.complete&&data.items.length?smallAssessment(data.card):null,
        visibleSafeReferences:data.items.length, omittedUnsafe:data.omittedUnsafe, referenceScanComplete:data.complete,
        pendingChanges:data.complete?(await cardEvents(tx,data.card,data.items,now)).length:null,
        references:refs.map((e)=>agentEvidence(e,data.card.id))});
    }
    return {items,nextAfter:rows.length>page.limit?items.at(-1)!.id:null,
      note:"仅活动的已保存机会及当前可安全引用的关联；复算条件仅基于此子集，未扫描完整或无安全依据时为未知。缺证或限制不代表零需求。"};
  });
}
export function readAgentEvidence(db:Db,id:number,input:z.infer<typeof evidencePage>) {
  return db.begin("isolation level repeatable read read only",async(tx)=>{
    const card=await getCard(tx,agentId.parse(id));
    const {allowed}=await sourceScope(tx);
    const page=evidencePage.parse(input);
    const rows=await selected(tx,card.id,allowed,page.afterId,page.limit);
    return {cardId:card.id,items:rows.items.map((e)=>agentEvidence(e,card.id)),omittedUnsafe:rows.omittedUnsafe,nextAfter:rows.nextAfter,
      note:"只含当前允许的公开 HTTPS 依据，手工或疑似私密材料不提供正文；部分引用不可安全提供，页内条数可能少于上限。"};
  });
}
export function readAgentBrief(db:Db,id:number,now=new Date()) {
  return db.begin("isolation level repeatable read read only",async(tx)=>{
    const {feeds,allowed}=await sourceScope(tx);
    const data=await cardData(tx,await getCard(tx,agentId.parse(id)),allowed,now);
    if (!data.complete) throw new Problem("关联数量超过只读核查上限，请在工作台按证据复查",409);
    const c=data.card;
    const clean={...c,title:agentField(c.title)??"",buyer:agentField(c.buyer)??"",problem:agentField(c.problem,240)??"",
      alternative:agentField(c.alternative,240)??"",gap:agentField(c.gap,240)??"",channel:agentField(c.channel)??"",
      nextStep:agentField(c.nextStep,240)??"",stopRule:agentField(c.stopRule,240)??"",rationale:""};
    return {cardId:c.id,brief:researchBrief({cards:[clean],evidence:data.items,sources:feeds,generatedAt:now.toISOString()},c.id)};
  });
}
export function readAgentChanges(db:Db,id:number,input:z.infer<typeof changePage>,now=new Date()) {
  return db.begin("isolation level repeatable read read only",async(tx)=>{
    const {allowed}=await sourceScope(tx);
    const data=await cardData(tx,await getCard(tx,agentId.parse(id)),allowed,now);
    if (!data.complete) throw new Problem("关联数量超过只读核查上限",409);
    const page=changePage.parse(input);
    const rows=(await cardEvents(tx,data.card,data.items,now)).sort((a,b)=>
      (b.recordedAt??b.dueOn??"").localeCompare(a.recordedAt??a.dueOn??"")||(a.evidenceId??0)-(b.evidenceId??0));
    const offset=(page.page-1)*page.limit;
    // Do not expose acknowledgement keys or mutate acknowledgement state.
    return {cardId:data.card.id,items:rows.slice(offset,offset+page.limit).map(({kind,evidenceId,recordedAt,dueOn})=>({kind,evidenceId,recordedAt,dueOn})),
      pending:rows.length,nextPage:offset+page.limit<rows.length && page.page<2000?page.page+1:null};
  });
}

export function readDiagnostics(db:Db,workerOk:boolean,now=new Date()) {
  return db.begin("isolation level repeatable read read only",async(tx)=>{
    const {feeds,allowed}=await sourceScope(tx);
    const active=feeds.filter((s)=>s.kind!=="manual"&&!s.archived);
    const allowedIds=new Set(allowed);
    const eligible=active.filter((s)=>allowedIds.has(s.id)&&s.enabled&&(!s.blockedUntil||s.blockedUntil<=now)&&
      (!s.trialEndsAt||s.trialEndsAt>now));
    const due=eligible.filter((s)=>s.state==="queued"||s.state!=="running"&&s.state!=="blocked"&&
      (s.intervalHours>0||!!s.trialEndsAt)&&s.nextAt!=null&&s.nextAt<=now);
    const sourceStates={idle:0,queued:0,running:0,ok:0,partial:0,error:0,blocked:0,limited:0};
    for(const s of active) sourceStates[s.state]++;
    const lastComplete=active.filter((s)=>allowedIds.has(s.id)&&s.lastSuccess&&s.lastSuccess<=now)
      .map((s)=>s.lastSuccess!).sort((a,b)=>b.getTime()-a.getTime())[0]??null;
    const since=new Date(now.getTime()-7*86400000);
    const runs=await tx<{outcome:string|null; n:number}[]>`select case when finished_at<=${now} then outcome end as outcome,count(*)::int n from radar.source_runs
      where started_at>=${since} and started_at<=${now} group by 1`;
    const errors=await tx<{outcome:string; finishedAt:Date}[]>`select outcome,finished_at from radar.source_runs
      where outcome in ('partial','error','blocked','limited','interrupted') and finished_at>=${since} and finished_at<=${now}
      order by finished_at desc,id desc limit 12`;
    const [legacy]=await tx`select count(*)::int n from radar.activity a where event='complete' and occurred_at>=${since} and occurred_at<=${now}
      and not exists(select 1 from radar.source_runs r where r.source_id=a.source_id and r.started_at<=a.occurred_at)`;
    const requests=await tx<{outcome:string;n:number}[]>`select outcome,count(*)::int n from radar.requests
      where created_at>=${since} and created_at<=${now} group by outcome`;
    const reviews=await tx<{state:string;n:number}[]>`select r.state,count(*)::int n from radar.demand_reviews r join radar.evidence e
      on e.id=r.evidence_id and e.revision=r.revision where ${availableEvidence(tx)} and ${visibleOrigin(tx,allowed)}
      group by r.state`;
    const [candidate]=await tx`select count(*)::int n from radar.evidence e
      where ${availableEvidence(tx)} and ${visibleOrigin(tx,allowed)} and not e.manual and not e.supply_locked and not e.resolved and not e.confirmed
        and e.kind in ('pain','related') and e.platform in ('rss','hn','github','network','appstore','wordpress','firefox','v2ex')
        and not exists(select 1 from radar.demand_reviews r where r.evidence_id=e.id and r.revision=e.revision)`;
    const [ai]=await tx`select provider,approved,daily_limit,
      (select count(*)::int from radar.receipt_attempts where started_at>${new Date(now.getTime()-86400000)} and started_at<=${now}) as used,
      (select count(*)::int from radar.receipts where blocked) as unknown
      from radar.ai_config where id=1`;
    const outcome={complete:0,partial:0,error:0,blocked:0,limited:0,interrupted:0,running:0};
    for(const r of runs) if(Object.hasOwn(outcome,r.outcome??"running")) outcome[(r.outcome??"running") as keyof typeof outcome]=r.n;
    const count=(name:string)=>reviews.find((r)=>r.state===name)?.n??0;
    return {checkedAt:now.toISOString(),workerOnline:workerOk,activeSources:active.length,sourceStates,
      awaitingPermission:active.filter((s)=>s.needsApproval||s.quarantined).length,eligibleDueOrQueued:due.length,lastCompleteAt:iso(lastComplete),
      collection7d:{loggedRuns:outcome,legacyComplete:legacy.n,requestReservations:requests.reduce((n,r)=>n+r.n,0),
        knownNotSent:requests.find((r)=>r.outcome==="not_sent")?.n??0,
        uncertainReservations:requests.filter((r)=>r.outcome==="reserved"||r.outcome==="interrupted").reduce((n,r)=>n+r.n,0),
        recentIncomplete:errors.map((r)=>({outcome:r.outcome,at:iso(r.finishedAt)})),
        note:"实际预留不是实发或费用；旧日志只有成功下限，历史失败率未知。"},
      demand:{visibleCurrentReceipts:{queued:count("queued"),running:count("running"),failed:count("failed"),ready:count("ready")},
        candidateWithoutCurrentReceiptUpperBound:candidate.n,exactEligibleUnprocessed:null,
        note:"候选未逐条执行短摘与权限安全门槛，非可送模型数量；失败不等于已排队。"},
      model:ai?{provider:ai.provider==="local"?"local":"compatible",configurationApproved:!!ai.approved,
        localReady:localReady(),compatibleCredentialReady:null,compatibleBudgetMayAllow:ai.provider==="openai"?!!ai.approved&&ai.unknown===0&&ai.used<ai.dailyLimit:null,
        attempts24h:ai.used,attemptLimit:ai.dailyLimit,blockedReceipts:ai.unknown,remoteOnline:null,supplierCharge:null}:null};
  });
}
