import { useEffect,useRef,useState } from "react";
import type { Evidence } from "../types.ts";
import { api,Empty,Icon,local,Modal,Segment,Submit,Field,type Workspace } from "./shared.tsx";
import { Pool } from "./evidence.tsx";
import { MarketContextDirectory } from "./sources.tsx";

type Lane={configured:number;permitted:number;scheduled:number;completeSources:number;status:string};
type Overview={start:string;end:string;workerOk:boolean;raw:Lane&{counts:{total:number;fresh:number;history:number;unknown:number}};context:Lane;
  sources:{id:number;name:string;mode:"raw"|"context";kind:string;permitted:boolean;scheduled:boolean;state:string;lastCompleteAt:string|null;complete:number;incomplete:number;running:number;logged:boolean}[];
  brief:{items:{type:"direction"|"raw";id:number;title:string;reason:string;publishedAt:string|null;discoveredAt:string|null;historical:boolean;source:string}[];examinedCandidates:number;ruleSampleLimit:number;readingTargetMinutes:number;note:string}};
type ContextPage={items:{cluster:string;urls:number;latest:string;title:string;excerpt:string;url:string;publishedAt:string|null;historical:boolean;observations:number;sourceCount:number;references:{sourceId:number;sourceName:string;url:string;publishedAt:string|null}[]}[];nextPage:number|null;start:string;end:string;scopeSources:number};
type Direction={id:number;title:string|null;query:string|null;state:"watch"|"archived";version:number;needsFreshText:boolean;createdAt:string;updatedAt:string;hiddenLinks:number;
  evidence:{id:number;title:string;url:string|null;sourceName:string;kind:string;confirmed:boolean;resolved:boolean;publishedAt:string|null;discoveredAt:string;historical:boolean;freeAlternative:boolean}[];
  assessment:{visible:number;unreviewed:number;confirmedPain:number;independentCases:number;unknownAuthors:number;counters:number;freeAlternatives:number;next:string}};
