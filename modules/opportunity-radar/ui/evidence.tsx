import { useEffect, useState } from "react";
import { parseImport } from "../import-format.ts";
import type { Evidence, EvidenceKind, Topic } from "../types.ts";
import { topicCard } from "../topic-routing.ts";
import { trialStats } from "../trial.ts";
import {
  api,
  TopicAction,
  DemandHint,
  Empty,
  EvidenceRow,
  Field,
  grades,
  Icon,
  kinds,
  local,
  Modal,
  platforms,
  prettyDate,
  Submit,
  type Workspace,
} from "./shared.tsx";

const text = (fd: FormData, name: string) => String(fd.get(name) ?? "").trim();
export function Review({ x, w, back }: { x: Evidence; w: Workspace; back: () => void }) {
  const [version] = useState(x.revision);
  const [kind, setKind] = useState(x.kind),
    [level, setLevel] = useState(Math.max(1, x.level));
  const [withdraw, ask] = useState(false),
    [error, setError] = useState("");
  const saved=w.d.poolCards??w.d.cards;
  const cards = saved.filter((c) => c.evidenceIds.includes(x.id));
  const [destination, pick] = useState("");
  const available = saved.filter((c) => !c.evidenceIds.includes(x.id));
  return (
    <Modal title="核对证据" close={back}>
      <div className="line">
        <span className="platform">
          {platforms[x.platform] ?? x.platform} · {x.type === "post" ? "原帖" : "评论"}
        </span>
        <span className="spacer" />
        <a href={x.url} target="_blank" rel="noreferrer">
          {x.platform === "appstore" ? "查看评价区" : "查看原文"} <Icon name="link" size={15} />
        </a>
      </div>
      <h2 className="large">{x.title}</h2>
      <div className="meta">
        {!x.publishedAt && x.updatedAt ? "原文更新 " + prettyDate(x.updatedAt) : "原文 " + prettyDate(x.publishedAt)}
        　·　采入 {local(x.discoveredAt)}
        {x.historical ? "　·　历史样本" : ""}
      </div>
      <blockquote>{x.text || "来源未提供正文，请核查原文。"}</blockquote>
      <DemandHint item={x} />
      {!!x.mentionedUrls?.length && (
        <section className="callout">
          <b>评论中引用的原帖</b>
          <p>以下链接用于回查，未采集被引用平台的评论。证据只计在 Hacker News。</p>
          {x.mentionedUrls.map((url) => (
            <p key={url}>
              <a href={url} rel="noreferrer" target="_blank">
                {url}
              </a>
            </p>
          ))}
        </section>
      )}
      {x.supplyLocked && (
        <div className="callout">这是供给专用来源。请另录买家的独立反馈，不能把厂商自述作为成交。</div>
      )}
      {w.d.changes
        ?.filter((y) => y.evidenceId === x.id)
        .map((y) => (
          <details key={y.id}>
            <summary>供给变动 · {local(y.changedAt)}</summary>
            <p>之前：{y.previous}</p>
            <p>当前：{y.current}</p>
          </details>
        ))}
      {x.priorNote && (
        <details>
          <summary>原文有更新 · 查看先前笔记</summary>
          <p>{x.priorNote}</p>
        </details>
      )}
      <details>
        <summary>原始标识与归属</summary>
        <dl className="facts">
          <div>
            <dt>来源</dt>
            <dd>{x.sourceName}</dd>
          </div>
          <div>
            <dt>原生 ID</dt>
            <dd>{x.externalId}</dd>
          </div>
          <div>
            <dt>讨论串</dt>
            <dd>{x.threadId}</dd>
          </div>
          <div>
            <dt>最近核对</dt>
            <dd>
              {local(x.seenAt)} · 版本 {x.revision}
            </dd>
          </div>
        </dl>
      </details>
      <div className="line subhead">
        <h3>关联机会</h3>
        <span className="spacer" />
        <button className="text" onClick={() => w.show({ type: "edit", ids: [x.id], group: x.group ?? undefined })}>
          <Icon name="plus" size={16} />
          创建机会
        </button>
      </div>
      {cards.map((c) => (
        <button key={c.id} className="mini-card" onClick={() => w.show({ type: "card", id: c.id })}>
          {c.title}
          <Icon name="right" size={15} />
        </button>
      ))}
      {available.length > 0 && (
        <div className="card-connect">
          <select aria-label="选择要关联的机会" value={destination} onChange={(e) => pick(e.target.value)}>
            <option value="">关联到已有机会…</option>
            {available.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
          <button
            className="btn"
            type="button"
            disabled={!destination}
            onClick={() => w.show({ type: "edit", id: Number(destination), ids: [x.id] })}
          >
            核对关联
          </button>
        </div>
      )}
      <hr />
      {withdraw ? (
        <section className="danger-zone">
          <b>确定从雷达撤回这条资料？</b>
          <p>将清除正文、笔记与关联，重新计算相关机会。重复采集不会恢复，操作不可撤销。</p>
          {error && <p role="alert">{error}</p>}
          <div className="line">
            <button className="btn" onClick={() => ask(false)}>
              取消
            </button>
            <button
              className="btn danger"
              onClick={async () => {
                try {
                  await api("evidence/" + x.id + "/withdraw", { revision: version });
                  await w.done("已撤回并更新相关机会");
                } catch (e) {
                  setError((e as Error).message);
                }
              }}
            >
              确定撤回
            </button>
          </div>
        </section>
      ) : (
        <Submit
          label="保存复核"
          extra={
            <button type="button" className="text red" onClick={() => ask(true)}>
              撤回资料
            </button>
          }
          onSave={async (fd) => {
            const n = kind === "pain" ? level : 0;
            await api("evidence/" + x.id + "/review", {
              kind,
              level: n,
              revision: version,
              proofFor: n >= 2 && fd.get("proofFor") ? Number(fd.get("proofFor")) : null,
              cost: n > 0 && fd.has("cost"),
              resolved: fd.has("resolved"),
              reason: text(fd, "reason"),
              group: text(fd, "group") || null,
              confirmed: fd.has("confirmed"),
              person: text(fd, "person"),
              clearPerson: fd.has("clearPerson"),
            });
            await w.done("已保存复核，相关机会已重算");
          }}
        >
          <div className="form-pair">
            <label>
              反馈性质
              <select value={kind} onChange={(e) => setKind(e.target.value as EvidenceKind)}>
                {Object.entries(kinds).map(([k, l]) => (
                  <option key={k} value={k} disabled={x.supplyLocked && k === "pain"}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
            <label>
              付费等级
              <select
                value={kind === "pain" ? level : 0}
                disabled={kind !== "pain"}
                onChange={(e) => setLevel(Number(e.target.value))}
              >
                {grades.map((g, i) => (
                  <option key={i} value={i} disabled={i === 0}>
                    E{i} · {g}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {kind === "pain" && level >= 2 && (
            <label>
              付费证据仅用于
              <select name="proofFor" defaultValue={x.proofFor ?? ""}>
                <option value="">选择已关联的机会卡</option>
                {cards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
              <small>先关联机会，确认同一任务再计入。E4 须有本方案的真实成交依据，不填写私密订单信息。</small>
            </label>
          )}
          <Field label="任务分组" name="group" max={80} value={x.group ?? ""} hint="同一任务填同一名称，不确定时留空" />
          <label>
            独立需求方标识
            <input
              name="person"
              maxLength={100}
              placeholder={x.authorKey ? "留空保留当前匿名标识" : "未知不计人数，可填非实名代号"}
            />
            <small>同一个人请用相同代号。仅在能核实时合并，不记录个人信息。</small>
          </label>
          {x.authorKey && (
            <label className="check">
              <input type="checkbox" name="clearPerson" />
              身份无法确认，不再计入人数
            </label>
          )}
          <Field label="判断依据 *" name="reason" value={x.reason} area required />
          {kind === "pain" && (
            <label className="check">
              <input type="checkbox" name="cost" defaultChecked={x.cost} />
              原文说明了具体时间或金钱损失
            </label>
          )}
          <label className="check">
            <input type="checkbox" name="resolved" defaultChecked={x.resolved} />
            问题已经解决，不再算作未满足需求
          </label>
          <label className="check confirm">
            <input type="checkbox" name="confirmed" defaultChecked={x.confirmed} />
            我核对过原文和归属，确认本次判断
          </label>
        </Submit>
      )}
    </Modal>
  );
}

const example = JSON.stringify(
  {
    items: [
      {
        platform: "web",
        type: "comment",
        externalId: "原生评论编号",
        threadId: "原帖编号",
        url: "https://example.org/discussion#comment-1",
        title: "反馈主题",
        text: "获准保留的简短转述",
        publishedAt: null,
      },
    ],
  },
  null,
  2,
);
export function EvidenceInput({ w, bulk, platform }: { w: Workspace; bulk: boolean; platform?: string }) {
  const [format, chooseFormat] = useState(platform ?? "web");
  const [sample, setSample] = useState<ReturnType<typeof parseImport>>();
  const [json, fill] = useState("");
  const [loadError, failed] = useState("");
  const [type, setType] = useState("post");
  return (
    <Modal title={bulk ? "批量导入记录" : "添加一条证据"} close={() => w.show(null)}>
      <p className="muted">只录入有权保存的公开资料或摘要。不填密钥、客户信息和付费内容。新增资料默认待复核。</p>
      {bulk ? (
        <Submit
          label={sample ? "确认导入 " + sample.items.length + " 条" : "检查并预览"}
          onSave={async () => {
            if (loadError) throw new Error(loadError);
            if (!sample) {
              const preview = parseImport(json, format);
              if (!preview.items.length) throw new Error("未识别到可以保存的获准记录");
              setSample(preview);
              return;
            }
            const result = await api<{ added: number; skipped: number }>("import", { items: sample.items });
            await w.done(`导入 ${result.added} 条，跳过 ${sample.skipped + result.skipped} 条（重复、撤回或未提供）`);
            w.go("pool");
          }}
        >
          <label>
            默认平台
            <select
              value={format}
              onChange={(e) => {
                chooseFormat(e.target.value);
                setSample(undefined);
              }}
            >
              {Object.entries(platforms).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <details>
            <summary>查看 CSV / JSON 格式与说明</summary>
            <p>
              支持标准 JSON、带表头 CSV、Reddit Listing、X 公开帖子片段和 YouTube
              commentThreads。不要导入完整账号归档。仅在本机解析，先预览后保存。
            </p>
            <pre>平台,类型,原生ID,原帖ID,标题,正文,链接,发布时间</pre>
            <pre>{example}</pre>
            <p>
              平台代码：
              {Object.entries(platforms)
                .map(([p, v]) => p + " (" + v + ")")
                .join("、")}
              。时间用带时区的 ISO 格式，未知填 null。每次最多 100 条、1 MB；按平台和原生 ID
              去重，整批作为历史样本，不抬高今日新增。
            </p>
          </details>
          <label>
            读取本机 JSON 或 CSV 文件
            <input
              type="file"
              accept="application/json,.json,.csv,text/csv"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                setSample(undefined);
                fill("");
                try {
                  if (file.size > 1048576) throw new Error("请拆分到每批 1 MB 以内");
                  fill(await file.text());
                  failed("");
                } catch (e) {
                  failed((e as Error).message);
                }
              }}
            />
          </label>
          {loadError && (
            <p className="error" role="alert">
              {loadError}
            </p>
          )}
          <label>
            或粘贴记录
            <textarea
              className="code"
              rows={7}
              required
              value={json}
              placeholder={example}
              onChange={(e) => {
                setSample(undefined);
                failed("");
                fill(e.target.value);
              }}
            />
          </label>
          {sample && (
            <section className="source-preview" aria-live="polite">
              <b>
                {sample.format} · {sample.items.length} 条待导入
              </b>
              {sample.items.slice(0, 3).map((row, i) => (
                <p key={i}>
                  {String(row.title)} · {String(row.platform)}
                </p>
              ))}
              <small>原文仍需人工复核。跳过或缺失 {sample.skipped} 条。</small>
            </section>
          )}
        </Submit>
      ) : (
        <Submit
          label="保存证据"
          onSave={async (fd) => {
            const url = text(fd, "url"),
              native = text(fd, "externalId") || url;
            const at = text(fd, "date");
            await api("evidence", {
              url,
              title: text(fd, "title"),
              type,
              platform: fd.get("platform"),
              text: text(fd, "text"),
              externalId: native,
              threadId: text(fd, "threadId") || native,
              publishedAt: at ? new Date(at).toISOString() : null,
              authorKey: text(fd, "alias") || null,
              group: text(fd, "group") || null,
            });
            await w.done("已加入证据池，待复核");
            w.go("pool");
          }}
        >
          <div className="form-pair">
            <label>
              平台
              <select name="platform" defaultValue={platform ?? "web"}>
                {Object.entries(platforms).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label>
              材料类型
              <select value={type} onChange={(e) => setType(e.target.value)}>
                <option value="post">主帖或网页</option>
                <option value="comment">评论或回复</option>
              </select>
            </label>
          </div>
          <Field name="title" label="标题 *" max={220} required hint="遇到了什么具体问题？" />
          <label>
            原文链接 *<input type="url" name="url" required maxLength={2000} placeholder="https://…" />
          </label>
          <Field name="text" label="原话短摘或手工观察 *" area max={2400} required />
          <div className="form-pair">
            <Field name="externalId" label="平台原生 ID" max={320} hint="留空使用链接" />
            <Field
              name="threadId"
              label={type === "comment" ? "原帖编号 *" : "讨论编号"}
              max={320}
              required={type === "comment"}
              hint="同一讨论共用"
            />
          </div>
          <label>
            原文发布时间（本机时间）
            <input type="datetime-local" name="date" />
            <small>不确定请留空，不把旧资料计为新趋势。</small>
          </label>
          <div className="form-pair">
            <Field name="alias" label="非实名代号" max={100} hint="身份未知请留空" />
            <Field name="group" label="任务分组" max={80} hint="可选" />
          </div>
        </Submit>
      )}
    </Modal>
  );
}

export function TaskReview({ w, task }: { w: Workspace; task: Topic }) {
  const rows = w.d.evidence.filter((e) => task.ids.includes(e.id));
  const against = w.d.evidence.filter((e) => task.counterIds.includes(e.id));
  const link = topicCard(w.d.cards, task);
  return (
    <section className="panel comparison">
      <div className="compare-prompt">
        {link && <p>已在机会库：{link.card.title}</p>}
        <strong>核对时看什么</strong>
        {task.draft.nextStep}
      </div>
      {rows.map((e, i) => (
        <article key={e.id}>
          <div className="line">
            <span className="row-number">{i + 1}</span>
            <small className="grow">
              {e.sourceName} ·{" "}
              {e.publishedAt ? prettyDate(e.publishedAt) : e.updatedAt ? "更新 " + prettyDate(e.updatedAt) : "日期待核"}
            </small>
            <a href={e.url} target="_blank" rel="noreferrer">
              {e.platform === "appstore" ? "评价区" : "原文"} <Icon name="link" size={14} />
            </a>
          </div>
          <h2>{e.title}</h2>
          <p dir="auto">{e.text}</p>
          <button className="text" onClick={() => w.show({ type: "review", id: e.id })}>
            {e.confirmed ? "查看核对记录" : "核对这条反馈"} <Icon name="right" size={15} />
          </button>
        </article>
      ))}
      {against.length > 0 && (
        <details>
          <summary>对照现有方案与反证 · {against.length}</summary>
          {against.map((e) => (
            <EvidenceRow key={e.id} item={e} show={w.show} />
          ))}
        </details>
      )}
    </section>
  );
}

export function Pool({ w, initial = "", onDirection }: { w: Workspace; initial?: string; onDirection?:(e:Evidence)=>void }) {
  const [period, setPeriod] = useState(0);
  const [topic, choose] = useState(initial.startsWith("topic:") ? initial.slice(6) : "");
  const match = w.d.topics?.find((t) => t.title === topic);
  const [query, setQuery] = useState(initial.startsWith("search:")?initial.slice(7):""),
    [kind, setKind] = useState(initial.startsWith("kind:") ? initial.slice(5) : ""),
    [source, setSource] = useState(initial.startsWith("source:") ? initial.slice(7) : ""),
    [state, setState] = useState(
      ["pending", "fresh", "recall", "paid", "changed", "trial", "explore", "intake", "demand"].includes(initial) ? initial : "",
    ),
    [group, setGroup] = useState(initial.startsWith("group:") ? initial.slice(6) : "");
  const [filters, toggleFilters] = useState(false);
  const trial = trialStats(w.d);
  const count = [state, source, kind, group, period].filter(Boolean).length;
  const groups=new Map<string,number>(w.d.poolGroups?.map(g=>[g.label,g.count])??[]);
  if(!w.d.poolGroups)w.d.evidence.forEach(e=>{if(e.group)groups.set(e.group,(groups.get(e.group)??0)+1);});
  const params=new URLSearchParams({q:query,kind,state,source:source||"0",group,period:String(period),limit:"30"});
  if(match)params.set("ids",match.ids.join(","));
  const key=params.toString()+":"+(w.d.evidenceVersion??w.d.workspaceVersion);
  const [nav,setNav]=useState<{key:string;trail:(string|null)[]}>({key:"",trail:[null]});
  const trail=nav.key===key?nav.trail:[null];
  const cursor=trail.at(-1)??null;
  const [loaded,setLoaded]=useState<{key:string;cursor:string|null;items:Evidence[];nextCursor:string|null;scanned:number}|null>(null);
  const [failure,setFailure]=useState("");
  const [retry,setRetry]=useState(0);
  const ready=loaded?.key===key&&loaded.cursor===cursor;
  const result=ready?loaded.items:[];
  const next=ready?loaded.nextCursor:null;
  useEffect(()=>{
    const controller=new AbortController();
    setFailure("");
    const timer=setTimeout(()=>{
      // Use actual stable filter string; the version only invalidates cached pages.
      const request=new URLSearchParams(params.toString());
      if(cursor)request.set("cursor",cursor);
      void api<{items:Evidence[];nextCursor:string|null;scanned:number}>("evidence/page?"+request,undefined,controller.signal)
        .then(value=>{if(!controller.signal.aborted)setLoaded({key,cursor,...value});})
        .catch(e=>{if(!controller.signal.aborted)setFailure((e as Error).message);});
    },query?180:0);
    return()=>{clearTimeout(timer);controller.abort();};
  },[key,cursor,retry,w.pageRefresh]);
  return (
    <>
      {w.d.poolOnly&&!onDirection&&<div className="line callout"><span className="grow">此页只按需读取原文。重复问题分组及综合机会推导需要完整分析。</span><button className="btn" onClick={()=>void w.refreshFull?.()}>载入重复问题</button></div>}
      <div className="line"><button className={"btn "+(state==="intake"?"primary":"")} onClick={()=>setState(state==="intake"?"":"intake")}>整流发现 · 不限关键词</button><button className={"btn "+(state==="explore"?"primary":"")} onClick={()=>setState(state==="explore"?"":"explore")}>全部广域线索</button><small>原文/候选，不是已核市场需求</small></div>
      {onDirection&&<p className="callout">默认展示广域原始线索，不要求属于既有行业或出现第二例，包含待核、噪声和未分组。取消广域筛选可本地查询其他已获准的证据和反例，再明确关联待验证方向。</p>}
      {!onDirection&&!!w.d.topics?.length && (
        <details className="suggestions" open={initial === "topics" || undefined}>
          <summary>
            {match ? "切换问题" : "重复出现的问题"} · {w.d.topics.length} 组
          </summary>
          <div className="line">
            {w.d.topics.map((t) => (
              <button
                type="button"
                className={"btn " + (t.title === topic ? "primary" : "")}
                key={t.title}
                onClick={() => {
                  choose(t.title === topic ? "" : t.title);
                  setKind("");
                  setSource("");
                  setState("");
                  setQuery("");
                  setGroup("");
                  setPeriod(0);
                }}
              >
                {t.title} · {t.threads} 个讨论
              </button>
            ))}
          </div>
          <p className="muted">
            {match?.why ?? "同一任务在不同讨论中反复出现。选择一组核对原文，再决定是否建卡。"}
            {match && match.counterIds.length > 0 && " 另找到 " + match.counterIds.length + " 条可能的反证或竞品。 "}
          </p>
        </details>
      )}
      <div className="toolbar">
        <label className="input-icon">
          <Icon name="search" />
          <input
            type="search"
            aria-label="搜索证据"
            placeholder="搜索原文、关键词、工单号"
            value={query}
            maxLength={300}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <button
          className={"btn " + (count ? "filter-count" : "")}
          aria-expanded={filters}
          onClick={() => toggleFilters(!filters)}
        >
          {filters ? "收起筛选" : "筛选"} {count || ""}
        </button>
        {filters && (
          <div className="filter-actions">
            <select aria-label="按原文日期筛选" value={period} onChange={(ev) => setPeriod(Number(ev.target.value))}>
              <option value={0}>全部日期</option>
              {[7, 30, 90].map((p) => (
                <option value={p} key={p}>
                  近 {p} 天
                </option>
              ))}
            </select>
            <select aria-label="筛选性质" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">全部性质</option>
              {Object.entries(kinds).map(([k, v]) => (
                <option value={k} key={k}>
                  {v}
                </option>
              ))}
            </select>
            <select aria-label="筛选进度" value={state} onChange={(e) => setState(e.target.value)}>
              <option value="">全部进度</option>
              <option value="demand">AI · 疑似痛点</option>
              <option value="explore">广域探索原文</option>
              <option value="intake">整流发现原文</option>
              <option value="pending">待复核</option>
              <option value="verified">已确认</option>
              <option value="recall">可能漏掉</option>
              <option value="paid">付费信号 · E2+</option>
              <option value="changed">供给变动</option>
              <option value="history">历史样本</option>
              <option value="fresh">今日新增</option>
              {trial && <option value="trial">试跑复采新增</option>}
            </select>
            <select aria-label="筛选来源" value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="">全部来源</option>
              {w.d.sources.filter(s=>!s.marketContext).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <select aria-label="筛选分组" value={group} onChange={(e) => setGroup(e.target.value)}>
              <option value="">全部分组</option>
              {[...groups].map(([k, n]) => (
                <option key={k} value={k}>
                  {k} ({n})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      <section className="panel list-panel">
        <div className="line">
          <h2>
            {match?.title ||
              group ||
              w.d.sources.find((s) => String(s.id) === source)?.name ||
              (
                {
                  paid: "付费线索",
                  fresh: "今日新增",
                  recall: "可能遗漏",
                  verified: "已确认",
                  pending: "待复核",
                  history: "历史样本",
                  changed: "供给变动",
                  trial: "试跑复采新增",
                  demand: "AI · 疑似痛点",
                  explore: "广域探索原文",
                  intake: "整流发现原文",
                } as Record<string, string>
              )[state] ||
              "原始反馈"}
          </h2>
          <small>{ready?`第 ${trail.length} 页 · ${result.length} 条`:"读取中"}</small>
          <span className="spacer" />
          {(kind || source || query || state || group || topic || period > 0) && (
            <button
              className="text"
              onClick={() => {
                setKind("");
                setSource("");
                setState("");
                setQuery("");
                setGroup("");
                setPeriod(0);
                choose("");
              }}
            >
              清空筛选
            </button>
          )}
          {!onDirection&&(match && ready && !next && trail.length===1 && match.ids.length === result.length ? (
            <TopicAction w={w} task={match} />
          ) : (
            (group || match || query || source) &&
            result.length > 0 &&
            result.length <= 500 && (
              <button
                className="btn"
                onClick={() =>
                  w.show({
                    type: "edit",
                    group: group || match?.title || query,
                    ids: result.map((e) => e.id),
                  })
                }
              >
                用本页 {result.length} 条反馈建机会
              </button>
            )
          ))}
        </div>
        {match && (
          <p className="callout">
            <b>核对时看什么　</b>
            {match.draft.nextStep}
          </p>
        )}
        {match && match.counterIds.length > 0 && (
          <details className="against">
            <summary>对照现有方案与反证 · {match.counterIds.length}</summary>
            {w.d.evidence
              .filter((item) => match.counterIds.includes(item.id))
              .map((item) => (
                <EvidenceRow key={item.id} item={item} show={w.show} />
              ))}
          </details>
        )}
        <p className="muted">
          {state === "trial"
            ? "只列各订阅首轮结束后首次收录的资料。可能包含旧帖和日期不明的评价，不代表新增买家。"
            : state === "recall"
              ? "关键词命中，但尚无足够证据判作需求。请查看原文，不自动升级等级。"
              : "全库先筛选再分页，按发现时间排序。本页不是全库命中总数；待核标签不计入已确认买家或付款。"}
        </p>
        {state==="intake"&&<p className="callout">这是用户明确选择的整站 RSS 当前窗口，未按行业、产品或行为词筛除线索。发布、热点和待核原文仍需独立确认。</p>}
        {failure?<p role="alert" className="error">{failure} <button className="btn" onClick={()=>setRetry(n=>n+1)}>重试</button> {cursor&&<button className="btn" onClick={()=>setNav({key,trail:[null]})}>重新从第一页读取</button>}</p>:!ready?<p role="status">正在读取匹配的原文…</p>:null}
        {result.map(x=>onDirection?<div className="discover-raw-row" key={x.id}>
          <EvidenceRow item={x} show={w.show}/>
          <button className="btn" onClick={()=>onDirection(x)}>加入待验证方向</button>
          <small>{x.historical?"历史回灌 / ":""}{x.publishedAt?prettyDate(x.publishedAt):"发布时间未知"} · 收录 {local(x.discoveredAt)} · {x.group||"未分组领域"}</small>
        </div>:<EvidenceRow key={x.id} item={x} show={w.show}/>)}
        <div className="line">
          {trail.length>1&&<button className="btn" disabled={!ready&&!failure} onClick={()=>setNav({key,trail:trail.slice(0,-1)})}>上一页</button>}
          {next&&<button className="btn" onClick={()=>setNav({key,trail:[...trail,next]})}>继续查找 / 下一页</button>}
        </div>
        {ready&&!result.length&&next&&<p className="muted">本段无符合复核条件的原文，仍有后续候选可继续查找。</p>}
        {ready&&!result.length&&!next&&!failure&&
          (state === "trial" && !w.d.poolOnly && !query && !source && !kind && !group && !period && !topic && !trial?.followups.size ? (
            <Empty title={trial?.repeated ? "后续采集暂时没有新记录" : "尚未完成第二轮采集"}>
              首轮内容仍可在全部反馈里查看。
            </Empty>
          ) : (
            <Empty title="没有匹配的反馈">尝试更换关键词，或添加新的证据。</Empty>
          ))}
      </section>
    </>
  );
}
