import { z } from "zod";
import { day,availableEvidence,evidenceList,type Db,type Tx,type Query } from "./store.ts";
import { evidenceScope,visibleOrigin } from "./evidence-page.ts";
import { Problem,validLink } from "./schema.ts";
import { aiSettings } from "./ai.ts";
import { applyDemand } from "./demand-worker.ts";
import { checkAgain,keywordClue } from "../signals.ts";
import { knownAuthor,type Evidence } from "../types.ts";
import { identityKeyForUrl } from "@aihot/backend/lib/url";
import { beijingMidnight,addDays } from "@aihot/contracts/time";

const id=z.int().positive().max(2147483647);
const title=z.string().trim().min(1).max(130).refine(v=>!v.includes("\0"));
const query=z.string().trim().max(160).refine(v=>!/[\x00-\x1f\x7f]/.test(v)).default("");
export const createDirectionInput=z.strictObject({title,query,evidenceId:id});
const version=z.int().positive();
export const editDirectionInput=z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("update"),version,title,query,freshText:z.boolean().default(false)}),
  z.strictObject({action:z.literal("archive"),version}),
  z.strictObject({action:z.literal("restore"),version}),
  z.strictObject({action:z.literal("detachUnavailable"),version}),
  z.strictObject({action:z.enum(["link","unlink"]),version,evidenceId:id}),
]);
const integer=(max:number)=>z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(0).max(max));
export const contextQuery=z.strictObject({days:integer(30).default(7).refine(n=>n===7||n===30),
  source:integer(2147483647).default(0),page:integer(1000).default(1).refine(n=>n>0),limit:integer(20).default(12).refine(n=>n>0)});
export const directionsQuery=z.strictObject({state:z.enum(["watch","archived"]).default("watch"),
  page:integer(1000).default(1).refine(n=>n>0)});

type Direction={id:number;title:string;query:string;state:"watch"|"archived";version:number;createdAt:Date;updatedAt:Date;basisEvidenceIds:number[];basisInvalidated:boolean};
const iso=(d:Date|null)=>d?.toISOString()??null;
const body=(e:Evidence)=>e.text.normalize("NFKC").trim().replace(/\s+/g," ").toLowerCase();
const author=(e:Evidence)=>e.authorKey?.normalize("NFKC").trim().toLowerCase();
const thread=(e:Evidence)=>e.platform+":"+e.threadId;
const mirror=(a:Evidence,b:Evidence)=>identityKeyForUrl(a.url,{keepFragment:true})===identityKeyForUrl(b.url,{keepFragment:true})||
  (!!body(a)&&body(a)===body(b));
