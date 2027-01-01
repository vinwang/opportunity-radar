import type { Business, Product } from "../product.ts";
import type { Dashboard } from "../types.ts";
import type { Inquiry } from "../inquiry.ts";
import type { Tx } from "./store.ts";
import { conclude, searchTexts, termsFor } from "./inquiry-logic.ts";
import { alias } from "./schema.ts";

// 给队列中每项留足最多四次请求；已预留的调用不重复扣除。
export async function inquirySlots(tx: Tx) {
  const [r] = await tx`select count(*) filter(where requested_at>now()-interval '24 hours')::int as jobs,
    coalesce(sum(4-coalesce((report->>'requests')::int,0)) filter(where state in ('running','queued')),0)::int
      + (select count(*)::int from radar.inquiry_calls where created_at>now()-interval '24 hours') as calls
    from radar.inquiries where requested_at>now()-interval '24 hours' or state in ('running','queued')`;
  return Math.max(0, Math.min(8 - r.jobs, Math.floor((24 - r.calls) / 4)));
}

export function eligible(p: Product, d: Pick<Dashboard, "cards" | "evidence">) {
  if (
    p.feedback === "dismiss" ||
    p.assessment.blocked ||
    d.cards.some((c) => c.id === p.cardId && ["paused", "dropped"].includes(c.decision))
  )
    return false;
  return termsFor(p, searchTexts(p, d.evidence), []).length > 0;
}
type Row = { productKey: string; fingerprint: string; state: Inquiry["state"]; report: Inquiry; updatedAt: Date };

export async function attachInquiries(tx: Tx, b: Business, d: Pick<Dashboard, "cards" | "evidence">) {
  const rows = await tx<Row[]>`select product_key,fingerprint,state,report,updated_at from (
    select *, row_number() over(partition by product_key order by id desc) seq,
       row_number() over(partition by product_key,(state in ('done','partial')) order by id desc) complete_seq
    from radar.inquiries where updated_at>now()-interval '30 days'
  ) recent where seq=1 or (complete_seq=1 and state in ('done','partial')) order by id desc`;
  const visible = new Map(d.evidence.map((e) => [e.id, e]));
  const tracked = new Set(d.evidence.map((e) => e.platform + ":" + e.externalId));
  const refs = rows.flatMap((r) => r.report.leads?.flatMap((l) => (l.externalId ? [l.externalId] : [])) ?? []);
  const hidden = refs.length
    ? await tx`select platform,external_id from radar.evidence where external_id=any(${refs}::text[])`
    : [];
  const invalid = new Set(hidden.map((e) => e.platform + ":" + e.externalId).filter((k) => !tracked.has(k)));
  for (const p of b.products) {
    p.inquiryEligible = eligible(p, d);
    // 同一原文改变了调查目标时，不沿用旧检索口径的报告。
    const relevant = (r: Row) =>
      r.productKey === p.key &&
      (r.report.targetId
        ? r.report.targetId === alias(p.search)
        : !p.key.startsWith("mine-") || !r.report.terms?.length || r.report.terms[0] === p.search);
    const row = rows.find(relevant);
    if (
      !row ||
      row.fingerprint !== p.fingerprint ||
      !p.inquiryEligible ||
      row.report.leads.some((l) => l.externalId && invalid.has(l.platform + ":" + l.externalId))
    )
      continue;
    p.inquiry = { ...row.report, state: row.state, updated: row.updatedAt.toISOString() };
    const prior = rows.find((r) => r !== row && relevant(r) && r.fingerprint === p.fingerprint);
    if (prior && !prior.report.leads.some((l) => l.externalId && invalid.has(l.platform + ":" + l.externalId)))
      p.priorInquiry = { ...prior.report, state: prior.state, updated: prior.updatedAt.toISOString() };
    if (row.state === "done" || row.state === "partial") conclude(p.inquiry, p);
    if (p.priorInquiry) conclude(p.priorInquiry, p);
    if (row.state === "running" || row.state === "queued") continue;
    if (row.state === "stopped") p.inquiry.note = "已停止，保留完成的核查，不再派发。";
    if (p.inquiry.leads.some((l) => l.evidenceId && !visible.has(l.evidenceId))) delete p.inquiry;
  }
  // 每轮留出陌生方向；同一个领域只取一项，优先用户关注和从未调查的任务。
  const choices = b.products
    .filter((p) => !p.cardId && p.inquiryEligible && !["queued", "running", "stopped"].includes(p.inquiry?.state ?? ""))
    .sort(
      (a, b) =>
        Number(b.feedback === "like") - Number(a.feedback === "like") ||
        Number(!!a.inquiry) - Number(!!b.inquiry) ||
        Number(!a.novel) - Number(!b.novel) ||
        Number(a.feedback != null) - Number(b.feedback != null) ||
        (a.inquiry?.updated ?? "").localeCompare(b.inquiry?.updated ?? ""),
    );
  const chosen: Product[] = [];
  const add = (p?: Product) => {
    if (p && chosen.length < 3 && !chosen.some((c) => c.domain === p.domain)) chosen.push(p);
  };
  add(choices.find((p) => p.novel && p.recurring.length > 0 && !p.inquiry) ?? choices.find((p) => p.novel));
  add(choices.find((p) => !p.novel && b.picks.includes(p.key)));
  const unfamiliar = choices.filter(
    (p) =>
      p.key.startsWith("mine-") &&
      p.ids.some((i) => visible.get(i)?.platform === "network") &&
      !p.anonymous &&
      !p.inquiry,
  );
  add(
    unfamiliar.find(
      (p) =>
        p.ids.some((i) =>
          /\b(?:repeat|every|recurring|weekly|monthly|ongoing|often)\b/i.test(visible.get(i)?.text ?? ""),
        ) && !p.oldPost,
    ) ?? unfamiliar[0],
  );
  for (const p of choices) add(p);
  b.inquirySlots = await inquirySlots(tx);
  b.investigate = chosen.slice(0, b.inquirySlots).map((p) => p.key);
}
