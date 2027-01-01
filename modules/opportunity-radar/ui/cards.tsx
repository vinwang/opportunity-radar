import { useState } from "react";
import { beijingDate } from "@aihot/contracts/time";
import type { Topic, Card, Decision, Evidence, Factors } from "../types.ts";
import { LABELS, WEIGHTS } from "../backend/judge.ts";
import {
  api,
  decisions,
  Empty,
  EvidenceRow,
  Field,
  grades,
  Icon,
  kinds,
  local,
  Modal,
  Submit,
  type Workspace,
} from "./shared.tsx";

const fields = [
  ["buyer", "目标买家", "谁有这个问题，谁能决定预算？", 500],
  ["problem", "具体问题", "重复发生的步骤、代价和期望结果", 1500],
  ["alternative", "替代方案", "已经能用的功能、工具或手工流程", 1500],
  ["gap", "还没解决的部分", "想法与已经确认的事实分开写", 1200],
  ["channel", "可触达渠道", "第一批买家在哪里？", 500],
  ["nextStep", "下一步", "一个能在低成本下验证的动作", 800],
  ["stopRule", "停止条件", "什么证据会让你放弃？", 800],
] as const;

export function DecisionPill({ c }: { c: Card }) {
  return (
    <>
      <span className={"chip " + c.decision}>{decisions[c.decision]}</span>
      {c.recommended && <small>今日推荐</small>}
    </>
  );
}
export function CardList({ w, initial }: { w: Workspace; initial?: string }) {
  const [order, sortBy] = useState("updated");
  const [filter, set] = useState(initial || "all"),
    [q, search] = useState("");
  const today = beijingDate(w.d.generatedAt);
  const due = (c: Card) => c.reviewOn && c.reviewOn <= today && !["paused", "dropped"].includes(c.decision);
  const visible = w.d.cards.filter(
    (c) =>
      (filter === "all" ||
        filter === c.decision ||
        (filter === "recommended" && c.recommended) ||
        (filter === "due" && due(c))) &&
      [c.title, c.buyer, c.problem, c.nextStep].join(" ").toLowerCase().includes(q.trim().toLowerCase()),
  );
  return (
    <>
      <div className="toolbar">
        <label className="input-icon">
          <Icon name="search" />
          <input
            aria-label="搜索机会"
            placeholder="搜索机会、买家或下一步"
            type="search"
            value={q}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <select value={filter} onChange={(e) => set(e.target.value)} aria-label="按状态筛选">
          <option value="all">全部状态</option>
          <option value="recommended">今日推荐</option>
          <option value="due">到期复查</option>
          {Object.entries(decisions).map(([k, v]) => (
            <option value={k} key={k}>
              {v}
            </option>
          ))}
        </select>
        <select aria-label="机会排序" value={order} onChange={(e) => sortBy(e.target.value)}>
          <option value="updated">最近更新</option>
          <option value="signal">证据等级优先</option>
          <option value="review">复查日优先</option>
        </select>
        <span className="muted">{visible.length} 张</span>
      </div>
      <div className="card-stack">
        {visible
          .sort((a, b) =>
            order === "signal"
              ? b.assessment.level - a.assessment.level || b.assessment.score - a.assessment.score
              : order === "review"
                ? (a.reviewOn ?? "9999").localeCompare(b.reviewOn ?? "9999")
                : 0,
          )
          .map((c) => (
            <article key={c.id} className="panel opportunity">
              <div className="line">
                <DecisionPill c={c} />
                <span className="spacer" />
                <small>
                  {c.reviewOn && !["paused", "dropped"].includes(c.decision)
                    ? (due(c) ? "到期复查 · " : "复查日 ") + c.reviewOn
                    : "更新于 " + local(c.updatedAt)}
                </small>
              </div>
              <button className="card-open" onClick={() => w.show({ type: "card", id: c.id })}>
                <h2 className="line">
                  <span className="grow">{c.title}</span>
                  <Icon name="right" size={18} />
                </h2>
                <p>
                  {c.decision === "paused" || c.decision === "dropped"
                    ? c.rationale
                    : c.nextStep
                      ? "下一步：" + c.nextStep
                      : c.problem || "点开补充下一步"}
                </p>
              </button>
            </article>
          ))}
      </div>
      {!w.d.cards.length ? (
        <Empty title="还没有保存的机会">
          <p>在今日雷达核对反馈，选「加入机会库」并确认保存。</p>
          <button className="btn" onClick={() => w.go("radar")}>
            去今日雷达
          </button>
        </Empty>
      ) : (
        !visible.length && (
          <Empty title="没有符合条件的机会">
            <button
              className="btn"
              onClick={() => {
                set("all");
                search("");
              }}
            >
              清空筛选
            </button>
          </Empty>
        )
      )}
    </>
  );
}
export function CardView({ c, w }: { c: Card; w: Workspace }) {
  const [briefError, setBriefError] = useState("");
  const a = c.assessment,
    logs = w.d.logs.filter((x) => x.cardId === c.id);
  const items = w.d.evidence.filter((e) => c.evidenceIds.includes(e.id));
  const fieldsWithValue = fields.filter(([key]) => c[key]);
  return (
    <Modal title="机会详情" close={() => w.show(null)} wide>
      <div className="line">
        <DecisionPill c={c} />
        {c.productKey && w.d.business?.products.some((p) => p.key === c.productKey) && (
          <button className="text" onClick={() => w.go("radar", "product:" + c.productKey)}>
            产品研究与竞品 <Icon name="right" size={14} />
          </button>
        )}
        {c.reviewOn && <small>复查日 {c.reviewOn}</small>}
        <span className="spacer" />
        <button className="btn" onClick={() => w.show({ type: "edit", id: c.id })}>
          <Icon name="edit" size={16} />
          记录验证 / 编辑
        </button>
      </div>
      <h2 className="large">{c.title}</h2>
      <button
        className="text"
        onClick={async () => {
          try {
            const report = await api<string>(`cards/${c.id}/brief`);
            const url = URL.createObjectURL(new Blob([report], { type: "text/markdown;charset=utf-8" }));
            const a = document.createElement("a");
            a.href = url;
            a.download = `机会验证提纲-${c.id}.md`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 2000);
            setBriefError("");
          } catch (err) {
            setBriefError((err as Error).message);
          }
        }}
      >
        <Icon name="download" size={16} />
        导出验证提纲
      </button>
      {briefError && (
        <p className="error" role="alert">
          {briefError}
        </p>
      )}
      <div className="callout">
        <b>
          判断 · E{a.level} {grades[a.level]}
        </b>
        <p>{c.rationale}</p>
      </div>
      <dl className="facts">
        {fieldsWithValue.map(([key, label]) => (
          <div key={key}>
            <dt>{label}</dt>
            <dd>{c[key]}</dd>
          </div>
        ))}
      </dl>
      <details>
        <summary>{a.missing.length ? "待核实的条件 · " + a.missing.length + " 项" : "查看验证条件"}</summary>
        <div className="fact-ribbon">
          <span>
            已核人数 <b>{a.people}</b>
          </span>
          <span>
            独立讨论 <b>{a.threads}</b>
          </span>
          <span>
            平台 <b>{a.platforms}</b>
          </span>
          <span>
            反证 <b>{a.counterCount}</b>
          </span>
        </div>
        <p className="muted">
          按原文日期去重，近 7 / 30 / 90 天已核需求方：{a.trend.d7} / {a.trend.d30} / {a.trend.d90}
          。只统计当前可见样本，非全市场。
        </p>
        {a.missing.length ? (
          <ul className="needs">
            {a.missing.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        ) : (
          <p className="good">达到验证条件，不代表已经有付费订单。仅有当天新证据的机会进入今日推荐。</p>
        )}
      </details>
      <details>
        <summary>
          评分依据 · 已证实 {a.score} 分，未知 {a.unknown} 分
        </summary>
        {Object.keys(WEIGHTS).map((key) => {
          const k = key as keyof Factors;
          return (
            <div className="line score-row" key={k}>
              {LABELS[k]}
              <span className="spacer" />
              {c.ratings[k] == null ? "未知" : c.ratings[k]! * WEIGHTS[k]} / {WEIGHTS[k]}
            </div>
          );
        })}
      </details>
      <h3>相关证据 · {items.length}</h3>
      {items.some((e) => e.level >= 2 && e.proofFor !== c.id) && (
        <p className="muted">付费信号仅在已核实且指定本卡时计入本卡等级。</p>
      )}
      {items.map((e) => (
        <EvidenceRow key={e.id} item={e} show={w.show} cardId={c.id} />
      ))}
      {!items.length && <p className="muted">暂未关联可见证据。编辑机会卡即可选择。</p>}
      <h3>决策日志</h3>
      {logs.map((l) => (
        <div key={l.id} className="log">
          <small>
            {local(l.createdAt)} · {decisions[l.decision]} · E{l.level} · 已证实 {l.score} / 未知 {l.unknown}
          </small>
          <p>{l.note}</p>
        </div>
      ))}
    </Modal>
  );
}