const sameCase=(a:Evidence,b:Evidence)=>(knownAuthor(a.authorKey)&&knownAuthor(b.authorKey)&&author(a)===author(b))||thread(a)===thread(b)||mirror(a,b);
const confirmedPain=(e:Evidence)=>e.confirmed&&e.kind==="pain"&&!e.resolved&&!e.supplyLocked;
const counter=(e:Evidence)=>e.confirmed&&(e.resolved||e.kind==="counter"||e.kind==="supply");
const freeClue=(e:Evidence)=>counter(e)&&/\b(?:free(?:ware)?|built[- ]in|no cost)\b|免费|内置|无费用/i.test(e.title+" "+e.text+" "+e.reason);
// Only manually linked current evidence enters this assessment. Alias and
// discussion distinction is a conservative case signal, not a buyer census;
// payment of any other card never enters this shortlist.
export function summarizeDirection(items:Evidence[]) {
  const visible=items.filter(e=>!e.withdrawn&&validLink(e.url));
  const pain=visible.filter(confirmedPain);
  const unique:Evidence[]=[];
  for(const e of pain.filter(e=>knownAuthor(e.authorKey)&&!!e.threadId.trim()).sort((a,b)=>a.id-b.id)){
    if(!unique.some(x=>sameCase(x,e)))unique.push(e);
  }
  return {visible:visible.length,unreviewed:visible.filter(e=>!e.confirmed).length,confirmedPain:pain.length,
    independentCases:unique.length,unknownAuthors:pain.filter(e=>!knownAuthor(e.authorKey)||!e.threadId.trim()).length,
    counters:visible.filter(counter).length,freeAlternatives:visible.filter(freeClue).length,
    next:visible.some(counter)?"复查反例及现成替代是否已足够；先证伪再继续。":
      unique.length>=2?"已有可区分的第二例；核对是不是同一任务和实际损失。":
      visible.length?"先核对原文，再找不同作者和讨论的第二例；不把单例当市场结论。":"依据失权、撤回或未关联；补实际可见原文。"};
}
function reference(e:Evidence) {
  return {id:e.id,title:e.title,url:validLink(e.url)?e.url:null,sourceName:e.sourceName,platform:e.platform,kind:e.kind,confirmed:e.confirmed,
    resolved:e.resolved,freeAlternative:freeClue(e),publishedAt:e.publishedAt,discoveredAt:e.discoveredAt,historical:e.historical};
}
async function directionsWithin(tx:Tx,state:"watch"|"archived",page=1,limit=20){
  const {ids}=await evidenceScope(tx);
  const rows=await tx<Direction[]>`select * from radar.discovery_directions where state=${state}
    order by updated_at desc,id desc limit ${limit+1} offset ${(page-1)*limit}`;
  const selected=rows.slice(0,limit);
  const links=selected.length?await tx<{directionId:number;evidenceId:number}[]>`select direction_id,evidence_id from radar.discovery_direction_links
    where direction_id=any(${selected.map(d=>d.id)}::int[]) order by evidence_id`:[];
  const evidence=links.length?await evidenceList(tx,[...new Set(links.map(l=>l.evidenceId))],ids):[];
  const byId=new Map(evidence.filter(e=>validLink(e.url)).map(e=>[e.id,e]));
  return {items:selected.map(d=>{
    const linked=links.filter(l=>l.directionId===d.id);
    const items=linked.flatMap(l=>byId.has(l.evidenceId)?[byId.get(l.evidenceId)!]:[]);
    // A copied anchor can disappear while another linked item stays lawful.
    // Preserve basis IDs across unlink, and mask until explicit fresh text.
    const currentIds=new Set(items.map(e=>e.id));
    const mask=!items.length||items.length!==linked.length||d.basisInvalidated||!d.basisEvidenceIds.length||
      !d.basisEvidenceIds.every(id=>currentIds.has(id));
    return {id:d.id,title:mask?null:d.title,query:mask?null:d.query,needsFreshText:mask,state:d.state,version:d.version,
      createdAt:iso(d.createdAt),updatedAt:iso(d.updatedAt),hiddenLinks:linked.length-items.length,
      evidence:items.map(reference),assessment:summarizeDirection(items)};
  }),nextPage:rows.length>limit?page+1:null};
}
// A source form opened from a direction carries its version, not a grant to
// search. Check the current basis before supplying any prefill and immediately
// before the owner's explicit preview/add. Ordinary independent sources retain
// their existing workflows.
export async function currentDirectionDraft(q:Query,guard:{id:number;version:number}){
  const [d]=await q<Direction[]>`select * from radar.discovery_directions where id=${guard.id}`;
  if(!d||d.state!=="watch"||d.version!==guard.version||d.basisInvalidated||!d.basisEvidenceIds.length)
    throw new Problem("待验证方向或文字依据已变化，请重新打开当前草稿",409);
  const links=await q<{evidenceId:number}[]>`select evidence_id from radar.discovery_direction_links where direction_id=${d.id}`;
  const {ids}=await evidenceScope(q);
  const evidence=await evidenceList(q,links.map(l=>l.evidenceId),ids);
  const current=new Set(evidence.filter(e=>validLink(e.url)).map(e=>e.id));
  if(!links.length||current.size!==links.length||!d.basisEvidenceIds.every(id=>current.has(id)))
    throw new Problem("待验证方向依据失权或撤回，请重新填写草稿",409);
  return {id:d.id,version:d.version,query:d.query};
}

