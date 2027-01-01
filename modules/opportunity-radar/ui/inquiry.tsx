import { useState } from "react";
import type { Inquiry } from "../inquiry.ts";
import type { Product } from "../product.ts";
import { api, Icon, Modal, type Workspace } from "./shared.tsx";

export const inquiryStates = {
  queued: "排队中",
  running: "调查中",
  done: "已完成",
  partial: "部分完成",
  failed: "调查失败",
  stopped: "已停止",
} satisfies Record<Inquiry["state"], string>;

export function investigating(p: Product) {
  return p.inquiry?.state === "queued" || p.inquiry?.state === "running";
}

export function InquiryControls({ w, product }: { w: Workspace; product?: Product }) {
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const b = w.d.business!;
  const active = (product ? [product] : b.products).filter(investigating);
  const stop = active.length > 0;
  const state = product?.inquiry?.state;
  const count = b.investigate?.length ?? 0;
  if (!stop && product && !product.inquiryEligible)
    return <p className="muted">暂无安全的公开检索词，或方向已暂停、放弃或排除。请先核对原文和机会状态。</p>;
  if (!stop && b.inquirySlots === 0)
    return <p className="muted">24 小时调查名额或搜索余额不足，稍后刷新再查。已有报告仍可查看。</p>;
  if (!stop && !product && count === 0 && !error) return null;
  const label = stop
    ? product
      ? "停止调查"
      : "停止 " + active.length + " 项调查"
    : !product
      ? "调查 " + count + " 个方向"
      : !state
        ? "开始调查"
        : state === "failed"
          ? "重试调查"
          : "继续调查";

  async function submit(refreshOnly: boolean) {
    if (busy) return;
    wait(true);
    let submitted = false;
    try {
      if (!refreshOnly) {
        const body = stop
          ? { action: "stop", keys: active.map((p) => p.key) }
          : product
            ? { action: "start", keys: [product.key], fingerprint: product.fingerprint }
            : { action: "start" };
        const { count } = await api<{ count: number }>(
          "inquiries",
          stop ? body : { ...body, aiVersion: b.ai?.version },
        );
        submitted = true;
        w.toast(count ? count + (stop ? " 项已请求停止" : " 项调查已提交") : "当前没有可处理的调查");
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
    <div className="inquiry-controls">
      <p>
        {stop
          ? "停止后不再发起新查询。已预留或发出的请求无法撤回。"
          : "用通用词搜索 Hacker News 和 GitHub。每项最多 4 次免费搜索，24 小时内最多 8 项、24 次搜索，不自动订阅。"}
        {!stop && b.ai?.provider === "openai" && (
          <>
            选词会将候选词发送至 <code>{b.ai.baseUrl}</code>，可能产生 API 费用。
          </>
        )}
      </p>
      <div className="line">
        {!error && (
          <button
            className={stop ? "btn" : "btn primary"}
            disabled={busy || (!stop && w.d.workerOk === false)}
            onClick={() => void submit(false)}
          >
            {busy ? "处理中…" : label}
          </button>
        )}
        {(stop || error) && (
          <button className="text" disabled={busy} onClick={() => void submit(true)}>
            刷新状态
          </button>
        )}
      </div>
      {w.d.workerOk === false && <p role="alert">后台进程已离线，请先重启本机雷达。</p>}
      {error && (
        <p role="alert" className="error">
          {error} 请刷新核对，不会自动重发。
        </p>
      )}
    </div>
  );
}

export function InquiryMenu({ w }: { w: Workspace }) {
  const [open, show] = useState(false);
  const b = w.d.business!;
  const suggested = (b.investigate ?? []).flatMap((k) => b.products.find((p) => p.key === k) ?? []);
  const active = b.products.filter(investigating);
  const shown = active.length ? active : suggested;
  const reports = b.products
    .filter((p) => p.inquiry && !shown.includes(p))
    .sort((a, b) => b.inquiry!.updated.localeCompare(a.inquiry!.updated));
  const count = active.length
    ? active.length + " 项进行中"
    : reports.length
      ? reports.length + " 项报告"
      : suggested.length
        ? "建议查 " + suggested.length + " 项"
        : "";
  const row = (p: Product) => (
    <button className="inquiry-row" key={p.key} onClick={() => w.go("radar", "product:" + p.key + "/inquiry")}>
      <span className="grow">
        <strong>{p.title}</strong>
        <small>
          {p.novel ? "新领域 · " : ""}
          {p.domain}
          {p.single ? " · 待补证" : ""}
        </small>
        <span>{p.inquiry?.verdict || p.inquiry?.note || p.finding}</span>
        {p.inquiry?.next && <small>{p.inquiry.next}</small>}
      </span>
      {p.inquiry && <small>{inquiryStates[p.inquiry.state]}</small>}
      <Icon name="right" size={16} />
    </button>
  );
  return (
    <>
      <button className="btn inquiry-entry" aria-haspopup="dialog" onClick={() => show(true)}>
        <Icon name="search" size={16} />
        自主调查{count && " · " + count}
      </button>
      {open && (
        <Modal title="自主调查" close={() => show(false)}>
          <p className="muted">查找其他人的相似经历、付费说法和现成替代。选一个方向查看报告或单独调查。</p>
          {active.length > 0 && <p role="status">{active.length} 项正在处理，关闭窗口不会中断调查。</p>}
          {active.length > 0 && (
            <>
              {shown.map(row)}
              <InquiryControls w={w} />
            </>
          )}
          {reports.length > 0 && (
            <>
              <h3>调查记录</h3>
              {reports.slice(0, 3).map(row)}
              {reports.length > 3 && (
                <details>
                  <summary>其他 {reports.length - 3} 项记录</summary>
                  {reports.slice(3).map(row)}
                </details>
              )}
            </>
          )}
          {!active.length && suggested.length > 0 && (
            <>
              <h3>建议优先补查</h3>
              {suggested.map(row)}
              <InquiryControls w={w} />
            </>
          )}
          {!!b.money?.length && (
            <details>
              <summary>付费说法 · {b.money.length} 条，不等于订单</summary>
              {b.money.map((m) => {
                const e = w.d.evidence.find((item) => item.id === m.id);
                if (!e) return null;
                return (
                  <button
                    className="inquiry-row"
                    key={m.id}
                    onClick={() => {
                      show(false);
                      w.show({ type: "review", id: m.id });
                    }}
                  >
                    <span className="grow">
                      <strong>
                        #{m.id} · {m.label}
                      </strong>
                      <small>{e.sourceName}</small>
                      <span>{m.why}</span>
                    </span>
                    <Icon name="right" size={16} />
                  </button>
                );
              })}
            </details>
          )}
          {!active.length && b.inquirySlots === 0 && <InquiryControls w={w} />}
          {!active.length && b.inquirySlots !== 0 && !suggested.length && !reports.length && (
            <p>暂无建议。可在「查看方案」中选择「调查」，或先补充公开资料。</p>
          )}
        </Modal>
      )}
    </>
  );
}
