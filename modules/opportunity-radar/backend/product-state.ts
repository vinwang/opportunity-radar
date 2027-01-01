import { z } from "zod";
import type { Business, Product } from "../product.ts";
import { feedbackLabels, productWeights, riskLabels, type Evaluation, type FeedbackReason } from "../product-fit.ts";
import { checkAI } from "./ai.ts";
import { Problem } from "./schema.ts";
import { availableEvidence, type Db, type Tx } from "./store.ts";
import { lockOpportunityMutations } from "./card-followup.ts";
import { evidenceVersions } from "./product-engine.ts";
import type { Dashboard } from "../types.ts";
import type { ResearchInput } from "./local-research.ts";

export const productKey = z.string().regex(/^[a-z][a-z0-9-]{1,62}$/);
export const fingerprint = z.string().regex(/^[a-f0-9]{24}$/);
const rating = z.union([z.literal(0), z.literal(0.5), z.literal(1)]);
const evaluationSchema = z.strictObject({
  ratings: z.strictObject(Object.fromEntries(Object.keys(productWeights).map((k) => [k, rating.optional()]))),
  risks: z
    .array(z.enum(Object.keys(riskLabels) as [keyof typeof riskLabels, ...(keyof typeof riskLabels)[]]))
    .max(7)
    .transform((v) => [...new Set(v)]),
});
export const settingsSchema = z
  .strictObject({
    version: z.int().nonnegative(),
    fingerprint,
    evaluation: evaluationSchema.optional(),
    feedback: z
      .enum(Object.keys(feedbackLabels) as [FeedbackReason, ...FeedbackReason[]])
      .nullable()
      .optional(),
  })
  .refine((v) => v.feedback !== undefined || v.evaluation !== undefined, "请提交一项判断");
const stale = () => new Problem("产品依据或判断已变更，请刷新后重新核对", 409);

export function getProduct(business: Business | undefined, key: string, stamp?: string) {
  const p = business?.products.find((p) => p.key === key);
  if (!p || (stamp !== undefined && p.fingerprint !== stamp)) throw stale();
  return p;
}

export async function updateSettings(db: Db, p: Product, body: unknown, d: Dashboard) {
  const input = settingsSchema.parse(body);
  if (input.version !== p.version || input.fingerprint !== p.fingerprint) throw stale();
  const reason = input.feedback === undefined ? p.feedback : input.feedback;
  const value: Evaluation = input.evaluation ?? p.evaluation;
  // 新增也做版本检查：两个页面同时首次写入只能有一个成功。
  return db.begin(async (tx) => {
    await lockOpportunityMutations(tx);
    await checkReferences(tx, p, d);
    const [row] =
      input.version === 0
        ? await tx`insert into radar.product_settings(product_key,domain,reason,ratings,risks)
      values(${p.key},${p.domain},${reason},${db.json(value.ratings)},${value.risks})
      on conflict do nothing returning version`
        : await tx`update radar.product_settings set domain=${p.domain},reason=${reason},ratings=${db.json(value.ratings)},
      risks=${value.risks},version=version+1,updated_at=now()
      where product_key=${p.key} and version=${input.version} returning version`;
    if (!row) throw stale();
    return { version: row.version };
  });
}

// 锁内再次核对来源，避免预览后编辑或撤回仍写入旧引用。
export async function checkReferences(tx: Tx, p: Product, d: Dashboard) {
  const required = evidenceVersions(p, new Map(d.evidence.map((e) => [e.id, e])));
  const ids = Object.keys(required).map(Number);
  const rows =
    await tx`select e.id,e.revision from radar.evidence e where e.id=any(${ids}::int[]) and ${availableEvidence(tx)}
    and exists(select 1 from radar.origins o join radar.sources s on s.id=o.source_id where o.evidence_id=e.id
      and (s.kind='manual' and e.manual or s.kind<>'manual' and not s.quarantined)) order by e.id for share`;
  if (rows.length !== ids.length || rows.some((r) => required[r.id] !== r.revision)) throw stale();
  return required;
}
export async function enqueueStudy(db: Db, d: Dashboard, p: Product, automatic?: ResearchInput, expected?: number) {
  if (!d.business?.modelReady) throw new Problem("所选模型未就绪，请检查 AI 设置与额度", 503);
  const model = d.business.modelName;
  if (p.assessment.blocked || p.feedback === "dismiss") throw new Problem("此方向已排除。请先恢复，再申请研究。");
  return db.begin(async (tx) => {
    await checkAI(tx, automatic ? d.business?.ai?.version : expected);
    if (d.business?.ai?.provider === "openai" && !automatic && d.business.ai.version !== expected) throw stale();
    const revisions = await checkReferences(tx, p, d);
    // 新材料在本轮就对照；只有原编号的编辑才保留一天的自动重跑间隔。
    const [accepted] = await tx`insert into radar.product_research as r(product_key,evidence_revisions,state,model)
      values(${p.key},${tx.json(revisions)},'queued',${model})
      on conflict(product_key) do update set state='queued',evidence_revisions=excluded.evidence_revisions,
        result=null,note='',model=excluded.model,requested_at=clock_timestamp(),finished_at=null
      where r.state not in ('queued','running') and
        (not ${!!automatic} or r.model<>excluded.model
          or not (r.evidence_revisions ?& ${automatic?.examples.map((e) => String(e.id)) ?? []}::text[])
          or (r.evidence_revisions<>excluded.evidence_revisions and r.requested_at < now()-interval '1 day'))
      returning product_key`;
    if (!accepted && !automatic) throw new Problem("此方向正在研究，请等待结果", 409);
    return !!accepted;
  });
}