export function readDirections(db:Db,input:z.infer<typeof directionsQuery>){
  return db.begin("isolation level repeatable read read only",tx=>directionsWithin(tx,input.state,input.page));
}
async function currentEvidence(tx:Tx,evidenceId:number){
  await tx`select id from radar.evidence where id=${evidenceId} for share`;
  const {ids}=await evidenceScope(tx);
  const [item]=await evidenceList(tx,[evidenceId],ids);
  if(!item||!validLink(item.url))throw new Problem("证据已撤回或当前不可见，未加入方向",409);
  return item;
}
export function createDirection(db:Db,input:unknown){
  const v=createDirectionInput.parse(input);
  return db.begin(async tx=>{
    // Serializes an accidental repeating selection of the same initial item.
    await tx`select id from radar.evidence where id=${v.evidenceId} for update`;
    await currentEvidence(tx,v.evidenceId);
    const [old]=await tx`select d.id,d.version from radar.discovery_directions d join radar.discovery_direction_links l on l.direction_id=d.id
      where d.state='watch' and d.title=${v.title} and d.query=${v.query} and l.evidence_id=${v.evidenceId} order by d.id limit 1`;
    if(old)return {id:old.id,version:old.version,existing:true};
    const [d]=await tx`insert into radar.discovery_directions(title,query,basis_evidence_ids) values(${v.title},${v.query},array[${v.evidenceId}]::int[]) returning id,version`;
    await tx`insert into radar.discovery_direction_links(direction_id,evidence_id) values(${d.id},${v.evidenceId})`;
    return {...d,existing:false};
  });
}
export function editDirection(db:Db,directionId:number,input:unknown){
  const v=editDirectionInput.parse(input);
  return db.begin(async tx=>{
    if(v.action==="link")await currentEvidence(tx,v.evidenceId);
    const [old]=await tx<Direction[]>`select * from radar.discovery_directions where id=${directionId} for update`;
    if(!old)throw new Problem("找不到待验证方向",404);
    if(old.version!==v.version)throw new Problem("方向已有更新，请刷新核对",409);
    if(v.action==="link"){
      if(old.state!=="watch")throw new Problem("先显式恢复该方向",409);
      const [n]=await tx`select count(*)::int as n from radar.discovery_direction_links where direction_id=${directionId}`;
      const existing=await tx`select 1 from radar.discovery_direction_links where direction_id=${directionId} and evidence_id=${v.evidenceId}`;
      if(existing.length)return {id:directionId,version:old.version};
      if(n.n>=30)throw new Problem("每个待验证方向最多 30 条关联；请先清理不相关原文",409);
      await tx`insert into radar.discovery_direction_links(direction_id,evidence_id) values(${directionId},${v.evidenceId})`;
      if(!old.basisEvidenceIds.includes(v.evidenceId))await tx`update radar.discovery_directions set basis_evidence_ids=array_append(basis_evidence_ids,${v.evidenceId}) where id=${directionId}`;
    }else if(v.action==="unlink"){
      if(!(await tx`delete from radar.discovery_direction_links where direction_id=${directionId} and evidence_id=${v.evidenceId} returning evidence_id`).length)
        throw new Problem("关联已变化，请刷新",409);
      await tx`update radar.discovery_directions set basis_invalidated=true where id=${directionId}`;
    }else if(v.action==="update"||v.action==="detachUnavailable"){
      const links=await tx<{evidenceId:number}[]>`select evidence_id from radar.discovery_direction_links where direction_id=${directionId} order by evidence_id`;
      const {ids}=await evidenceScope(tx);
      const visible=(await evidenceList(tx,links.map(l=>l.evidenceId),ids)).filter(e=>validLink(e.url));
      const permitted=new Set(visible.map(e=>e.id));
      const hidden=links.filter(l=>!permitted.has(l.evidenceId));
      if(v.action==="detachUnavailable"){
        if(!hidden.length)return {id:directionId,version:old.version};
        await tx`delete from radar.discovery_direction_links where direction_id=${directionId} and evidence_id=any(${hidden.map(l=>l.evidenceId)}::int[])`;
        await tx`update radar.discovery_directions set basis_invalidated=true where id=${directionId}`;
      }else{
        if(!visible.length||hidden.length)throw new Problem("先移除不可查看的关联，并至少关联一条当前可见依据",409);
        const masked=old.basisInvalidated||!old.basisEvidenceIds.length||!old.basisEvidenceIds.every(id=>permitted.has(id));
        if(masked&&(!v.freshText||v.title===old.title||(!!old.query&&v.query===old.query)))
          throw new Problem("原文本依据已变化；请使用当前可见资料重新填写标题和检索词，不要沿用旧文本",409);
        await tx`update radar.discovery_directions set title=${v.title},query=${v.query},basis_evidence_ids=${[...permitted]}::int[],basis_invalidated=false where id=${directionId}`;
      }
    }else{
      await tx`update radar.discovery_directions set state=${v.action==="archive"?"archived":"watch"} where id=${directionId}`;
    }
    const [saved]=await tx`update radar.discovery_directions set version=version+1,updated_at=now() where id=${directionId} returning id,version`;
    return saved;
  });
}