export function CardEdit({
  c,
  w,
  initial = [],
  group,
  draft,
  product,
}: {
  c?: Card;
  w: Workspace;
  initial?: number[];
  group?: string;
  draft?: Topic;
  product?: { key: string; fingerprint: string; single: boolean };
}) {
  const [version] = useState(c?.updatedAt);
  const [selected, select] = useState([...new Set([...(c?.evidenceIds ?? []), ...initial])]);
  const [term, find] = useState("");
  const [rating, rate] = useState<Factors>(c?.ratings ?? {});
  const [decision, setDecision] = useState<Decision>(c?.decision ?? "watch");
  const [only, showOnly] = useState(!!draft);
  const has = (x: Evidence) => selected.includes(x.id);
  const choices = w.d.evidence
    .filter(
      (x) =>
        (!only || has(x)) &&
        [x.title, x.text, x.platform, x.externalId, x.group].join(" ").toLowerCase().includes(term.toLowerCase()),
    )
    .sort((a, b) => Number(has(b)) - Number(has(a)));
  return (
    <Modal
      title={c ? "更新机会与验证记录" : draft ? "加入机会库" : "新建机会卡"}
      close={() => w.show(c ? { type: "card", id: c.id } : null)}
      wide={!draft}
    >
      <Submit
        label={c ? "保存并记录" : "保存到机会库"}
        onSave={async (fd) => {
          const vals = Object.fromEntries(fd);
          const body = {
            ...vals,
            ratings: rating,
            evidenceIds: selected,
            decision,
            version,
            reviewOn: fd.get("reviewOn") || null,
          };
          const result =
            product && !c
              ? await api<{ id: number }>("products/" + product.key + "/save", {
                  fingerprint: product.fingerprint,
                  card: body,
                })
              : await api<{ id: number }>(c ? "cards/" + c.id : "cards", body);
          await w.done(c ? "已记录本次判断" : "已保存到机会库");
          if (c) w.show({ type: "card", id: result.id });
          else w.go("cards");
        }}
      >
        {product && <p className="muted">保存的是待验证的产品方案，不代表已有客户。证据和产品详情会一起关联。</p>}
        {c && initial.length > 0 && (
          <div className="active-draft">已勾选新的证据。核对关联和判断依据后，保存才会生效。</div>
        )}
        <Field
          label="机会名称 *"
          name="title"
          value={c?.title ?? group ?? draft?.title}
          max={130}
          required
          hint="用一句话概括待验证的工作任务"
        />
        <Field
          label="下一步"
          name="nextStep"
          value={c?.nextStep ?? draft?.draft.nextStep}
          area
          max={800}
          hint="一个能在低成本下验证的动作"
        />
        <div className="form-pair">
          <label>
            跟进状态
            <select value={decision} onChange={(e) => setDecision(e.target.value as Decision)}>
              {Object.entries(decisions).map(([key, v]) => (
                <option key={key} value={key}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label>
            复查日期（可选）
            <input type="date" name="reviewOn" defaultValue={c?.reviewOn ?? ""} />
          </label>
        </div>
        <small>到期后，今日雷达会提醒你复查，不会改变卡片状态。已暂停或放弃的不提醒。</small>
        <details open={!draft} onInvalidCapture={(e) => (e.currentTarget.open = true)}>
          <summary>判断依据与更多信息</summary>
          <div className="form">
            <Field
              label="本次判断与依据 *"
              name="rationale"
              area
              max={800}
              required
              hint="为什么要跟进，或什么改变了原来的判断？"
              value={
                c?.rationale ??
                (product?.single
                  ? "独立痛点证据不足，仍需寻找不同作者的实际案例。"
                  : draft
                    ? "从多个讨论发现相似任务，尚未核实是否同一类买家。"
                    : "")
              }
            />
            {fields
              .filter(([key]) => key !== "nextStep")
              .map(([key, label, hint, max]) => (
                <Field
                  key={key}
                  label={label}
                  name={key}
                  value={c?.[key] ?? draft?.draft[key]}
                  area={max > 500}
                  hint={hint}
                  max={max}
                />
              ))}
          </div>
        </details>
        <details open={!!c && initial.length > 0}>
          <summary>关联反馈 · 已选 {selected.length} 条</summary>
          {draft && <p className="muted">{draft.why}。可取消不相关的反馈。</p>}
          <section className="attach">
            <div className="line">
              <b>{only ? "已选的反馈" : "可选反馈"}</b>
              <span className="spacer" />
              <button type="button" className="text" onClick={() => showOnly(!only)}>
                {only ? "查看全部" : "只看已选"}
              </button>
            </div>
            <input
              type="search"
              placeholder="按标题、原生 ID 或分组查找"
              aria-label="筛选关联证据"
              value={term}
              onChange={(e) => find(e.target.value)}
            />
            <div className="choice-list">
              {choices.slice(0, 100).map((x) => (
                <label className="check" key={x.id}>
                  <input
                    type="checkbox"
                    checked={has(x)}
                    onChange={(e) =>
                      select(e.target.checked ? [...selected, x.id] : selected.filter((i) => i !== x.id))
                    }
                  />
                  <span>
                    {x.title}{" "}
                    <small>
                      · {draft?.counterIds.includes(x.id) ? "可能的反证" : kinds[x.kind]} · {x.platform}
                    </small>
                  </span>
                </label>
              ))}
              {!choices.length && <small>没有匹配的证据。</small>}
              {choices.length > 100 && <small>显示前 100 项，输入关键词可缩小范围。</small>}
            </div>
            <small>关联不会自动确认需求。移除本卡专属的付费证据会清除其确认，重新关联后需要复核。</small>
          </section>
        </details>
        <details>
          <summary>可选 · 机会卡八项判断（与产品评估分开）</summary>
          <p className="muted">未知不打分。维护负担越轻，支持度越高。选择高分不会跳过证据准入。</p>
          <div className="form-pair">
            {Object.keys(WEIGHTS).map((key) => {
              const k = key as keyof Factors;
              return (
                <label key={k}>
                  {LABELS[k]}（{WEIGHTS[k]}）
                  <select
                    value={rating[k] ?? ""}
                    onChange={(e) => {
                      const v = e.currentTarget.value;
                      rate({ ...rating, [key]: v === "" ? undefined : Number(v) });
                    }}
                  >
                    <option value="">未知</option>
                    <option value="0">无支持</option>
                    <option value="0.5">部分支持</option>
                    <option value="1">充分支持</option>
                  </select>
                </label>
              );
            })}
          </div>
        </details>
      </Submit>
    </Modal>
  );
}
