import { OpportunityNotices } from "./followup.tsx";
import { useEffect, useId, useState } from "react";
import { beijingDate } from "@aihot/contracts/time";
import type { EvidenceKind } from "../types.ts";
import { ProductBoard } from "./products.tsx";
import { isScheduled } from "../schedule.ts";
import { trialStats } from "../trial.ts";
import { checkAgain } from "../signals.ts";
import {
  api,
  Empty,
  EvidenceRow,
  Icon,
  kinds,
  local,
  Segment,
  stateLabel,
  Modal,
  Submit,
  type Workspace,
} from "./shared.tsx";

const colors = { pain: "#0071e3", counter: "#ec8738", supply: "#009b87", related: "#8064db", noise: "#a2a7b3" };

export function Lens() {
  const key = useId().replaceAll(":", "");
  const paint = (name: string) => "url(#" + key + name + ")";
  return (
    <svg className="lens" viewBox="0 0 510 395" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={key + "rim"} x1="0" y1="0" x2=".86" y2="1">
          <stop stopColor="#fff" />
          <stop offset=".22" stopColor="#60b4ff" />
          <stop offset=".35" stopColor="#144cc6" />
          <stop offset=".51" stopColor="#a9e5ff" />
          <stop offset=".7" stopColor="#e6eaff" />
          <stop offset=".94" stopColor="#3574df" />
          <stop offset="1" stopColor="#cedeff" />
        </linearGradient>
        <radialGradient id={key + "surface"} cx=".45" cy=".4" r=".64">
          <stop stopColor="#fafcff" />
          <stop offset=".45" stopColor="#dbeeff" />
          <stop offset=".77" stopColor="#b5d6ff" />
          <stop offset=".9" stopColor="#83baff" />
          <stop offset=".98" stopColor="#dceaff" />
          <stop offset="1" stopColor="#4087f7" />
        </radialGradient>
        <linearGradient id={key + "sweep"} x1="0" y1="0" x2="1" y2=".35">
          <stop stopColor="#fff" stopOpacity="0" />
          <stop offset=".52" stopColor="#45bbff" stopOpacity=".38" />
          <stop offset=".97" stopColor="#005bfa" stopOpacity=".88" />
        </linearGradient>
        <radialGradient id={key + "gem"} cx=".32" cy=".17" r=".9">
          <stop stopColor="white" />
          <stop offset=".17" stopColor="#9bebff" />
          <stop offset=".54" stopColor="#1686fc" />
          <stop offset=".84" stopColor="#0245b9" />
          <stop offset="1" stopColor="#539efa" />
        </radialGradient>
        <linearGradient id={key + "edge"} x1=".04" x2="1" y1=".55" y2=".7">
          <stop stopColor="#aedbff" />
          <stop offset=".22" stopColor="#5593ef" />
          <stop offset=".44" stopColor="#174ec8" />
          <stop offset=".7" stopColor="#749dfb" />
          <stop offset=".87" stopColor="#bbcaff" />
          <stop offset="1" stopColor="#8369f4" />
        </linearGradient>
        <filter id={key + "blur"} x="-70%" y="-140%" width="240%" height="400%">
          <feGaussianBlur stdDeviation="14" />
        </filter>
      </defs>
      <g transform="translate(253 197) rotate(-21)">
        <ellipse cy="84" rx="181" ry="97" fill="#3165e0" opacity=".2" filter={paint("blur")} />
        {[55, 28, 0].map((y, i) => (
          <g key={y} transform={`translate(0 ${y})`} opacity={[0.57, 0.82, 1][i]}>
            <ellipse cy={8} rx="189" ry="124" fill={paint("edge")} />
            <ellipse cy={5} rx="189" ry="124" stroke="white" strokeOpacity=".8" strokeWidth=".8" />
            <ellipse rx="189" ry="124" fill={paint("surface")} stroke={paint("rim")} strokeWidth="5" />
            <ellipse rx="187.4" ry="122.4" stroke="#fff" strokeWidth="2" opacity=".94" />
          </g>
        ))}
        <g transform="scale(1 .658)">
          <circle r="178" fill="none" stroke="#4e8ee8" strokeWidth="1" />
          {Array.from({ length: 96 }, (_, i) => (
            <path
              key={i}
              transform={`rotate(${i * 3.75})`}
              d={i % 4 ? "M0 -177v5" : "M0 -177v12"}
              stroke="#1f60c7"
              opacity={i % 4 ? 0.38 : 0.65}
              strokeWidth="1.3"
            />
          ))}
          {[39, 80, 121, 159].map((r) => (
            <g key={r}>
              <circle r={r} stroke="#4480d5" strokeWidth="1.2" opacity=".52" />
              <circle r={r - 1.7} stroke="white" strokeWidth="2" opacity=".95" />
            </g>
          ))}
          <path d="M-159 0H159M0-159V159M-112-112 112 112M-112 112 112-112" stroke="white" strokeWidth="1.2" />
          <path d="M0 0 -19-158A159 159 0 0 1 156-30Z" fill={paint("sweep")} />
          <path d="M0 0 157-30" stroke="#0071e3" strokeWidth="4" />
          <path d="M0 -1 157-32" stroke="white" strokeWidth="2" />
        </g>
        {[
          [0, 0, 15],
          [-107, -32, 10],
          [98, 45, 8],
          [112, -24, 13],
          [15, -60, 8],
          [-58, 57, 7],
        ].map(([x, y, r]) => (
          <g key={x} transform={`translate(${x} ${y})`}>
            <ellipse rx={r * 1.35} ry={r * 0.8} fill="white" opacity=".85" stroke="#76affd" strokeWidth="1.3" />
            <ellipse rx={r * 0.87} ry={r * 0.55} fill="#184fa0" opacity=".3" />
            <circle cy={-r * 0.95} r={r} fill={paint("gem")} stroke="#fff" strokeOpacity=".52" strokeWidth="1.2" />
          </g>
        ))}
      </g>
    </svg>
  );
}