type Directions={items:Direction[];nextPage:number|null};
const status:Record<string,string>={unavailable:"无当前获准来源",unobserved:"本日完整覆盖未观察到",incomplete:"实际批次不完整",partial:"部分来源完成",observed:"本日已有完整批次（有限窗口）"};
const fields=(fd:FormData)=>({title:String(fd.get("title")??"").trim(),query:String(fd.get("query")??"").trim()});
function useRead<T>(path:string,version:unknown){
  const [data,setData]=useState<T|null>(null),[error,setError]=useState(""),[retry,setRetry]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setData(null);setError("");
    void api<T>(path,undefined,controller.signal).then(r=>{if(!controller.signal.aborted)setData(r);}).catch(e=>{if(!controller.signal.aborted)setError((e as Error).message);});
    return()=>controller.abort();
  },[path,version,retry]);
  return {data,error,retry:()=>setRetry(n=>n+1)};
}
function ReadState({error,retry}:{error:string;retry:()=>void}){
  return error?<p className="error" role="alert">{error} <button className="btn" onClick={retry}>重试</button></p>:<p role="status">正在读取本机当前记录…</p>;
}
function Context({w,overview,version,initial}:{w:Workspace;overview:Overview|null;version:string;initial:string}){
  const [days,setDays]=useState(7),[source,setSource]=useState(initial.startsWith("context:")?initial.slice(8):"0"),[page,setPage]=useState(1);
  const result=useRead<ContextPage>("discovery/context?days="+days+"&source="+source+"&page="+page,version);
  return <>
    <section className="panel">
      <div className="line"><h2>市场背景 · 热点、政策与供给</h2><span className="spacer"/><Segment active={String(days)} items={{7:"近 7 天",30:"近 30 天"}} onChange={v=>{setDays(Number(v));setPage(1);}}/></div>
      <p>独立背景收录，不是买家证据、不做自动初筛。同原文链接及较具体的同标题候选合并显示，保留来源观察与原链接；转载数不是需求热度。</p>
      <label>背景信源 <select value={source} onChange={e=>{setSource(e.target.value);setPage(1);}}>
        <option value="0">全部当前背景信源</option>{w.d.sources.filter(s=>s.marketContext&&!s.archived).map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
      </select></label>
      {result.data?<>
        <p className="muted">收录窗口 {local(result.data.start)} 至 {local(result.data.end)} · 当前允许 {result.data.scopeSources} 个来源</p>
        {!result.data.items.length&&<Empty title={result.data.scopeSources===0?"没有当前获准背景来源":overview?.context.status==="observed"?"当前窗口暂无可显示背景":"尚无可读背景记录"}>检查授权、完整批次或配置；空不代表市场没有变化。</Empty>}
        {result.data.items.map(r=><article className="discovery-item" key={r.cluster}>
          <b>{r.title}</b><p dir="auto">{r.excerpt}</p>
          <small>{r.publishedAt?local(r.publishedAt):"发布日期未知"} · 最近首次观察 {local(r.latest)}{r.historical?" · 回灌/旧资料":""}</small>
          <p className="muted">背景合并观察 {r.observations} 次 · {r.sourceCount} 个订阅 · {r.urls} 个规范原地址（非独立事件数）</p>
          <div className="line">{r.references.map(ref=><a href={ref.url} key={ref.sourceId+":"+ref.url} rel="noreferrer" target="_blank">{ref.sourceName} <Icon name="link" size={14}/></a>)}</div>
        </article>)}
        <div className="line">{page>1&&<button className="btn" onClick={()=>setPage(p=>p-1)}>上一页</button>}{result.data.nextPage&&<button className="btn" onClick={()=>setPage(p=>p+1)}>下一页</button>}</div>
      </>:<ReadState {...result}/>}
    </section>
    <MarketContextDirectory w={w}/>
  </>;
}
function SelectDirection({item,w,done,close}:{item:Evidence;w:Workspace;done:()=>void;close:()=>void}){
  const [target,select]=useState(""),[page,setPage]=useState(1);
  const existing=useRead<Directions>("discovery/directions?state=watch&page="+page,0);
  const selection=existing.data?.items.find(d=>String(d.id)===target);
  return <Modal title="加入待验证方向" close={close}>
    <p><b>{item.title}</b> · 当前原文 #{item.id}</p>
    <p className="muted">只保存你的研究假设与原文关联。不建机会卡、不确认市场或付款、不启动检索、采集或模型。</p>
    <Submit label={target?"确认关联":"保存待核方向"} onSave={async fd=>{
      if(target){if(!selection)throw new Error("请重新选择方向");await api("discovery/directions/"+selection.id,{action:"link",version:selection.version,evidenceId:item.id});}
      else await api("discovery/directions",{...fields(fd),evidenceId:item.id});
      w.toast("已保存待验证线索，未启动调查");done();
    }}>
      <label>新建或关联已有方向<select value={target} onChange={e=>select(e.target.value)}>
        <option value="">新建待核假设</option>{existing.data?.items.map(d=><option key={d.id} value={d.id}>{d.title??"依据变化 · #"+d.id}</option>)}
      </select></label>
      {existing.error&&<ReadState {...existing}/>}
      <div className="line">{page>1&&<button type="button" className="text" onClick={()=>{setPage(p=>p-1);select("");}}>上一组方向</button>}{existing.data?.nextPage&&<button type="button" className="text" onClick={()=>{setPage(p=>p+1);select("");}}>下一组方向</button>}</div>
      {!target&&<><Field label="待核任务假设 *" name="title" max={130} value={item.title.slice(0,130)} required hint="可改成具体任务；不是已验证产品"/>
        <Field label="精准检索词草稿" name="query" max={160} value={item.group??""} hint="自己核对或填写普通公开检索词；仅本机保存，不会发送"/></>}
    </Submit>
  </Modal>;
}
function EditDirection({item,close,done}:{item:Direction;close:()=>void;done:()=>void}){
  return <Modal title={item.needsFreshText?"重新填写当前假设":"编辑待验证方向"} close={close}>
    {item.needsFreshText&&<p className="callout">原文依据发生变化，旧文字已隐藏。先移除不可查看关联，至少保留一条有权引用的原文，再根据当前依据重新填写，不能沿用旧文本。</p>}
    <Submit label="保存研究草稿" onSave={async fd=>{
      await api("discovery/directions/"+item.id,{action:"update",version:item.version,...fields(fd),freshText:fd.has("fresh")});done();
    }}>
      <Field label="任务假设 *" name="title" value={item.title??""} max={130} required/>
      <Field label="精准检索词草稿" name="query" max={160} value={item.query??""}/>
      {item.needsFreshText&&<label className="check confirm"><input type="checkbox" name="fresh" required/>确认根据当前可见原文重新填写，未沿用失权原文。</label>}
    </Submit>
  </Modal>;
}
function Shortlist({w,version,onFind}:{w:Workspace;version:string;onFind:()=>void}){
  const [state,setState]=useState<"watch"|"archived">("watch"),[page,setPage]=useState(1);
  const [edit,setEdit]=useState<Direction|null>(null),[busy,setBusy]=useState(false),[failure,fail]=useState("");
  const [confirm,setConfirm]=useState<{id:number;evidenceId?:number}|null>(null);
  const result=useRead<Directions>("discovery/directions?state="+state+"&page="+page,version);
  const evidenceEpoch=useRef(w.d.evidenceVersion);
  useEffect(()=>{
    if(evidenceEpoch.current!==w.d.evidenceVersion){
      evidenceEpoch.current=w.d.evidenceVersion;
      if(edit){setEdit(null);w.toast("原文或权限已变化，请重新打开当前方向。");}
    }
  },[w.d.evidenceVersion]);
  useEffect(()=>{
    if(edit&&result.data){
      const current=result.data.items.find(d=>d.id===edit.id);
      if(!current||current.version!==edit.version||current.needsFreshText!==edit.needsFreshText){
        setEdit(null);w.toast("方向已经更新，请重新核对。");
      }
    }
  },[result.data,edit]);

  async function prefill(d:Direction){
    try{
      const current=await api<{id:number;version:number;query:string}>("discovery/directions/"+d.id+"/prefill?version="+d.version);
      w.show({type:"source",platform:"hn",target:current.query,directionGuard:{id:current.id,version:current.version}});
    }catch(e){fail((e as Error).message);}
  }
  async function change(item:Direction,action:string,evidenceId?:number){
    if(busy)return;setBusy(true);fail("");
    try{await api("discovery/directions/"+item.id,{action,version:item.version,...(evidenceId?{evidenceId}:{})});setConfirm(null);await w.refresh();}
    catch(e){fail((e as Error).message);}
    finally{setBusy(false);}
  }
  return <section className="panel">
    <div className="line"><h2>待验证方向 · 人工选择</h2><span className="spacer"/><Segment items={{watch:"待核",archived:"归档"}} active={state} onChange={v=>{setState(v==="archived"?"archived":"watch");setPage(1);}}/></div>
    <p>不同作者标识、讨论及原始内容才构成可区分的第二例，仍需核对同一任务。既有卡片付款不归属于此处。</p>
    {failure&&<p className="error" role="alert">{failure}</p>}
    {result.data?<>
      {!result.data.items.length&&<Empty title="暂无此状态的方向"><button className="btn" onClick={onFind}>浏览原始线索</button></Empty>}
      {result.data.items.map(d=><article className="discovery-item" key={d.id}>
        <div className="line"><h3>{d.title??"依据变化，文字暂隐藏 · #"+d.id}</h3><span className="spacer"/><small>待验证</small></div>
        <div className="line"><span>{d.assessment.independentCases} 可区分已核案例</span><span>{d.assessment.unreviewed} 待核</span><span>{d.assessment.counters} 已核反例/供给</span><span>{d.assessment.freeAlternatives} 免费/内置替代线索</span></div>
        <p>{d.assessment.next}</p>
        {d.hiddenLinks>0&&<p className="callout">{d.hiddenLinks} 条关联当前不可查看，不显示其内容。<button className="text" disabled={busy} onClick={()=>setConfirm({id:d.id})}>移除不可查看关联</button></p>}
        {d.evidence.map(e=><div className="line discovery-ref" key={e.id}>
          <button className="text grow" onClick={()=>w.show({type:"review",id:e.id})}>{e.title} · {e.confirmed?"已核":"待核"} {e.freeAlternative?"· 免费替代待评估":""}</button>
          {e.url&&<a href={e.url} target="_blank" rel="noreferrer">原文</a>}
          <button className="text" disabled={busy} onClick={()=>setConfirm({id:d.id,evidenceId:e.id})}>移除关联</button>
        </div>)}
        {confirm?.id===d.id&&<div className="callout">确认解除关联？旧假设与检索词将遮蔽，需要根据当前依据重新填写。<div className="line"><button className="btn" onClick={()=>setConfirm(null)}>取消</button><button className="btn primary" disabled={busy} onClick={()=>void change(d,confirm.evidenceId?"unlink":"detachUnavailable",confirm.evidenceId)}>确认解除</button></div></div>}
        <div className="line">
          <button className="btn" disabled={busy||!!d.hiddenLinks||!d.evidence.length} onClick={()=>setEdit(d)}>{d.needsFreshText?"重新填写":"编辑假设"}</button>
          {state==="watch"&&!d.needsFreshText&&<><button className="btn" onClick={()=>void prefill(d)}>准备精准追踪</button>
            <button className="text" onClick={()=>w.go("pool","search:"+(d.query??""))}>本机查找同任务</button></>}
          <button className="text" onClick={onFind}>找第二例 / 反例</button>
          <span className="spacer"/><button className="text" disabled={busy} onClick={()=>void change(d,state==="watch"?"archive":"restore")}>{state==="watch"?"归档":"恢复观察"}</button>
        </div>
        {d.query&&!d.needsFreshText&&<small>检索草稿：{d.query}（尚未发送）</small>}
      </article>)}
      <div className="line">{page>1&&<button className="btn" onClick={()=>setPage(p=>p-1)}>上一页</button>}{result.data.nextPage&&<button className="btn" onClick={()=>setPage(p=>p+1)}>下一页</button>}</div>
    </>:<ReadState {...result}/>}
    {edit&&<EditDirection item={edit} close={()=>setEdit(null)} done={()=>{setEdit(null);void w.refresh();}}/>}
  </section>;
}
export function DiscoveryHub({w,initial}:{w:Workspace;initial:string}){
  const [tab,setTab]=useState(initial.startsWith("context")?"context":initial==="shortlist"?"shortlist":"raw");
  const [selection,setSelection]=useState<Evidence|null>(null);
  const selecting=useRef(0);
  const evidenceEpoch=useRef(w.d.evidenceVersion);
  useEffect(()=>{
    if(evidenceEpoch.current!==w.d.evidenceVersion){
      evidenceEpoch.current=w.d.evidenceVersion;selecting.current++;
      if(selection){setSelection(null);w.toast("原文或权限已变化，请重新选择。");}
    }
  },[w.d.evidenceVersion]);
  useEffect(()=>()=>{selecting.current++;},[]);

  const version=(w.d.workspaceVersion??"")+":"+w.pageRefresh;
  const read=useRead<Overview>("discovery/overview",version);
  const o=read.data;
  async function selectBrief(id:number){
    const n=++selecting.current;
    try{const r=await api<{item:Evidence}>("evidence/"+id);if(n===selecting.current)setSelection(r.item);}
    catch(e){if(n===selecting.current)w.toast((e as Error).message);}
  }
  return <>
    <section className="panel discovery-overview">
      <h2>今日发现与验证 · 10 分钟目标</h2>
      {o?<>
        <p>北京时间 {local(o.start)} 至 {local(o.end)} · {o.workerOk?"采集后台在线":"采集后台离线，当前记录仍可核对"}</p>
        <div className="discovery-lanes">
          {(["raw","context"] as const).map(k=><div key={k}><b>{k==="raw"?"广域原文":"市场背景"}</b><p>{status[o[k].status]}</p><small>已配置 {o[k].configured} · 允许 {o[k].permitted} · 定时 {o[k].scheduled} · 今日完整 {o[k].completeSources}</small></div>)}
        </div>
        <p>今日广域按库内 ID 去重收录 {o.raw.counts.total} 条（非回灌且原文时间可信 {o.raw.counts.fresh}，历史 {o.raw.counts.history}，时间待核 {o.raw.counts.unknown}）。不是新增买家。</p>
        <details><summary>实际来源覆盖与缺口</summary>{o.sources.map(s=><p key={s.id}>{s.name} · {s.mode==="context"?"背景":"广域"} · {s.permitted?"当前允许":"未获准/已隔离"} · 今日 {s.logged?`完整 ${s.complete} / 未完整 ${s.incomplete} / 运行 ${s.running}`:"无新批次记录，历史失败未知"} · 上次完整 {local(s.lastCompleteAt)}</p>)}</details>
        <h3>今天优先核对 · {o.brief.items.length}/5 项</h3>
        {!o.brief.items.length?<p>{o.raw.status==="observed"?"有限观察中未选出可核对行动；不代表没有需求。":"证据覆盖不足或尚无合适行动；不把空白当市场结论。"}</p>:o.brief.items.map(b=><article key={b.type+":"+b.id} className="discovery-brief">
          <b>{b.title}</b><small>{b.source}{b.historical?" · 回灌":""}{b.publishedAt?" · 原文 "+local(b.publishedAt):b.type==="raw"?" · 原文日期未知":""}</small>
          <p>{b.reason}</p>
          {b.type==="raw"?<div className="line"><button className="text" onClick={()=>w.show({type:"review",id:b.id})}>核对原文</button><button className="btn" onClick={()=>void selectBrief(b.id)}>选择待验证</button></div>:<button className="text" onClick={()=>setTab("shortlist")}>查看待验证方向</button>}
        </article>)}
        <small>{o.brief.note} 今日限量检查候选 {o.brief.examinedCandidates}/{o.brief.ruleSampleLimit}，不保证覆盖全部，也非实际耗时统计。</small>
      </>:<ReadState {...read}/>}
    </section>
    <div className="line section-title"><Segment active={tab} items={{raw:"广域原文",context:"市场背景",shortlist:"待验证方向"}} onChange={setTab}/><span className="spacer"/><button className="text" onClick={()=>w.go("sources","catalog")}>配置来源</button></div>
    {tab==="raw"?<Pool w={w} initial="explore" onDirection={e=>void selectBrief(e.id)}/>:tab==="context"?<Context w={w} overview={o} initial={initial} version={version}/>:<Shortlist w={w} version={version} onFind={()=>setTab("raw")}/>}
    {selection&&<SelectDirection item={selection} w={w} done={()=>{setSelection(null);setTab("shortlist");void w.refresh();}} close={()=>setSelection(null)}/>}
  </>;
}
