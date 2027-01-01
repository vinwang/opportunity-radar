import { useRef, useState, type FormEvent } from "react";
import type { Evidence } from "../types.ts";
import type { Product } from "../product.ts";
import { leadLabels, type Lead } from "../inquiry.ts";
import { InquiryControls, inquiryStates } from "./inquiry.tsx";
import { feedbackLabels, riskLabels, type Evaluation, type Rating, type Risk } from "../product-fit.ts";
import { api, DemandHint, Icon, local, platforms, prettyDate, Segment, type Workspace } from "./shared.tsx";
import "./product-detail.css";

type Props = {
  w: Workspace;
  product: Product;
  initialInquiry?: boolean;
  save: () => void;
  refresh: () => Promise<void>;
  back: () => void;
};
const sections = { plan: "方案", inquiry: "调查", proof: "证据", compare: "竞品", fit: "评估", ai: "AI 研究" };
const routes = { hn: "Hacker News", github: "GitHub 工单", repositories: "GitHub 仓库" };
const steps = { pending: "待查", running: "检索中", done: "已查", failed: "失败", skipped: "已跳过" };
const stages = {
  idle: "尚未研究",
  queued: "等待 AI 研究",
  running: "AI 研究中",
  failed: "研究失败",
  ready: "研究完成",
};
const levels = [
  "尚无已核付费线索",
  "已核痛点，尚无付款意愿证明",
  "已核询价或意愿，未成交",
  "同任务已有其他支出，非本产品成交",
  "本方案已收试点款，复购待核",
];
const pathFor = (p: Product) => "products/" + encodeURIComponent(p.key);
const message = (e: unknown) => (e instanceof Error ? e.message : "操作未完成，请检查本机服务。");

function Facts({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="facts">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v || "待补证据"}</dd>
        </div>
      ))}
    </dl>
  );
}

function Original({ url, label }: { url: string; label: string }) {
  const u = URL.parse(url);
  if (!u || u.protocol !== "https:" || (url !== u.origin && !url.startsWith(u.origin + "/")) || u.port) return null;
  return (
    <a href={url} target="_blank" rel="noreferrer">
      {label} <Icon name="link" size={14} />
    </a>
  );
}

