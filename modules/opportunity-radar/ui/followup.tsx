import { useState } from "react";
import { beijingDate } from "@aihot/contracts/time";
import type { Card, DecisionLog, DemandWindow, OpportunityEvent, OpportunityEventKind } from "../types.ts";
import { api, decisions, Icon, local, type Workspace } from "./shared.tsx";

const labels: Record<OpportunityEventKind, string> = {
  demand: "新增已核的可区分需求方",
  intent: "已核 E2：愿付/询价（未成交）",
  spend: "已核 E3：同任务已有支出（自述）",
  pilot: "已核 E4：本方案试点付款",
  counter: "已核反证或替代线索（仍待评估）",
  due: "到期复查",
};
const when = (event: OpportunityEvent) => event.recordedAt ? local(event.recordedAt) : "计划日期 " + event.dueOn;
export function OpportunityNotices({ w }: { w: Workspace }) {
  const [showAll, expand] = useState(false);
  const [working, busy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const notices = w.d.cards.flatMap((card) => (card.progress?.events ?? []).filter((e) => e.pending).map((event) => ({ card, event })))
    .sort((a,b) => (b.event.recordedAt ?? b.event.dueOn ?? "").localeCompare(a.event.recordedAt ?? a.event.dueOn ?? ""));
  if (!notices.length && !error) return null;
  async function acknowledge(card: Card, event: OpportunityEvent) {
    if (working) return;
    busy(event.key);
    setError("");
    try {
      await api("cards/" + card.id + "/acknowledge", { key: event.key });
      await w.refresh();
      w.toast("提醒已确认");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      busy(null);
    }
  }
  return (
    <section className="panel opportunity-notices" aria-label="重要机会变化">
      <div className="line"><h2>重要变化 · {notices.length}</h2><span className="spacer" />
        {notices.length > 5 && <button className="text" onClick={() => expand(!showAll)}>{showAll ? "收起" : "查看全部"}</button>}
      </div>
      <p className="muted">仅显示已保存机会的新核实/关联、指定本卡的证据升级、反证或到期复查。不会自动采集、外发或改变决策。</p>
      {notices.slice(0, showAll ? notices.length : 5).map(({ card, event }) => (
        <div className="line notice-row" key={event.key}>
          <button className="card-open grow" onClick={() => w.show({ type: "card", id: card.id })}>
            <strong>{card.title} · {labels[event.kind]}</strong>
            <small>{when(event)}{event.evidenceId != null ? " · 证据 #" + event.evidenceId : ""}</small>
          </button>
          <button className="btn" disabled={working != null} onClick={() => void acknowledge(card, event)}>
            {working === event.key ? "确认中…" : "确认已读"}
          </button>
        </div>
      ))}
      {error && <p className="error" role="alert">{error} <button className="text" onClick={async () => {
        try { await w.refresh(); setError(""); } catch (cause) { setError((cause as Error).message); }
      }}>刷新工作台</button></p>}
    </section>
  );
}

function windowValues(m: DemandWindow) {
  return [
    ["当前可见原文 / 当前已核", m.originalRows + " / " + m.reviewed],
    ["已核痛点（原文日期）", String(m.confirmedPain)],
    ["去重作者标识 / 对应讨论", m.authors + " / " + m.threads],
    ["已核痛点身份/讨论待核", String(m.unknownAuthors)],
    ["原文归本窗但有历史/迟到收录", String(m.originalBackfill)],
    ["库内首收录 / 净新", m.firstCollected + " / " + m.fresh],
    ["首收录回灌 / 日期待核", m.backfill + " / " + m.unknownOriginalTime],
    ["实际完整覆盖来源 / 当前关联在线源", m.coveredSources + " / " + m.onlineSources],
    ["实际完整源日", String(m.completeSourceDays)],
    ["已记完整批次 / 其余批次", m.loggedComplete + " / " + m.loggedIncomplete],
    ["旧成功活动（失败总数未知）", String(m.legacyComplete)],
  ];
}
const range = (m: DemandWindow) => beijingDate(m.start) + " 至 " + beijingDate(new Date(Date.parse(m.end) - 1));
export function OpportunityTrend({ card }: { card: Card }) {
  const [days, select] = useState<7 | 30>(7);
  const progress = card.progress;
  const comparison = progress?.comparisons.find((m) => m.days === days);
  if (!progress || !comparison) return null;
  const now = windowValues(comparison.current), before = windowValues(comparison.previous);
  return (
    <details className="opportunity-trend">
      <summary>需求样本对照 · 最近完整 7 / 30 日</summary>
      <div className="line">
        <button className="btn" aria-pressed={days === 7} onClick={() => select(7)}>7 日</button>
        <button className="btn" aria-pressed={days === 30} onClick={() => select(30)}>30 日</button>
        <span className="spacer" />
      </div>
      <p className="muted">{comparison.reason}
        {comparison.change != null && " 已核作者标识样本变动 " + (comparison.change * 100).toFixed(1) + "%。"}
      </p>
      <div className="quality-table-wrap">
        <table className="quality-table trend-table">
          <thead><tr><th scope="col">北京时间完整自然日</th><th scope="col">最近 · {range(comparison.current)}</th><th scope="col">此前 · {range(comparison.previous)}</th></tr></thead>
          <tbody>{now.map(([label, value], i) => <tr key={label}><th scope="row">{label}</th><td>{value}</td><td>{before[i][1]}</td></tr>)}</tbody>
        </table>
      </div>
      <p className="muted">今日未满，单列至当前时刻：原文 {progress.today.originalRows}，已核作者标识 {progress.today.authors}，首收录 {progress.today.firstCollected}，回灌 {progress.today.backfill}，实际覆盖 {progress.today.coveredSources}/{progress.today.onlineSources} 个关联在线源。本卡当前可见原文日期未知 {progress.unknownPublished} 条。</p>
      <small>作者标识按各窗口的原文日期、当前确认及同人/镜像去重；讨论数取这些代表证据，不能认定跨平台真实自然人。覆盖不足、原文回灌、未核样本或前期为零时仅呈列观察数，非市场量。</small>
    </details>
  );
}

export function OpportunityTimeline({ card, logs, w }: { card: Card; logs: DecisionLog[]; w: Workspace }) {
  const events = card.progress?.events ?? [];
  const timeline = [
    ...logs.map((log) => ({ type: "decision" as const, at: log.createdAt, log })),
    ...events.filter((e) => e.recordedAt != null).map((event) => ({ type: "event" as const, at: event.recordedAt!, event })),
  ].sort((a,b) => b.at.localeCompare(a.at));
  return (
    <>
      <h3>机会事件时间线</h3>
      <p className="muted">决策为原实际记录；证据变化从启用本功能后的真实核实或关联动作起记，不补造历史事件。原文日期不代表确认时点。</p>
      {events.filter((e) => e.kind === "due").map((event) => <div className="log" key={event.key}>
        <small>复查计划 · {event.dueOn}{event.acknowledgedAt ? " · 确认于 " + local(event.acknowledgedAt) : " · 待复查"}</small>
      </div>)}
      {timeline.map((row) => row.type === "decision" ? (
        <div key={"decision/" + row.log.id} className="log">
          <small>{local(row.log.createdAt)} · {decisions[row.log.decision]} · E{row.log.level} · 已证实 {row.log.score} / 未知 {row.log.unknown}</small>
          <p>{row.log.note}</p>
        </div>
      ) : (
        <div key={row.event.key} className="log">
          <small>{local(row.at)} · {labels[row.event.kind]} · {row.event.acknowledgedAt ? "已读" : row.event.pending ? "待确认" : "较早已记录状态"}</small>
          {row.event.evidenceId != null && <button className="text" onClick={() => w.show({ type: "review", id: row.event.evidenceId! })}>
            查看当前可见证据 #{row.event.evidenceId} <Icon name="right" size={14} />
          </button>}
        </div>
      ))}
      {!timeline.length && <p className="muted">暂没有可显示的实际事件。</p>}
    </>
  );
}
