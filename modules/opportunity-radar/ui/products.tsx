import { useState, type ReactNode } from "react";
import type { Product } from "../product.ts";
import { feedbackLabels, type FeedbackReason } from "../product-fit.ts";
import { api, Icon, Modal, Segment, type Workspace } from "./shared.tsx";
import { beijingDate } from "@aihot/contracts/time";
import { InquiryMenu, inquiryStates, investigating } from "./inquiry.tsx";
import { AISettings } from "./ai-settings.tsx";
import "./products.css";

export function saveProduct(w: Workspace, p: Product) {
  if (p.cardId) {
    w.show({ type: "card", id: p.cardId });
    return;
  }
  const alternative = p.alternatives
    .slice(0, 3)
    .map((o) => o.name)
    .join("、");
  w.show({
    type: "edit",
    product: { key: p.key, fingerprint: p.fingerprint, single: p.single },
    group: p.title,
    ids: [...p.ids, ...p.counterIds],
    draft: {
      title: p.title,
      why: p.why,
      ids: p.ids,
      threads: p.threads,
      people: p.people,
      counterIds: p.counterIds,
      draft: {
        buyer: "假设：" + p.buyer,
        problem: p.job,
        alternative: alternative ? "待核对：" + alternative : "",
        gap: p.edge,
        channel: "待验证：" + p.channel,
        nextStep: p.experiment,
        stopRule: p.stop,
      },
    },
  });
}

