import { createHash } from "node:crypto";
import { z } from "zod";
import { availableEvidence, evidenceList, sources, type Db, type Tx, type Query } from "./store.ts";
import { Problem } from "./schema.ts";
import { permissionNotice, type Evidence } from "../types.ts";
import { aiSettings } from "./ai.ts";
import { applyDemand } from "./demand-worker.ts";
import { checkAgain } from "../signals.ts";
import { beijingDate, beijingMidnight } from "@aihot/contracts/time";

const integer=(max:number)=>z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(0).max(max));
export const evidencePageQuery=z.strictObject({
  q:z.string().max(300).default(""), kind:z.enum(["","pain","counter","supply","related","noise"]).default(""),
  state:z.enum(["","demand","explore","intake","pending","verified","recall","paid","changed","fresh","history","trial"]).default(""),
  source:integer(2147483647).default(0), period:integer(90).default(0).refine(n=>[0,7,30,90].includes(n)),
  group:z.string().max(80).default(""), ids:z.string().max(6000).regex(/^(?:[1-9]\d{0,9}(?:,[1-9]\d{0,9}){0,499})?$/).default("").refine(v=>!v||v.split(",").every(x=>Number(x)<=2147483647)), cursor:z.string().max(512).optional(),
  limit:integer(50).default(30).refine(n=>n>0),
});
type Input=z.infer<typeof evidencePageQuery>;
type Feed={id:number;name:string;kind:string;approved:boolean;quarantined:boolean;state:string;archived:boolean;broadIntake:boolean;marketContext:boolean;enabled:boolean;intervalHours:number;lastSuccess:Date|null;trialEndsAt:Date|null};
export async function evidenceScope(tx:Query) {
  const rows=await tx<Feed[]>`select id,name,kind,approved_at is not null as approved,quarantined,state,archived,broad_intake,market_context,enabled,interval_hours,last_success,trial_ends_at from radar.sources`;
  // Archiving stops collection but retains lawful history for the owner.
  const allowed=rows.filter(s=>!s.quarantined&&s.state!=="blocked"&&(!permissionNotice(s.kind as Parameters<typeof permissionNotice>[0])||s.approved));
  return {allowed,ids:allowed.map(s=>s.id),rows};
}
export function visibleOrigin(tx:Tx,ids:number[]) {
  return tx`exists(select 1 from radar.origins o join radar.sources s on s.id=o.source_id
    where o.evidence_id=e.id and o.source_id=any(${ids}::int[]) and (s.kind<>'manual' or e.manual))`;
}
export function poolContext(db:Db,now=new Date()) {
  return db.begin("isolation level repeatable read read only",async tx=>{
    const {ids}=await evidenceScope(tx);
    const [count]=await tx`select count(*)::int as n from radar.evidence e where ${availableEvidence(tx)} and ${visibleOrigin(tx,ids)}`;
    const groups=await tx<{label:string;count:number}[]>`select group_label as label,count(*)::int as count from radar.evidence e
      where ${availableEvidence(tx)} and ${visibleOrigin(tx,ids)} and group_label is not null and group_label<>'' group by group_label order by group_label`;
    const cards=await tx<{id:number,title:string,evidenceIds:number[]}[]>`select c.id,c.title,coalesce(array_agg(l.evidence_id) filter(where l.evidence_id is not null),'{}') as evidence_ids
      from radar.cards c left join radar.links l on l.card_id=c.id and exists(select 1 from radar.evidence e where e.id=l.evidence_id and ${availableEvidence(tx)} and ${visibleOrigin(tx,ids)}) group by c.id order by c.id`;
    return {poolOnly:true,poolCount:count.n,poolGroups:groups,poolCards:cards,sources:await sources(tx),generatedAt:now.toISOString(),
      evidence:[],cards:[],logs:[],report:"",exportVersion:1};
  });
}
const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0,24);
const exactTime=z.iso.datetime({precision:6});
const position=z.strictObject({id:z.int().positive().max(2147483647),discovered:exactTime,published:exactTime.nullable()});
type Position=z.infer<typeof position>;
const pageCursor=z.strictObject({
  f:z.string().regex(/^[a-f0-9]{24}$/), t:z.int().nonnegative(),u:z.int().nonnegative().max(2147483647),
  v:z.string().max(120),a:position,
});
function decodeCursor(cursor:string) {
  try {
    if(!/^[A-Za-z0-9_-]+$/.test(cursor))throw new Error();
    return pageCursor.parse(JSON.parse(Buffer.from(cursor,"base64url").toString("utf8")));
  }catch{throw new Problem("分页位置无效，请重新查找");}
}