export function Today({ w, view }: { w: Workspace; view: string }) {
  const { d, go, show } = w;
  const today = beijingDate(d.generatedAt);
  const fresh = d.evidence.filter((e) => !e.historical && beijingDate(e.discoveredAt) === today);
  const trial = trialStats(d);
  const scheduled = d.sources.filter(isScheduled);
  const next = scheduled.flatMap((s) => (s.nextAt ? [s.nextAt] : [])).sort()[0];
  const due = d.cards.filter((c) => !["paused", "dropped"].includes(c.decision) && c.reviewOn && c.reviewOn <= today);
  const feeds = d.sources.filter((s) => s.kind !== "manual" && !s.archived && !s.marketContext);
  const ok = feeds.filter(
    (s) =>
      s.enabled &&
      s.state === "ok" &&
      !s.checkpoint &&
      !s.quarantined &&
      s.lastSuccess &&
      beijingDate(s.lastSuccess) === today,
  );
  const pending = d.evidence.filter((e) => !e.confirmed).length;
  const payment = d.evidence.filter((e) => e.kind === "pain" && e.level >= 2 && !e.resolved);
  const stats = [
    ["今日新增", fresh.length, "pool", "fresh"],
    ["待核证据", pending, "pool", "pending"],
    ["付费线索", payment.length, "pool", "paid"],
    ["到期复查", due.length, "cards", "due"],
  ] as const;
  const [tab, change] = useState("pain");
  const signals =
    tab === "payment"
      ? payment.slice().sort((a, b) => b.level - a.level)
      : tab === "all"
        ? d.evidence
        : d.evidence.filter((e) => e.kind === tab);
  const [page, expand] = useState(5);
  const recall = d.evidence.filter(checkAgain);
  return (
    <>
      <section className="panel line"><div className="grow"><b>发现中心</b><small>先浏览真实原文和市场背景，再选方向验证。</small></div><button className="btn" onClick={()=>go("discovery")}>查看今日发现 <Icon name="right" size={15}/></button></section>
      <OpportunityNotices w={w} />
      {d.business ? (
        <ProductBoard w={w} view={view} figure={<Lens />} />
      ) : (
        <Empty title="产品分析暂时不可用">请检查私有服务版本或刷新工作台。</Empty>
      )}
      {scheduled.length ? (
        <div className="healthline">
          <span className={d.workerOk === false ? "live muted-dot" : "live"} />
          {d.workerOk === false ? "采集器离线" : scheduled.length + " 个信源定期采集"}
          {d.workerOk !== false &&
            (scheduled.some((s) => s.state === "running" || s.state === "queued")
              ? " · 采集中"
              : next
                ? " · 下次 " + local(next)
                : "")}
          <button className="text" onClick={() => go("sources")}>
            管理信源 <Icon name="right" size={14} />
          </button>
        </div>
      ) : trial ? (
        <button className="trial-summary" onClick={() => go("sources")}>
          <span className={trial.ended || d.workerOk === false ? "trial-time stopped" : "trial-time"}>
            <span className="live" />
            {d.workerOk === false ? "采集器离线" : trial.ended ? "48 小时试跑已结束" : "48 小时试跑中"}
          </span>
          <span>
            {trial.completed}/{trial.count} 个订阅已完成首轮
          </span>
          <span>
            收录 {trial.seen} 条 · 复采新增 {trial.followups.size} 条
          </span>
          <span className="progress-link">
            {trial.issues ? trial.issues + " 个来源需留意" : "查看进度"} <Icon name="right" size={15} />
          </span>
        </button>
      ) : (
        <div className="healthline">
          <span className={feeds.length && ok.length === feeds.length ? "live" : "live muted-dot"} />
          {feeds.length ? "今天已同步 " + ok.length + " / " + feeds.length + " 个订阅" : "尚未添加信源"}
          <button className="text" onClick={() => go("sources")}>
            管理信源 <Icon name="right" size={14} />
          </button>
        </div>
      )}
      <details className="deeper">
        <summary>更多数据与工具</summary>
        <div className="metrics">
          {stats.map(([label, n, route, v]) => (
            <button key={v} onClick={() => go(route, v)}>
              <strong>{n}</strong>
              <span>
                {label} <Icon name="right" size={13} />
              </span>
            </button>
          ))}
        </div>
        <div className="home-grid">
          <section className="panel leads list-panel">
            <div className="line">
              <h2>最近线索</h2>
              <span className="spacer" />
              <button className="text" onClick={() => go("pool")}>
                证据池
                <Icon name="right" size={15} />
              </button>
            </div>
            <Segment
              items={{ pain: "需求", payment: "付费信号", counter: "反证", supply: "供给", all: "全部" }}
              active={tab}
              onChange={(t) => {
                change(t);
                expand(5);
              }}
            />
            {signals.slice(0, page).map((e) => (
              <EvidenceRow key={e.id} item={e} show={show} />
            ))}
            {!signals.length && (
              <Empty title={tab === "payment" ? "暂时没有明确的付费信号" : "尚无匹配记录"}>
                没有原文依据时不做推荐。
              </Empty>
            )}
            {signals.length > page && (
              <button className="btn more" onClick={() => expand(page + 5)}>
                再看 5 条
              </button>
            )}
          </section>
          <aside className="rail">
            <section className="panel themes">
              <div className="line">
                <h2>重复出现的问题</h2>
                <span className="spacer" />
                <button className="text" onClick={() => go("pool", "topics")}>
                  查看全部
                </button>
              </div>
              {d.topics?.length ? (
                d.topics.slice(0, 4).map((t) => (
                  <button className="source-short" key={t.title} onClick={() => go("pool", "topic:" + t.title)}>
                    <div>
                      <b>{t.title}</b>
                      <small>
                        {t.threads} 个讨论 · {t.ids.length} 条线索
                        {t.counterIds.length ? " · " + t.counterIds.length + " 条对照" : ""}
                      </small>
                    </div>
                    <Icon name="right" size={16} />
                  </button>
                ))
              ) : (
                <p className="muted">暂时没有跨讨论的共同诉求。请复核不同来源的具体问题。</p>
              )}
            </section>
            <section className="panel">
              <div className="line">
                <h2>证据分布</h2>
                <span className="spacer" />
                <small>{d.evidence.length} 条</small>
              </div>
              <div className="spectrum">
                {(Object.keys(kinds) as EvidenceKind[]).map((k) => {
                  const n = d.evidence.filter((e) => e.kind === k).length;
                  return n ? <i key={k} style={{ background: colors[k], flex: n }} /> : null;
                })}
              </div>
              <div className="legend">
                {(Object.keys(kinds) as EvidenceKind[]).map((k) => (
                  <button key={k} onClick={() => go("pool", "kind:" + k)}>
                    <i style={{ background: colors[k] }} />
                    {kinds[k]} <b>{d.evidence.filter((e) => e.kind === k).length}</b>
                  </button>
                ))}
              </div>
              <button className="source-short" onClick={() => go("pool", "recall")}>
                <b>可能漏掉的反馈 · {recall.length}</b>
                <Icon name="right" size={15} />
              </button>
            </section>
          </aside>
        </div>
        <div className="home-grid lower">
          <section className="panel">
            <div className="line">
              <h2>竞品变化</h2>
              <span className="spacer" />
              <button className="text" onClick={() => go("pool", "kind:supply")}>
                查看供给
                <Icon name="right" size={15} />
              </button>
            </div>
            <p className="muted">同一产品的价格或文案发生变化时，在这里对照前后记录。</p>
            {d.changes?.length ? (
              d.changes.slice(0, 5).map((x) => (
                <button className="source-short" key={x.id} onClick={() => show({ type: "review", id: x.evidenceId })}>
                  <div>
                    <b>{x.current}</b>
                    <small>之前：{x.previous}</small>
                  </div>
                  <small>{local(x.changedAt)}</small>
                </button>
              ))
            ) : (
              <button className="text" onClick={() => show({ type: "source", platform: "html" })}>
                跟踪已获准的定价页 <Icon name="right" size={15} />
              </button>
            )}
          </section>
          <section className="panel">
            <div className="line">
              <h2>采集状态</h2>
              <span className="spacer" />
              <button className="text" onClick={() => go("sources")}>
                管理
              </button>
            </div>
            {feeds.length ? (
              feeds.slice(0, 5).map((s) => (
                <button key={s.id} className="source-short" onClick={() => go("sources")}>
                  <div>
                    <b>{s.name}</b>
                    <small>{s.lastSuccess ? local(s.lastSuccess) : "尚未成功"}</small>
                  </div>
                  <span className={"chip " + s.state}>{stateLabel(s)}</span>
                </button>
              ))
            ) : (
              <button className="text" onClick={() => show({ type: "source" })}>
                添加第一个信源
              </button>
            )}
          </section>
        </div>
      </details>
    </>
  );
}