function Fit({ product: p, refresh, w }: Pick<Props, "product" | "refresh" | "w">) {
  const [draft, edit] = useState<{ version: number; fingerprint: string; value: Evaluation } | null>(null);
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const stale = draft && (draft.version !== p.version || draft.fingerprint !== p.fingerprint);
  const { ratings, risks } = draft?.value ?? p.evaluation;
  function change(value: Evaluation) {
    edit({ version: draft?.version ?? p.version, fingerprint: draft?.fingerprint ?? p.fingerprint, value });
  }
  async function commit(event: FormEvent) {
    event.preventDefault();
    if (!draft || busy || stale || error) return;
    wait(true);
    let written = false;
    try {
      await api(pathFor(p) + "/settings", {
        version: draft.version,
        fingerprint: draft.fingerprint,
        evaluation: draft.value,
      });
      written = true;
      await refresh();
      edit(null);
      w.toast("个人评估已保存");
    } catch (e) {
      fail((written ? "评估已保存，但读取结果失败。" : "") + message(e));
    } finally {
      wait(false);
    }
  }
  async function reset() {
    wait(true);
    try {
      await refresh();
      edit(null);
      fail("");
    } catch (e) {
      fail(message(e));
    } finally {
      wait(false);
    }
  }
  return (
    <form className="form" onSubmit={commit}>
      <div>
        <h2>个人评估 · {p.assessment.unknown === 100 ? "尚待评估" : p.assessment.score + " / 100"}</h2>
        <p className="muted">
          证据占 45 分，个人判断占 55 分。仍有 {p.assessment.unknown} 分待核实，未知不等于零。得分不是成交概率。
        </p>
        <p className="muted">前三项只采纳已核实的证据，可以调低，不能靠意愿补分。</p>
      </div>
      <div>
        {p.assessment.dimensions.map((d) => {
          const automatic = d.key === "pain" || d.key === "payment" || d.key === "persistence";
          return (
            <label className="pd-rating" key={d.key}>
              <span>
                <b>{d.label}</b>　{d.rating === null ? "待核" : d.weight * d.rating} / {d.weight}
                <small>{d.reason}</small>
              </span>
              <select
                aria-label={d.label}
                value={ratings[d.key] ?? ""}
                disabled={
                  busy || !!stale || !!error || (automatic && d.rating === null && ratings[d.key] === undefined)
                }
                onChange={(e) => {
                  const next = { ...ratings };
                  if (!e.target.value) delete next[d.key];
                  else next[d.key] = Number(e.target.value) as Rating;
                  change({ ratings: next, risks });
                }}
              >
                <option value="">{automatic ? "按证据" : "未判断"}</option>
                <option value="0" disabled={automatic && d.rating === null}>
                  无支持
                </option>
                <option value="0.5" disabled={automatic && !d.rating}>
                  部分支持
                </option>
                <option value="1" disabled={automatic && d.rating !== 1}>
                  充分支持
                </option>
              </select>
            </label>
          );
        })}
      </div>
      <fieldset className="pd-risks" disabled={busy || !!error || !!stale}>
        <legend>哪些风险让你决定不做？</legend>
        <p className="muted">勾选任一项并保存，即从推荐中排除。取消所有勾选后可重新参与排序。</p>
        <div>
          {(Object.keys(riskLabels) as Risk[]).map((k) => (
            <label className="check" key={k}>
              <input
                type="checkbox"
                checked={risks.includes(k)}
                onChange={(e) =>
                  change({ ratings, risks: e.target.checked ? [...risks, k] : risks.filter((r) => r !== k) })
                }
              />
              <span>{riskLabels[k]}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <footer>
        {(error || stale) && (
          <p role="alert" className="error">
            {stale ? "评估已有新版本，未覆盖新记录。" : error} 请刷新核对后再编辑。
          </p>
        )}
        {draft && (
          <button type="button" className="text" onClick={reset} disabled={busy}>
            放弃修改并刷新
          </button>
        )}
        <button type="submit" className="btn primary" disabled={!draft || busy || !!error || !!stale}>
          {busy ? "处理中…" : "保存评估"}
        </button>
      </footer>
    </form>
  );
}

export function ProductDetail(props: Props) {
  return <Study key={props.product.key} {...props} />;
}

function Study({ w, product: p, initialInquiry, save, refresh, back }: Props) {
  const [section, choose] = useState<keyof typeof sections>(initialInquiry ? "inquiry" : "plan");
  const tabs = useRef<HTMLDivElement>(null);
  const [pending, wait] = useState(false);
  const [problem, fail] = useState("");
  const a = p.assessment,
    analysis = p.analysis,
    inquiry = p.inquiry;
  const excluded = p.assessment.blocked || p.feedback === "dismiss";
  const ai = w.d.business?.ai;
  const cloud = ai?.provider === "openai";
  const modelReady = !!w.d.business?.modelReady && w.d.workerOk !== false;
  const running = analysis.state === "queued" || analysis.state === "running";
  const available = new Map(w.d.evidence.filter((e) => !e.withdrawn).map((e) => [e.id, e]));
  const rows = (ids: number[]) => [...new Set(ids)].flatMap((id) => available.get(id) ?? []);
  const feedback = rows(p.ids);
  const counters = rows(p.counterIds);
  const hints = feedback.filter((e) => p.paymentHints.includes(e.id) && !e.confirmed && e.proofFor == null);
  const offers = p.alternatives.filter((o) => o.evidenceId == null || available.has(o.evidenceId));
  const result = analysis.state === "ready" ? analysis.result : undefined;
  const review = (id: number) => w.show({ type: "review", id });
  const refs =
    result?.refs.filter((id) => (p.ids.includes(id) || p.counterIds.includes(id)) && available.has(id)) ?? [];
  function open(section: keyof typeof sections) {
    choose(section);
    const path = "#radar/" + p.key + (section === "inquiry" ? "/inquiry" : "");
    if (location.hash !== path) history.replaceState(history.state, "", path);
    requestAnimationFrame(() => tabs.current?.scrollIntoView({ block: "start" }));
  }
  async function study(submit: boolean) {
    if (pending || (submit && (!modelReady || running || problem))) return;
    wait(true);
    fail("");
    let accepted = false;
    try {
      if (submit) {
        await api(pathFor(p) + "/research", { fingerprint: p.fingerprint, aiVersion: ai?.version });
        accepted = true;
      }
      await refresh();
    } catch (e) {
      fail((accepted ? "研究已提交，读取进度失败。" : "") + message(e));
    } finally {
      wait(false);
    }
  }
  const leads = inquiry?.leads.filter((lead) => lead.evidenceId == null || available.has(lead.evidenceId)) ?? [];
  function renderLead(lead: Lead, i: number) {
    const id = lead.evidenceId;
    return (
      <article className="pd-entry" key={lead.url + ":" + i}>
        <div className="line">
          <strong>{leadLabels[lead.kind]}</strong>
          <small className="grow">
            {platforms[lead.platform] ?? lead.platform} · {prettyDate(lead.date)}
          </small>
          <Original url={lead.url} label="查看原文" />
        </div>
        <p>
          <bdi>{lead.title}</bdi>
        </p>
        <p className="muted" dir="auto">
          {lead.text}
        </p>
        <p>{lead.reason}</p>
        {id != null && (
          <button className="text" onClick={() => review(id)}>
            核对证据 #{id}
          </button>
        )}
      </article>
    );
  }
  function evidence(item: Evidence) {
    const other = item.proofFor != null && item.proofFor !== p.cardId;
    return (
      <article key={item.id} className="pd-entry">
        <div className="line">
          <small className="grow">
            #{item.id} · {item.sourceName} ·{" "}
            {item.publishedAt
              ? prettyDate(item.publishedAt)
              : item.updatedAt
                ? "更新 " + prettyDate(item.updatedAt)
                : "原文日期待核"}
            {item.historical ? " · 历史" : ""} ·{" "}
            {other ? "仅归属其他机会" : item.confirmed ? "已核对" : hints.includes(item) ? "付费线索待核" : "待核对"}
          </small>
          <Original url={item.url} label={item.platform === "appstore" ? "查看评价区" : "查看原文"} />
        </div>
        <DemandHint item={item} />
        <button className="pd-excerpt" onClick={() => review(item.id)}>
          <strong>{item.title}</strong>
          <span dir="auto">{item.text || "查看证据记录"}</span>
          <span className="text">
            核对证据 <Icon name="right" size={14} />
          </span>
        </button>
      </article>
    );
  }

  return (
    <div className="pd">
      <div className="line pd-bar">
        <button className="text" onClick={back}>
          <Icon name="right" size={16} />
          返回
        </button>
        <span className="spacer" />
        {p.feedback && <small>你的反馈：{feedbackLabels[p.feedback]}</small>}
        {a.blocked && <span className="chip blocked">风险否决 · 已排除</span>}
      </div>
      {section === "inquiry" ? (
        <h1>{p.title}</h1>
      ) : (
        <section className="panel pd-intro">
          <div>
            <div className="subdate">
              {p.demand?.generated && "AI 发现 · "}
              {p.domain} · {p.oldPost && p.oldPost.slice(0, 4) + " 年旧帖 · "}
              {p.single ? "待补证，尚未证明有重复需求" : "产品假设"}
            </div>
            <h1>{p.title}</h1>
            {excluded && <p className="muted">已从推荐中排除。请先解除否决或撤销隐藏，再研究或保存。</p>}
            <p className="pd-promise">{p.promise}</p>
            <p className="muted">目标用户（待核）：{p.buyer || "尚不明确"}</p>
            <div className="line pd-actions">
              <button className="btn primary" onClick={save} disabled={!p.cardId && excluded}>
                <Icon name={p.cardId ? "cards" : "plus"} size={16} />
                {p.cardId ? "查看已存机会" : "加入机会库"}
              </button>
              {section !== "ai" && (
                <button
                  className="btn"
                  disabled={pending || (analysis.state === "idle" && (!modelReady || excluded))}
                  onClick={() => {
                    open("ai");
                    if (!cloud && analysis.state === "idle") void study(true);
                  }}
                >
                  {pending
                    ? "正在提交…"
                    : running
                      ? "查看研究进度"
                      : analysis.state === "ready"
                        ? "查看 AI 研究"
                        : analysis.state === "failed"
                          ? "研究失败 · 查看原因"
                          : modelReady
                            ? cloud
                              ? "查看 AI 研究"
                              : "本机 AI 深入研究"
                            : "AI 暂不可用"}
                </button>
              )}
            </div>
          </div>
          <aside className="pd-next">
            <h2>先验证这一步</h2>
            <p>{p.experiment}</p>
            <button className="text" onClick={() => open("proof")}>
              {feedback.length} 条反馈 · {p.threads} 个讨论 · 已核 {a.people} 位需求方 <Icon name="right" size={15} />
            </button>
            <p className="muted">
              {levels[a.level]}
              {hints.length ? "；另有 " + hints.length + " 条付费线索待核。" : ""}
            </p>
          </aside>
        </section>
      )}
      <div className="pd-tabs" ref={tabs} role="group" aria-label="产品详情">
        <Segment active={section} items={sections} onChange={open} />
      </div>
      <section className="panel pd-body" aria-label={sections[section]}>
        {section === "plan" && (
          <>
            <h2>为什么看这个方向</h2>
            <p className="muted">{p.finding}</p>
            {p.demand && (p.demand.support > 0 || p.demand.contrary > 0) && (
              <p className="muted">
                <strong>AI 初判：</strong>
                {p.demand.support} 条原文提到困难，其中 {p.demand.repeat} 条可能反复发生。
                {p.demand.contrary > 0 && "另有 " + p.demand.contrary + " 条可能的反例。"}
              </p>
            )}
            {inquiry?.verdict && (
              <p className="muted">
                <strong>调查结论：</strong>
                {inquiry.verdict}
              </p>
            )}
            <p className="muted">
              <strong>一个人做：</strong>
              {p.solo}
            </p>
            <div className="line pd-citations">
              {[...new Set([...p.objections, ...p.recurring, ...p.paymentHints])].slice(0, 3).map((id) => (
                <button key={id} className="text" onClick={() => review(id)}>
                  {p.objections.includes(id)
                    ? "已核反证"
                    : p.recurring.includes(id)
                      ? "重复操作"
                      : p.serviceOnly
                        ? "人工服务"
                        : "付费说法"}{" "}
                  #{id} <Icon name="right" size={14} />
                </button>
              ))}
              {p.comparison && (
                <button className="text" onClick={() => open("compare")}>
                  查看免费工具实测 <Icon name="right" size={14} />
                </button>
              )}
              <button className="text" onClick={() => open("inquiry")}>
                {inquiry ? "调查报告 · " + inquiryStates[inquiry.state] : "自主调查"} <Icon name="right" size={14} />
              </button>
              <button className="text" onClick={() => open("proof")}>
                全部证据 <Icon name="right" size={14} />
              </button>
            </div>
            <h2>从现有流程到产品</h2>
            <Facts
              rows={[
                ["用户要做什么", p.job],
                ["现在的做法", p.current],
              ]}
            />
            {!!p.steps.length && (
              <ol className="pd-steps">
                {p.steps.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ol>
            )}
            <h2>最小试卖方案</h2>
            <p className="muted">以下是待验证的设计，不是已经获得的订单。</p>
            <Facts
              rows={[
                ["交付范围", p.mvp],
                ["谁可能付款", p.payer],
                ["收费设想", p.offer],
                ["如何找到客户", p.channel],
                ["维护负担", p.upkeep],
                ["为何需要工具", p.resilience],
                ["停止条件", p.stop],
              ]}
            />
          </>
        )}
        {section === "inquiry" && (
          <div className="investigation">
            <div className="line">
              <h2 className="grow">自主调查</h2>
              <small role="status">
                {inquiry ? inquiryStates[inquiry.state] + " · " + local(inquiry.updated) : "尚未启动"}
              </small>
            </div>
            <p>{inquiry?.verdict || p.finding}</p>
            {inquiry && (
              <p className="muted">
                {inquiry.note} 已预留 {inquiry.requests} 次搜索，本轮找到 {inquiry.independent}{" "}
                条相似自述，不等于已核实的买家。
              </p>
            )}
            <Facts
              rows={[
                ["下一步", inquiry?.next || p.experiment],
                ["停止条件", p.stop],
              ]}
            />
            <InquiryControls w={w} product={p} />
            {p.priorInquiry && (
              <details>
                <summary>上次调查 · {local(p.priorInquiry.updated)}</summary>
                <p>{p.priorInquiry.verdict}</p>
                {p.priorInquiry.leads.map(renderLead)}
              </details>
            )}
            {inquiry && (
              <>
                {inquiry.angles.length > 0 && (
                  <details>
                    <summary>一个人能做吗？</summary>
                    <ul>
                      {inquiry.angles.map((sentence, i) => (
                        <li key={i}>{sentence}</li>
                      ))}
                    </ul>
                  </details>
                )}
                {leads.length > 0 && (
                  <section>
                    <h3>优先核对的线索</h3>
                    {leads.slice(0, 3).map(renderLead)}
                    {leads.length > 3 && (
                      <details>
                        <summary>另有 {leads.length - 3} 条线索</summary>
                        {leads.slice(3).map(renderLead)}
                      </details>
                    )}
                  </section>
                )}
                {inquiry.sources.length > 0 && (
                  <details>
                    <summary>建议追踪的信源 · {inquiry.sources.length}</summary>
                    {inquiry.sources.map((s) => (
                      <div className="pd-entry" key={s.platform + ":" + s.target}>
                        <strong>
                          {s.platform === "hn" ? "Hacker News" : "GitHub"} · {s.target}
                        </strong>
                        <p>{s.why}</p>
                        <button
                          className="text"
                          onClick={() => w.show({ type: "source", platform: s.platform, target: s.target })}
                        >
                          查看订阅设置 <Icon name="right" size={14} />
                        </button>
                      </div>
                    ))}
                  </details>
                )}
                {(inquiry.terms.length > 0 || inquiry.steps.length > 0) && (
                  <details>
                    <summary>检索过程 · {inquiry.steps.length} 步</summary>
                    {inquiry.terms.length > 0 && <p className="muted">检索词：{inquiry.terms.join("、")}</p>}
                    {inquiry.steps.map((s, i) => (
                      <div key={i} className="pd-entry">
                        <strong>
                          {routes[s.route]} · {s.query}
                        </strong>
                        <p>{s.why}</p>
                        <p className="muted">
                          {steps[s.state]}
                          {s.state === "done" && " · 返回 " + s.received + " 条，保留 " + s.retained + " 条"}
                          {s.note && " · " + s.note}
                        </p>
                      </div>
                    ))}
                  </details>
                )}
              </>
            )}
          </div>
        )}
        {section === "proof" && (
          <>
            <h2>证据与反例</h2>
            <p className="muted">{p.why}</p>
            <p className="muted">
              {p.people} 个可区分作者标识，{p.anonymous} 条身份未知。作者标识不是买家人数。
            </p>
            {!!p.tasks.length && (
              <div className="line pd-task">
                {p.tasks.map((t) => (
                  <span key={t.title}>
                    {t.title} · {rows(t.ids).length} 条
                  </span>
                ))}
              </div>
            )}
            {counters.length ? (
              <details>
                <summary>先看反证与替代 · {counters.length} 条</summary>
                {counters.map(evidence)}
              </details>
            ) : (
              <p className="muted">未找到对应反证，不代表现有方案无效。</p>
            )}
            {!p.demand?.generated && (
              <div className="pd-track">
                <strong>继续找同类反馈</strong>
                <p>建议在 Hacker News 查找「{p.search}」。可以改词，点击预览后才向公开接口发送查询，不会自动订阅。</p>
                <button className="text" onClick={() => w.show({ type: "source", platform: "hn", target: p.search })}>
                  设置精准追踪 <Icon name="right" size={14} />
                </button>
              </div>
            )}
            {feedback.map(evidence)}
            {!feedback.length && <p>当前没有可查阅的反馈。</p>}
          </>
        )}
        {section === "compare" && (
          <>
            <h2>现成方案够用吗？</h2>
            {p.comparison && <p className="pd-analysis">{p.comparison}</p>}
            <p className="muted">待验证的区别：{p.edge || "尚未查明"}</p>
            <small>价格按查阅当天的页面显示，不代表用户实际购买。</small>
            {(["官网资料", "本机线索"] as const).map((heading, i) => {
              const group = offers.filter((o) => (o.evidenceId == null) === (i === 0));
              if (!group.length) return null;
              return (
                <section key={heading}>
                  <h3>
                    {heading}
                    {i === 0 ? " · 查阅时的快照" : " · 待回查"}
                  </h3>
                  {group.map((o) => (
                    <article className="pd-entry" key={o.url}>
                      <div className="line">
                        <strong className="grow">{o.name}</strong>
                        <small>
                          {i === 0 ? "查阅" : "最近收录"} {o.checkedAt}
                        </small>
                        <Original url={o.url} label={i === 0 ? "官网" : "原文"} />
                      </div>
                      <p>{o.capability}</p>
                      <p className="muted">{o.price ?? "价格待核"}</p>
                      <p>
                        <b>核对：</b>
                        {o.question}
                      </p>
                      {o.evidenceId != null && (
                        <button className="text" onClick={() => review(o.evidenceId!)}>
                          核对这条线索
                        </button>
                      )}
                    </article>
                  ))}
                </section>
              );
            })}
            {!offers.length && <p>暂未找到匹配的竞品材料，仍需调查免费替代和内置功能。</p>}
          </>
        )}
        <div hidden={section !== "fit"}>
          <Fit product={p} w={w} refresh={refresh} />
          {p.rankReason && <p className="muted">推荐依据：{p.rankReason}</p>}
        </div>
        {section === "ai" && (
          <>
            <h2>AI 研究</h2>
            <p className="muted">模型对照短摘、选择值得验证的问题。只提供假设，不核实买家身份、竞品或付款。</p>
            <div role={analysis.state === "failed" ? "alert" : "status"} className="pd-analysis">
              <strong>{pending ? "正在请求本机服务…" : stages[analysis.state]}</strong> ·{" "}
              {analysis.model || w.d.business?.modelName || "AI 模型"}
              {analysis.finishedAt && " · " + local(analysis.finishedAt)}
              {analysis.note && <p>{analysis.note}</p>}
              {!modelReady && (
                <p>
                  {w.d.workerOk === false
                    ? "采集进程离线，请先重启本机服务。"
                    : "模型不可用，请在今日雷达查看 AI 设置。"}
                </p>
              )}
            </div>
            {problem && (
              <p role="alert" className="error">
                {problem} 请先刷新状态，不会自动重发。
              </p>
            )}
            {result && refs.length === result.refs.length && refs.length > 0 ? (
              <>
                <Facts
                  rows={[
                    ["可能的用户", result.buyer],
                    ["工作过程", result.workflow],
                    ["产品设想", result.proposal],
                    ["低成本验证", result.test],
                    ["反对理由", result.objection],
                  ]}
                />
                <div className="line">
                  {refs.map((id) => (
                    <button key={id} className="text" onClick={() => review(id)}>
                      核对引用 #{id} <Icon name="right" size={14} />
                    </button>
                  ))}
                </div>
              </>
            ) : (
              analysis.state === "ready" && <p className="error">研究结果缺少可用引用，请刷新后重新核对。</p>
            )}
            <p className="muted">
              {cloud ? (
                <>
                  新研究使用 <code>{ai.model}</code>，将脱敏短摘发送至 <code>{ai.baseUrl}</code>，可能产生 API 费用。
                </>
              ) : (
                "新研究使用本机模型，不产生 API 费用。"
              )}
            </p>
            <div className="line pd-actions">
              {!running && (
                <button
                  className="btn"
                  disabled={excluded || !modelReady || pending || !!problem}
                  onClick={() => void study(true)}
                >
                  {pending
                    ? "处理中…"
                    : (analysis.state === "idle" ? "开始" : "重新") + (cloud ? " API 研究" : "本机研究")}
                </button>
              )}
              <button className="text" disabled={pending} onClick={() => void study(false)}>
                刷新状态
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