export function readMarketContext(db:Db,input:z.infer<typeof contextQuery>,now=new Date()) {
  return db.begin("isolation level repeatable read read only",async tx=>{
    const {allowed}=await evidenceScope(tx);
    const ids=allowed.filter(s=>s.marketContext&&!s.archived&&(!input.source||s.id===input.source)).map(s=>s.id);
    const start=beijingMidnight(addDays(day(now),1-input.days));
    // Collapse identical canonical URLs first; then exact normalized headlines
    // if sufficiently specific. No fuzzy/cross-language equivalence claim.
    const grouped=await tx`with visible as materialized(
        select m.*,s.name as source_name from radar.market_context_items m join radar.sources s on s.id=m.source_id
        where m.source_id=any(${ids}::int[]) and not m.withdrawn and m.discovered_at>=${start} and m.discovered_at<=${now}
      ), canonical as (
        select distinct on(canonical_key) * from visible order by canonical_key,seen_at desc,id desc
      ), tagged as (select *,coalesce(title_key,canonical_key) as cluster from canonical),
      clusters as (select cluster,max(discovered_at) latest,count(*)::int as urls from tagged group by cluster),
      page as (select * from clusters order by latest desc,cluster limit ${input.limit+1} offset ${(input.page-1)*input.limit})
      select p.cluster,p.urls,p.latest,rep.title,rep.excerpt,rep.url,rep.published_at,rep.historical,
        (select count(*)::int from visible v join tagged t using(canonical_key) where t.cluster=p.cluster) as observations,
        (select count(distinct v.source_id)::int from visible v join tagged t using(canonical_key) where t.cluster=p.cluster) as source_count,
        (select coalesce(jsonb_agg(ref),'[]'::jsonb) from (
          select distinct v.source_id as "sourceId",v.source_name as "sourceName",v.url,v.published_at as "publishedAt"
          from visible v join tagged t using(canonical_key) where t.cluster=p.cluster order by v.source_id,v.url limit 8
        ) ref) as references
      from page p join lateral(select title,excerpt,url,published_at,historical from tagged where cluster=p.cluster order by discovered_at desc,id desc limit 1) rep on true
      order by p.latest desc,p.cluster`;
    return {items:grouped.slice(0,input.limit).map(r=>({...r,latest:iso(r.latest),publishedAt:iso(r.publishedAt),
      references:r.references.filter((ref:{url:string})=>validLink(ref.url))})),nextPage:grouped.length>input.limit?input.page+1:null,
      start:start.toISOString(),end:now.toISOString(),scopeSources:ids.length};
  });
}