// The private cluster uses a C locale. Use a necessary literal fragment of
// the JS-normalized query, rather than assuming SQL lower() implements Unicode.
// Non-ASCII cased letters/marks are left for bounded exact JS matching. The
// only non-ASCII characters whose Unicode lower-case mapping includes ASCII
// letters are Kelvin sign (k) and capital dotted I (i + combining dot).
function candidateTerm(search:string) {
  const runs=[""];
  for(const c of search){
    if(c.codePointAt(0)!>127&&/[\p{Cased}\p{Mark}]/u.test(c))runs.push("");
    else runs[runs.length-1]+=c;
  }
  return runs.sort((a,b)=>b.length-a.length)[0];
}
const matches=(x:Evidence,p:Input)=>{
  if(p.kind&&x.kind!==p.kind)return false;
  if(p.q.trim()&&![x.title,x.text,x.platform,x.externalId,x.url,x.reason,x.group,...(x.mentionedUrls??[])].join(" ").toLowerCase().includes(p.q.trim().toLowerCase()))return false;
  if(p.state==="demand")return x.demand?.kind==="pain"||x.demand?.kind==="repeat";
  if(p.state==="recall")return checkAgain(x);
  if(p.state==="paid")return x.kind==="pain"&&!x.resolved&&x.level>=2;
  return true;
};
export function readEvidencePage(db:Db,input:Input,now=new Date(),version="standalone") {
  const {cursor,...p}=input;
  return db.begin("isolation level repeatable read read only",async tx=>{
    const {allowed,ids,rows:allSources}=await evidenceScope(tx);
    const filterHash=digest(p);
    const checkpoint=cursor?decodeCursor(cursor):null;
    if(checkpoint&&checkpoint.f!==filterHash)throw new Problem("筛选条件已变化，请重新从第一页读取");
    if(checkpoint&&checkpoint.v!==version)throw new Problem("证据已有变化，请从第一页重新读取",409);
    const asOf=checkpoint?new Date(checkpoint.t):now;
    const upper=checkpoint?checkpoint.u:(await tx`select coalesce(max(id),0) n from radar.evidence`)[0].n as number;
    let after:Position|null=checkpoint?.a??null;
    if(!Number.isFinite(+asOf)||asOf>now||(after&&after.id>upper))throw new Problem("分页位置无效，请重新查找");
    // Full PostgreSQL microsecond timestamps from the prior snapshot, never a
    // JS Date or today's possibly edited anchor. Detect a changed anchor even
    // before the asynchronous commit notification reaches this server.
    if(after){
      const [current]=await tx<Position[]>`select id,
        to_char(discovered_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as discovered,
        to_char(published_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as published
        from radar.evidence where id=${after.id}`;
      if(!current||current.discovered!==after.discovered||current.published!==after.published)
        throw new Problem("原文排序时间已变化，请从第一页重新读取",409);
    }
    const broad=allowed.filter(s=>!s.archived&&(s.kind==="explore"||s.kind==="network"||s.broadIntake)).map(s=>s.id);
    const intake=allowed.filter(s=>!s.archived&&s.broadIntake).map(s=>s.id);
    const trialEnd=Math.max(0,...allSources.map(s=>s.trialEndsAt?.getTime()??0));
    const trial=allowed.filter(s=>!s.archived&&s.trialEndsAt?.getTime()===trialEnd).map(s=>s.id);
    const search=p.q.trim().toLowerCase();
    const candidate=candidateTerm(search);
    const items:Evidence[]=[];
    let more=false,scanned=0;
    const ai=await aiSettings(db,tx);
    // Literal search and eligibility are applied before the ordered SQL LIMIT.
    // Some filters depend on exact current JS classifiers; examine bounded
    // batches of candidates without silently replacing these with approximations.
    while(items.length<p.limit&&scanned<1000) {
      // Bind cursor timestamps first as text. postgres.js otherwise infers
      // timestamptz and reserializes a string through JS Date (millisecond loss).
      const rows:Position[]=await tx<Position[]>`select e.id,
        to_char(e.discovered_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as discovered,
        to_char(e.published_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as published from radar.evidence e
        ${search?tx`cross join lateral(select concat_ws(' ',e.title,e.body,e.platform,e.external_id,e.url,e.reason,coalesce(e.group_label,'')) ||
          case when cardinality(e.mentioned_urls)>0 then ' '||array_to_string(e.mentioned_urls,' ') else '' end as text) s`:tx``}
        where e.id<=${upper} and e.discovered_at<=${asOf} and ${availableEvidence(tx)} and ${visibleOrigin(tx,ids)}
        ${after?tx`and (e.discovered_at<${after.discovered}::text::timestamptz or
          (e.discovered_at=${after.discovered}::text::timestamptz and (
          (${after.published}::text::timestamptz is not null and (e.published_at is null or e.published_at<${after.published}::text::timestamptz)) or
          (e.published_at is not distinct from ${after.published}::text::timestamptz and e.id<${after.id}))))`:tx``}
        ${p.source?tx`and ${visibleOrigin(tx,ids.includes(p.source)?[p.source]:[])}`:tx``}
        ${p.group?tx`and e.group_label=${p.group}`:tx``}
        ${p.ids?tx`and e.id=any(${p.ids.split(",").map(Number)}::int[])`:tx``}
        ${p.period?tx`and e.published_at between ${new Date(asOf.getTime()-p.period*86400000)} and ${asOf}`:tx``}
        ${search?tx`and (${candidate?tx`strpos(translate(replace(replace(s.text,'K','k'),'İ','i̇'),'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz'),${candidate})>0`:tx`octet_length(s.text)<>char_length(s.text)`}
          or ${'发布帖介绍自己的产品或版本，仅用于核对市场供给'.includes(search)})`:tx``}
        ${p.kind&&p.kind!=="supply"?tx`and e.kind=${p.kind}`:tx``}
        ${p.state==="pending"?tx`and not e.confirmed`:tx``}
        ${p.state==="verified"?tx`and e.confirmed`:tx``}
        ${p.state==="history"?tx`and e.historical`:tx``}
        ${p.state==="fresh"?tx`and not e.historical and e.discovered_at>=${beijingMidnight(beijingDate(asOf))}`:tx``}
        ${p.state==="paid"?tx`and e.kind='pain' and not e.resolved and e.level>=2`:tx``}
        ${p.state==="recall"?tx`and not e.confirmed and not e.resolved and e.kind in ('related','noise')`:tx``}
        ${p.state==="demand"?tx`and exists(select 1 from radar.demand_reviews d where d.evidence_id=e.id and d.revision=e.revision and d.state='ready')`:tx``}
        ${p.state==="changed"?tx`and e.id in (select evidence_id from (select evidence_id from radar.monitor_changes order by changed_at desc,id desc limit 100) m)`:tx``}
        ${p.state==="explore"||p.state==="intake"?tx`and ${visibleOrigin(tx,p.state==="intake"?intake:broad)}`:tx``}
        ${p.state==="trial"?tx`and e.first_source_id=any(${trial}::int[]) and e.discovered_at>=${new Date(Math.max(0,trialEnd-48*3600000))}
          and e.discovered_at<${new Date(trialEnd)} and e.discovered_at>(select min(a.occurred_at) from radar.activity a
          where a.source_id=e.first_source_id and a.event='complete' and a.occurred_at>=${new Date(Math.max(0,trialEnd-48*3600000))} and a.occurred_at<${new Date(trialEnd)})`:tx``}
        order by e.discovered_at desc,e.published_at desc nulls last,e.id desc limit 101`;
      const batch=rows.slice(0,100);
      const evidence=batch.length?await evidenceList(tx,batch.map(r=>r.id),ids):[];
      if(evidence.length)await applyDemand(tx,evidence,ai,true);
      const byId=new Map(evidence.map(e=>[e.id,e]));
      let used=0;
      for(const row of batch) {
        after=row;scanned++;used++;
        const x=byId.get(row.id);
        if(x&&matches(x,p))items.push(x);
        if(items.length>=p.limit)break;
      }
      more=rows.length>used;
      if(!more||!batch.length)break;
    }
    return {items,scanned,nextCursor:more&&after?Buffer.from(JSON.stringify({f:filterHash,t:+asOf,u:upper,v:version,a:after})).toString("base64url"):null,asOf:asOf.toISOString()};
  });
}


export function readPoolEvidence(db:Db,id:number) {
  return db.begin("isolation level repeatable read read only",async tx=>{
    const {ids}=await evidenceScope(tx);
    const [e]=await evidenceList(tx,[id],ids);
    if(!e)throw new Problem("证据已撤回或当前不可见，请重新筛选",404);
    await applyDemand(tx,[e],await aiSettings(db,tx),true);
    const changes=await tx<{id:number;evidenceId:number;revision:number;previous:string;current:string;changedAt:Date}[]>`select id,evidence_id,revision,previous,current_excerpt as current,changed_at
      from radar.monitor_changes where evidence_id=${id} order by changed_at desc,id desc limit 20`;
    return {item:e,changes:changes.map(c=>({...c,changedAt:c.changedAt.toISOString()}))};
  });
}