function Timeline({ w }: { w: Workspace }) {
  const rows = w.d.coverage ?? [];
  const [pick, set] = useState<string>("");
  const current = rows.find((r) => r.date === pick) ?? rows.at(-1);
  const [metric, choose] = useState<"arrived" | "verified" | "actions" | "sources">(() =>
    rows.some((r) => r.arrived) ? "arrived" : "sources",
  );
  const max = Math.max(1, ...rows.map((r) => r[metric]));
  const labels = { arrived: "新发现", verified: "已核实", actions: "决策", sources: "采集覆盖" };
  if (!current) return null;
  return (
    <section className="panel timeline">
      <div className="line">
        <h2>近 14 天</h2>
        <span className="spacer" />
        <Segment items={labels} active={metric} onChange={choose} />
      </div>
      <p className="muted">
        {current.date} · {current.sources} 个来源完成 · {current.arrived} 条净新增 · {current.revised} 条修订 ·{" "}
        {current.verified} 条经复核 · {current.actions} 次决策
      </p>
      <div className="bars">
        {rows.map((r) => (
          <button
            key={r.date}
            aria-label={r.date + " " + labels[metric] + " " + r[metric]}
            title={r.date + " · " + r[metric]}
            aria-pressed={current.date === r.date}
            onClick={() => set(r.date)}
          >
            <span>
              <i style={{ height: r[metric] ? Math.max(7, (r[metric] / max) * 96) + "%" : "3px" }} />
              <b>{r[metric] || ""}</b>
            </span>
            <small>{r.date.slice(5).replace("-", "/")}</small>
          </button>
        ))}
      </div>
      <small>按北京时间自然日统计；没有覆盖的日子不代表没有需求。历史样本不会被算作新增。</small>
    </section>
  );
}