type BriefItem={type:"direction"|"raw";id:number;title:string;reason:string;publishedAt:string|null;discoveredAt:string|null;historical:boolean;source:string};
function firstPersonCue(e:Evidence) {
  return /\b(?:i|we|my|our)\b.{0,100}\b(?:every|have to|need to|spen[dt]|struggl\w*|couldn['’]t|can['’]t|unable|keep|wish|difficult|take care)\b|我(?:们)?.{0,45}(?:每次|每周|每天|不得不|需要|反复|试了|想找|无法|耗时)/is.test(e.title+" "+e.text);
}
export function readDiscoveryOverview(db:Db,workerOk:boolean,now=new Date()){
  return db.begin("isolation level repeatable read read only",async tx=>{
    const {allowed,rows}=await evidenceScope(tx);
    const mode=(s:typeof rows[number])=>s.marketContext?"context":s.broadIntake||s.kind==="explore"||s.kind==="network"?"raw":null;
    const active=rows.filter(s=>!s.archived&&mode(s));
    const allowedIds=new Set(allowed.map(s=>s.id));
    const broad=active.filter(s=>mode(s)==="raw"&&allowedIds.has(s.id)).map(s=>s.id);
    const start=beijingMidnight(day(now));
    const observed=await tx<{sourceId:number;complete:number;incomplete:number;running:number}[]>`select source_id,
      count(*) filter(where outcome='complete' and finished_at<=${now})::int as complete,
      count(*) filter(where outcome<>'complete' and finished_at<=${now})::int as incomplete,
      count(*) filter(where finished_at is null or finished_at>${now})::int as running
      from radar.source_runs where source_id=any(${active.map(s=>s.id)}::int[]) and started_at between ${start} and ${now} group by source_id`;
    const receipts=new Map(observed.map(r=>[r.sourceId,r]));
    const coverage=active.map(s=>({id:s.id,name:s.name,mode:mode(s)!,kind:s.kind,permitted:allowedIds.has(s.id),
      scheduled:s.enabled&&s.intervalHours>0&&!s.trialEndsAt,state:s.state,lastCompleteAt:iso(s.lastSuccess),
      complete:receipts.get(s.id)?.complete??0,incomplete:receipts.get(s.id)?.incomplete??0,running:receipts.get(s.id)?.running??0,
      logged:receipts.has(s.id)}));
    const lane=(kind:"raw"|"context")=>{
      const feeds=coverage.filter(s=>s.mode===kind), permitted=feeds.filter(s=>s.permitted);
      const complete=permitted.filter(s=>s.complete>0).length;
      return {configured:feeds.length,permitted:permitted.length,scheduled:permitted.filter(s=>s.scheduled).length,completeSources:complete,
        status:!permitted.length?"unavailable":!complete?permitted.some(s=>s.incomplete>0)?"incomplete":"unobserved":
          complete<permitted.length||permitted.some(s=>s.incomplete>0)?"partial":"observed"};
    };
    const [count]=await tx`select count(*)::int total,
      count(*) filter(where not e.historical and e.published_at<=${now})::int fresh,
      count(*) filter(where e.historical and e.published_at<=${now})::int history,
      count(*) filter(where e.published_at is null or e.published_at>${now})::int unknown
      from radar.evidence e where ${availableEvidence(tx)} and ${visibleOrigin(tx,broad)} and e.discovered_at between ${start} and ${now}`;
    const selected=(await directionsWithin(tx,"watch",1,10)).items;
    const chosen:BriefItem[]=selected.filter(d=>d.title&&d.evidence.length).map(d=>({type:"direction",id:d.id,title:d.title!,reason:d.assessment.next,
      publishedAt:null,discoveredAt:d.createdAt,historical:false,source:"人工选择 · 待核方向"}));
    // Separate bounded buckets prevent a high-volume recognized category from
    // consuming every slot before an unfamiliar single case can reach review.
    const rawRows=await tx<{id:number}[]>`select id from (
      select e.id,row_number() over(partition by e.kind order by e.discovered_at desc,e.id desc) n
      from radar.evidence e where ${availableEvidence(tx)} and ${visibleOrigin(tx,broad)} and e.discovered_at between ${start} and ${now}
      and not e.supply_locked and not e.resolved and e.kind in ('pain','related','noise')
      and not exists(select 1 from radar.discovery_direction_links l join radar.discovery_directions d on d.id=l.direction_id where l.evidence_id=e.id and d.state='watch')
    ) samples where n<=20`;
    const raw=rawRows.length?await evidenceList(tx,rawRows.map(r=>r.id),broad):[];
    if(raw.length)await applyDemand(tx,raw,await aiSettings(db,tx),true);
    const score=(e:Evidence)=>e.confirmed&&e.kind==="pain"?5:e.demand?.kind==="repeat"||e.demand?.kind==="pain"?4:e.kind==="pain"?3:checkAgain(e)||keywordClue(e.title,e.text)||firstPersonCue(e)?2:0;
    const ranked=raw.filter(e=>validLink(e.url)&&score(e)>0).sort((a,b)=>score(b)-score(a)||b.id-a.id);
    const novelty=ranked.find(e=>(e.kind==="noise"||(!e.group&&!e.confirmed))&&firstPersonCue(e));
    const picks:Evidence[]=[];
    for(const e of [...(novelty?[novelty]:[]),...ranked]){
      if(!picks.some(x=>x.id===e.id||sameCase(x,e)))picks.push(e);
      if(picks.length>=5)break;
    }
    const suggestions:BriefItem[]=picks.map(e=>({type:"raw",id:e.id,title:e.title,source:e.sourceName,
      publishedAt:e.publishedAt,discoveredAt:e.discoveredAt,historical:e.historical,
      reason:(e.confirmed?"人工核实原文，方向仍待验":score(e)===4?"已有当前 AI 初判，待核":e.id===novelty?.id?"陌生/未分类任务提示，待核":"规则提示，待人工核对")+"；先找独立第二例及现成替代。"}));
    const items=[...chosen.slice(0,2),...suggestions.slice(0,5-Math.min(2,chosen.length))].concat(chosen.slice(2)).slice(0,5);
    return {start:iso(start),end:iso(now),workerOk,raw:{...lane("raw"),counts:count},context:lane("context"),sources:coverage,
      brief:{items,examinedCandidates:rawRows.length,ruleSampleLimit:60,readingTargetMinutes:10,
        note:"今日收录（含回灌/日期未知）限量规则初选及人工方向，非全网、非市场需求结论；无完整覆盖不代表无机会。"}};
  });
}
