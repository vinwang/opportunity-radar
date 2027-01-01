import { type Dashboard, type Evidence } from "../types.ts";
import type { Product } from "../product.ts";
import { researchLocal, type ResearchInput, type ResearchResult } from "./local-research.ts";
import { dashboard, type Db } from "./store.ts";
import { enqueueStudy, checkReferences, getProduct } from "./product-state.ts";
import { cloudStudy } from "./ai.ts";
import { signature } from "./product-engine.ts";
import { Problem } from "./schema.ts";
import { repeatedFormatLoss } from "./frontier.ts";
import { publicExcerpt } from "./demand.ts";

export function snippet(e: Evidence) {
  if (!e.resolved && e.kind !== "pain" && e.kind !== "counter" && !e.demand?.object && !repeatedFormatLoss(e))
    return "";
  return publicExcerpt(e);
}
export function researchInput(d: Dashboard, p: Product): ResearchInput {
  const rows = new Map(d.evidence.map((e) => [e.id, e]));
  const authors = new Set<string>();
  const examples: ResearchInput["examples"] = [];
  const counter = p.counterIds
    .map((id) => rows.get(id))
    .find((e) => e && (e.resolved || e.kind === "counter") && snippet(e).length >= 12);
  const limit = counter ? 3 : 4;
  // 单批受短摘数量限制，更新时优先核对新加入的可用原文，不让旧的前四条常驻。
  const ids = p.ids.length > limit ? p.ids.toSorted((a, b) => b - a) : p.ids;
  for (const id of ids) {
    const e = rows.get(id);
    if (
      !e ||
      e.resolved ||
      (e.kind !== "pain" && !p.demand?.generated && !(p.novel && repeatedFormatLoss(e))) ||
      (!e.confirmed && /\blocal test\b|本地测试/i.test(e.text)) ||
      (e.authorKey && authors.has(e.authorKey))
    )
      continue;
    const text = snippet(e);
    if (text.length < 12) continue;
    examples.push({ id: e.id, text });
    if (e.authorKey) authors.add(e.authorKey);
    if (examples.length >= limit) break;
  }
  if (!examples.length) throw new Problem("没有可安全送入模型的公开痛点短摘，请先核对证据。");
  if (counter) examples.push({ id: counter.id, text: snippet(counter), counter: true });
  const task = p.novel
    ? p.tasks
        .map((t) => t.title)
        .join(" / ")
        .slice(0, 180)
    : p.title;
  return { task, buyer: "", proposal: p.mvp.slice(0, 120), examples };
}

export async function recoverStudies(db: Db) {
  await db`update radar.product_research set state='failed',result=null,note='上次本机研究中断，需要手动重新核对。',finished_at=now() where state='running'`;
}

// 仅在一轮真实采集之后为新方向做有限对照。单人工作区至多五项，手工请求不受自动排序替代。
export async function queueTopStudies(db: Db) {
  const d = await dashboard(db, false);
  const b = d.business;
  if (!b?.modelReady) return 0;
  let count = 0;
  for (const key of b.picks) {
    const p = getProduct(b, key);
    if (p.analysis.state !== "idle" || p.single) continue;
    try {
      const input = researchInput(d, p);
      if (await enqueueStudy(db, d, p, input)) count++;
    } catch (e) {
      if (!(e instanceof Problem)) throw e;
    }
  }
  return count;
}

export async function runStudy(db: Db, signal: AbortSignal, infer: typeof researchLocal = researchLocal) {
  if (signal.aborted) return false;
  const [job] = await db`update radar.product_research set state='running',note='正在核对已脱敏的原文'
    where product_key=(select product_key from radar.product_research where state='queued'
      order by requested_at for update skip locked limit 1)
    returning product_key,evidence_revisions,model,requested_at::text as stamp`;
  if (!job) return false;
  try {
    const d = await dashboard(db, false);
    const p = getProduct(d.business, job.productKey, signature(job.productKey, job.evidenceRevisions));
    if (p.feedback === "dismiss" || p.assessment.blocked || job.model !== d.business?.modelName)
      throw new Problem("方向已被排除或模型版本变更，未运行");
    const input = researchInput(d, p);
    const ai = d.business!.ai!;
    const result: ResearchResult =
      ai.provider === "openai" ? await cloudStudy(db, ai, input, signal) : await infer(input, signal);
    if (
      !result.refs.length ||
      !input.examples.some((e) => e.id === result.refs[0] && !e.counter) ||
      !result.refs.every((id) => input.examples.some((e) => e.id === id))
    )
      throw new Problem("研究引用无效");
    if (signal.aborted) throw new Problem("本机研究中断");
    await db.begin(async (tx) => {
      await checkReferences(tx, p, d);
      const [rejected] = await tx`select 1 from radar.product_settings where product_key=${p.key} and
        (reason='dismiss' or cardinality(risks)>0) for share`;
      if (rejected) throw new Problem("此方向已排除，不保存本次研究");
      const counter = input.examples.some((e) => e.counter);
      const written = await tx`update radar.product_research set state='ready',result=${tx.json(result)},
        note=${job.model + " 对照 " + input.examples.length + " 条脱敏短摘" + (counter ? "（含 1 条候选反证）" : "（未纳入单列反证）") + "。未调查外部网站，请回查原文。"},finished_at=now()
        where product_key=${p.key} and requested_at::text=${job.stamp}::text and state='running'`;
      if (written.count !== 1) throw new Problem("任务已变化，未覆盖新结果");
    });
  } catch (e) {
    const note =
      e instanceof Problem
        ? e.message
        : e instanceof Error && /^(?:本机|请先移除)/.test(e.message) && e.message.length < 90
          ? e.message
          : "证据变化或模型未通过检查，未保留输出";
    await db`update radar.product_research set state='failed',result=null,note=${note},finished_at=now()
      where product_key=${job.productKey} and requested_at::text=${job.stamp}::text and state='running'`;
  }
  return true;
}