function Feedback({ p, w }: { p: Product; w: Workspace }) {
  const [open, show] = useState(false),
    [busy, wait] = useState(false),
    [error, fail] = useState("");
  async function set(reason: FeedbackReason | null) {
    if (busy) return;
    wait(true);
    fail("");
    try {
      await api("products/" + p.key + "/settings", {
        version: p.version,
        fingerprint: p.fingerprint,
        feedback: reason,
      });
      await w.refresh();
      show(false);
      w.toast(
        !reason ? "已撤销偏好" : reason === "dismiss" ? "已移到「已排除」，可以恢复" : "已记录偏好，不影响证据分",
      );
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <button className="text vote" onClick={() => show(true)} aria-label={"反馈：" + p.title}>
        {p.feedback ? feedbackLabels[p.feedback] : "反馈"}
      </button>
      {open && (
        <Modal title="这个方向适合你吗？" close={() => show(false)}>
          <h2 className="large">{p.title}</h2>
          <p className="muted">只影响同等证据下的排序。「不感兴趣」会隐藏推荐，不会删除原文。</p>
          <div className="vote-list">
            {(Object.keys(feedbackLabels) as FeedbackReason[]).map((r) => (
              <button
                key={r}
                disabled={busy}
                className={"btn " + (p.feedback === r ? "primary" : "")}
                aria-pressed={p.feedback === r}
                onClick={() => void set(r)}
              >
                {feedbackLabels[r]}
              </button>
            ))}
          </div>
          {p.feedback && (
            <button className="text" disabled={busy} onClick={() => void set(null)}>
              撤销偏好
            </button>
          )}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
        </Modal>
      )}
    </>
  );
}

function DemandStatus({ w }: { w: Workspace }) {
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [settings, show] = useState(false);
  const ai = w.d.business?.ai;
  const cloud = ai?.provider === "openai";
  const d = w.d.business?.demand;
  if (!d) return null;
  const offline =
    w.d.workerOk === false ||
    d.state === "unavailable" ||
    (cloud && (!ai.keyReady || ai.unknown > 0 || ai.used >= ai.dailyLimit));
  const active = d.state === "queued" || d.state === "running";
  const label =
    w.d.workerOk === false
      ? "后台离线"
      : {
          idle: "",
          queued: "已排队",
          running: "分析中",
          failed: "分析未完成",
          unavailable: "模型不可用",
        }[d.state];
  async function submit() {
    if (busy) return;
    wait(true);
    let submitted = false;
    try {
      if (!error) {
        const { count } = await api<{ count: number }>("demand", { action: "start", aiVersion: ai?.version });
        submitted = true;
        w.toast(count ? count + " 条已提交初筛" : "暂无可分析的新原文");
      }
      await w.refresh();
      fail("");
    } catch (e) {
      fail((submitted ? "已提交，刷新失败。" : "") + (e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <div className="demand-line">
      <details className="deeper demand-progress">
        <summary>
          <span role="status">
            AI 初筛 · 已分析 {d.analyzed} / {d.eligible} 条{label && " · " + label}
          </span>
        </summary>
        <div className="line">
          <p className="muted">
            {d.found ? (
              <button className="text" onClick={() => w.go("pool", "demand")}>
                查看 {d.found} 条疑似痛点原文
              </button>
            ) : (
              "暂无疑似痛点。"
            )}{" "}
            AI 初判不代表买家人数。{d.failed > 0 && d.failed + " 条分析失败。"}
            {d.note}
          </p>
          {error ? (
            <button className="text" disabled={busy} onClick={submit}>
              刷新状态
            </button>
          ) : (
            !offline &&
            !active &&
            (d.analyzed < d.eligible || d.failed > 0) && (
              <button className="btn" disabled={busy} onClick={submit}>
                {busy ? "正在提交…" : d.state === "failed" ? "重试分析" : "分析下一批"}
              </button>
            )
          )}
        </div>
        {cloud ? (
          <small>
            新任务使用 <code>{ai.model}</code>，发送脱敏短摘至 <code>{ai.baseUrl}</code>，可能产生 API 费用。
            {ai.unknown
              ? "请求待核实，接口已暂停。"
              : !ai.keyReady
                ? "缺少密钥。"
                : ai.used >= ai.dailyLimit
                  ? "已达 24 小时请求上限。"
                  : ""}
          </small>
        ) : (
          <small>新任务使用本机 Qwen，每批最多 36 条，不联网。</small>
        )}
        {error && (
          <p role="alert" className="error">
            {error} 请先刷新核对，不会自动重发。
          </p>
        )}
      </details>
      {ai && (
        <button className="text" aria-haspopup="dialog" onClick={() => show(true)}>
          AI 设置 · {cloud ? "兼容接口" : "本机"}
        </button>
      )}
      {ai && settings && <AISettings w={w} close={() => show(false)} />}
    </div>
  );
}

export function ProductBoard({ w, figure, view }: { w: Workspace; figure: ReactNode; view: string }) {
  const b = w.d.business!;
  const filter = view === "pending" || view === "all" || view === "excluded" ? view : "today";
  const selected = b.picks.flatMap((k) => b.products.find((p) => p.key === k) ?? []);
  const excluded = (p: Product) => p.feedback === "dismiss" || p.assessment.blocked;
  const hidden = b.products.filter(excluded);
  const openQuestions = b.products.filter((p) => p.single && !excluded(p) && !p.cardId);
  const rows =
    filter === "today"
      ? selected
      : filter === "pending"
        ? openQuestions
        : filter === "all"
          ? b.products.filter((p) => !excluded(p))
          : hidden;
  const open = (p: Product) => w.go("radar", "product:" + p.key);
  const [first, ...others] = rows;
  const actions = (p: Product, feature = false) => (
    <div className="line business-actions">
      <button className={feature ? "btn primary" : "text"} onClick={() => open(p)}>
        查看方案 <Icon name="right" size={14} />
      </button>
      {p.feedback !== "dismiss" && !p.assessment.blocked && (
        <button className="text" onClick={() => saveProduct(w, p)}>
          {p.cardId ? "查看已存机会" : "加入机会库"}
        </button>
      )}
      <Feedback w={w} p={p} />
    </div>
  );
  const signal = (p: Product) =>
    p.single
      ? "独立痛点证据不足"
      : p.assessment.level >= 2
        ? "有归属本卡的已核付费线索"
        : p.objections.length
          ? "有已核反证，先不开发"
          : p.serviceOnly
            ? "有人想付费找人处理，工具付费未知"
            : p.recurring.length && !p.paymentHints.length
              ? "提到重复操作 · 付费意愿未知"
              : p.paymentHints.length
                ? "有 " + p.paymentHints.length + " 条付费说法待核实"
                : "付费意愿未知";
  const ready = w.d.cards.filter((c) => c.recommended);
  const due = w.d.cards.filter(
    (c) => !["paused", "dropped"].includes(c.decision) && c.reviewOn && c.reviewOn <= beijingDate(w.d.generatedAt),
  );
  return (
    <>
      <div className="line product-switch">
        <Segment
          active={filter}
          onChange={(view) => w.go("radar", view === "today" ? "" : view)}
          items={{
            today: "今日优先",
            pending: "待补证 " + openQuestions.length,
            all: "全部方向",
            excluded: "已排除" + (hidden.length ? " " + hidden.length : ""),
          }}
        />
        <InquiryMenu w={w} />
        {ready.length > 0 && (
          <button className="text" onClick={() => w.go("cards", "recommended")}>
            机会库 · {ready.length} 项有新依据
          </button>
        )}
        {due.length > 0 && (
          <button className="text" onClick={() => w.go("cards", "due")}>
            机会库 · {due.length} 项待复查 <Icon name="right" size={14} />
          </button>
        )}
      </div>
      {(filter === "today" || filter === "pending") && <DemandStatus w={w} />}
      {filter === "pending" && first && (
        <p className="muted">这里还缺独立案例。先核对原文，再决定是否继续追踪，不建议现在就开发。</p>
      )}
      {filter === "today" && first && (
        <section className="hero business-hero" aria-label="优先验证的产品">
          <div className="hero-copy">
            <div className="hero-caption">
              <span className="spark" />
              01 / {String(rows.length).padStart(2, "0")}　{first.domain} · {first.demand?.generated && "AI 发现 · "}
              {first.oldPost ? first.oldPost.slice(0, 4) + " 年旧帖" : "产品假设"}
            </div>
            <h2>{first.title}</h2>
            <p>{first.promise}</p>
            <p className="business-proof">
              {first.threads} 个讨论 · {first.people} 个作者标识 · {signal(first)}
            </p>
            <p className="check-next">
              {first.inquiry ? (
                <button className="text" onClick={() => w.go("radar", "product:" + first.key + "/inquiry")}>
                  {investigating(first) ? "调查进度" : "调查报告"} <Icon name="right" size={14} />
                </button>
              ) : (
                <strong>先验证</strong>
              )}
              {first.inquiry?.verdict || first.experiment}
            </p>
            {actions(first, true)}
          </div>
          {figure}
        </section>
      )}
      {!first && (
        <div className="panel empty">
          <h2>
            {filter === "excluded"
              ? "还没有排除的方向"
              : filter === "pending"
                ? "暂无待补证方向"
                : "没有合适的新产品假设"}
          </h2>
          <p>
            {filter === "today"
              ? "已保存的方向仍在机会库。证据不足先补证，不为凑数推荐。"
              : filter === "excluded"
                ? "主动排除的方向可在这里恢复。"
                : filter === "pending"
                  ? "单条高价值线索和缺少独立案例的产品都会出现在这里。"
                  : "先添加公开信源或导入获准材料。"}
          </p>
          {filter !== "excluded" && (
            <button className="text" onClick={() => w.go("sources", "catalog")}>
              添加信源
            </button>
          )}
        </div>
      )}
      <div className="pick-grid product-grid">
        {(filter === "today" ? others : rows).map((p, i) => (
          <article className="panel pick" key={p.key}>
            <div className="pick-meta">
              <span>
                {filter === "today"
                  ? String(i + 2).padStart(2, "0")
                  : p.assessment.blocked
                    ? "风险否决"
                    : p.feedback === "dismiss"
                      ? "已隐藏"
                      : p.cardId
                        ? "已保存"
                        : p.single
                          ? "补证"
                          : "待验证"}
              </span>
              {p.demand?.generated ? "AI 发现 · " : p.novel && !p.oldPost ? "新领域 · " : ""}
              {p.oldPost && p.oldPost.slice(0, 4) + " 年旧帖 · "}
              {p.domain} · {p.threads} 个讨论
            </div>
            <h3>{p.title}</h3>
            <p>{p.promise}</p>
            <small>
              {signal(p)}
              {p.inquiry
                ? " · 自主调查：" + inquiryStates[p.inquiry.state]
                : p.alternatives.length > 0
                  ? " · " + p.alternatives.length + " 项替代对照"
                  : ""}
            </small>
            {actions(p)}
          </article>
        ))}
      </div>
      {filter === "today" && !first && openQuestions.length > 0 && (
        <button className="text" onClick={() => w.go("radar", "pending")}>
          查看 {openQuestions.length} 项待补证方向 <Icon name="right" size={14} />
        </button>
      )}
      {filter === "excluded" && hidden.length > 0 && (
        <p className="tip">隐藏的方向可在「反馈」里撤销偏好；风险否决可在方案的「评估」里解除。</p>
      )}
      <div className="line explore-strip">
        <span>广域探索 · {b.exploratory} 条任务线索</span>
        <button className="text" onClick={() => w.go("pool", "explore")}>
          看原始讨论 <Icon name="right" size={14} />
        </button>
        <span className="spacer" />
        {!b.demand && <small>{b.modelReady ? "AI 模型已就绪" : "当前仅用规则，模型不可用"}</small>}
      </div>
    </>
  );
}