const outcomes = { verify: "继续验证", observe: "继续观察", pause: "暂停投入" };
function ReviewDays({ w }: { w: Workspace }) {
  const [open, set] = useState(false);
  const days = w.d.reviews ?? [],
    date = beijingDate(w.d.generatedAt);
  const [record, start] = useState<(typeof days)[number]>();
  const [sessionDay, forDay] = useState(date);
  const entries = days.filter((d) => (w.d.coverage ?? []).slice(-7).some((t) => t.date === d.day));
  const times = entries.map((d) => d.minutes).sort((a, b) => a - b);
  const minutes = times.length === 7 ? times[3] : null;
  return (
    <section className="panel print-panel reviews">
      <div className="line">
        <h2>我的复盘</h2>
        <span className="spacer" />
        <button
          className="btn"
          onClick={() => {
            start(days.find((d) => d.day === date));
            forDay(date);
            set(true);
          }}
        >
          <Icon name="edit" size={15} />
          {days.some((d) => d.day === date) ? "修改今日复盘" : "记录今日复盘"}
        </button>
      </div>
      <p className="muted">
        {minutes === null
          ? `最近 7 天已记录 ${entries.length} 天。记录满 7 天后，才判断每天是否能在 10 分钟内完成。`
          : `近 7 天实际阅读时间中位数 ${minutes} 分钟，${minutes <= 10 ? "符合 10 分钟目标。" : "建议减少低价值信源。"}`}
      </p>
      {days.map((d) => (
        <div className="log" key={d.day}>
          <small>
            {d.day} · {d.minutes} 分钟 · {outcomes[d.action]}
          </small>
          <p>{d.finding}</p>
        </div>
      ))}
      {open && (
        <Modal title="今日复盘" close={() => set(false)}>
          <Submit
            label="保存复盘"
            onSave={async (fd) => {
              await api("day", {
                day: sessionDay,
                version: record?.version ?? 0,
                minutes: Number(fd.get("minutes")),
                finding: fd.get("finding"),
                action: fd.get("action"),
              });
              set(false);
              await w.done("复盘已保存");
            }}
          >
            <p className="muted">{sessionDay} 北京时间 · 只记录实际查看和核对的时间，不包含后台等待。</p>
            <label>
              实际花费（分钟）
              <input name="minutes" type="number" required min={1} max={1440} defaultValue={record?.minutes} />
            </label>
            <label>
              本日决定
              <select name="action" defaultValue={record?.action ?? "observe"}>
                {Object.entries(outcomes).map(([key, label]) => (
                  <option value={key} key={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              哪条证据改变了你的判断？
              <textarea
                required
                rows={4}
                maxLength={500}
                name="finding"
                placeholder="没有变化也可以写下还缺什么证据。"
                defaultValue={record?.finding}
              />
            </label>
          </Submit>
        </Modal>
      )}
    </section>
  );
}
export function Reports({ w }: { w: Workspace }) {
  const [period, choose] = useState("day"),
    [weekly, load] = useState(""),
    [dailyBrief,setDailyBrief]=useState(""),
    [error, fail] = useState("");
  useEffect(()=>{
    if(period!=="day")return;
    const controller=new AbortController();
    setDailyBrief("");
    void api<string>("discovery/brief",undefined,controller.signal).then(brief=>{if(!controller.signal.aborted)setDailyBrief(brief);})
      .catch(()=>{if(!controller.signal.aborted)setDailyBrief("\n## 发现中心今日简报\n暂未读取成功，不代表没有待核方向。\n");});
    return()=>controller.abort();
  },[period,w.d.workspaceVersion,w.pageRefresh]);
  useEffect(() => {
    if (period === "day") return;
    let disposed = false;
    load("");
    fail("");
    api<string>("report?days=7")
      .then((r) => {
        if (!disposed) load(r);
      })
      .catch((e) => {
        if (!disposed) fail(e.message);
      });
    return () => {
      disposed = true;
    };
  }, [period, w.d.generatedAt]);
  const report = period === "day" ? w.d.report+(dailyBrief||"\n## 发现中心今日简报\n正在读取…\n") : weekly;
  const download = () => {
    const url = URL.createObjectURL(new Blob([report], { type: "text/markdown;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "机会雷达-" + (period === "day" ? "日报" : "周报") + "-" + beijingDate(w.d.generatedAt) + ".md";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };
  return (
    <>
      <Timeline w={w} />
      <ReviewDays w={w} />
      <section className="panel print-panel">
        <div className="line">
          <button className="text" onClick={()=>w.go("discovery")}>发现中心今日简报 <Icon name="right" size={14}/></button>
          <Segment items={{ day: "今日日报", week: "近七天" }} active={period} onChange={choose} />
          <span className="spacer" />
          <button className="btn" disabled={!report||(period==="day"&&!dailyBrief)} onClick={download}>
            <Icon name="download" />
            导出 Markdown
          </button>
        </div>
        {period !== "day" && error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : (
          <article className="prose">
            {report.split("\n").map((s, i) => {
              if (s.startsWith("# "))
                return (
                  <h2 key={i} className="large">
                    {s.slice(2)}
                  </h2>
                );
              if (s.startsWith("## ")) return <h3 key={i}>{s.slice(3)}</h3>;
              if (s.startsWith("### ")) return <h4 key={i}>{s.slice(4)}</h4>;
              if (!s) return null;
              const parts = s.replace(/^- /, "").split(/(\[[^\]]+\]\(https:\/\/[^)]+\))/g);
              return (
                <p key={i}>
                  {parts.map((p, j) => {
                    const link = /^\[([^\]]+)\]\((https:\/\/[^)]+)\)$/.exec(p);
                    return link ? (
                      <a key={j} target="_blank" rel="noreferrer" href={link[2].replaceAll("&amp;", "&")}>
                        {link[1]}
                      </a>
                    ) : (
                      p
                    );
                  })}
                </p>
              );
            })}
          </article>
        )}
      </section>
    </>
  );
}
