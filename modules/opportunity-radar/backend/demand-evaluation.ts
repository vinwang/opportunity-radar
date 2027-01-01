import { createHash } from "node:crypto";
import { z } from "zod";
import { classify } from "./judge.ts";
import { demandOptions, demandText, interpret } from "./demand.ts";
import { checkedVotes, demandInput } from "./local-research.ts";
import type { Evidence } from "../types.ts";

const caseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9_-]{1,100}$/),
  title: z.string().max(500),
  text: z.string().min(1).max(12000),
  label: z.boolean().nullable(),
  reason: z.string().min(1).max(1000),
  type: z.enum(["post", "comment"]).default("post"),
  platform: z.string().min(1).max(40).default("hn"),
  resolved: z.boolean().default(false),
  supplyLocked: z.boolean().default(false),
  manual: z.boolean().default(false),
  sourceRef: z.string().min(1).max(500).optional(),
  revision: z.string().min(1).max(100).optional(),
});
export const datasetSchema = z.strictObject({
  version: z.string().min(1).max(100),
  provenance: z.enum(["synthetic", "human"]),
  description: z.string().min(1).max(1000),
  cases: z.array(caseSchema).min(1).max(5000),
}).superRefine((d, ctx) => {
  if (new Set(d.cases.map((s) => s.id)).size !== d.cases.length)
    ctx.addIssue({ code: "custom", message: "样本 ID 必须唯一" });
  if (d.provenance === "human" && d.cases.some((s) => !s.sourceRef || !s.revision))
    ctx.addIssue({ code: "custom", message: "实际人工样本须给出可核对出处和冻结修订标识；保证有权处理，不必在线访问" });
});
type Dataset = z.infer<typeof datasetSchema>;

const voteSchema = z.strictObject({
  kind: z.enum(["repeat", "pain", "solved", "supply", "other"]),
  action: z.enum(["verify", "transfer", "prepare", "find", "track", "restore", "other"]),
  object: z.int().nonnegative().nullable(),
});
const outputSchema = z.strictObject({
  datasetHash: z.string().regex(/^[a-f0-9]{64}$/),
  modelVersion: z.string().trim().min(1).max(300),
  provenance: z.enum(["exported", "synthetic"]),
  outputs: z.array(z.discriminatedUnion("state", [
    z.strictObject({ id: z.string(), inputHash: z.string(), state: z.literal("ready"), vote: voteSchema }),
    z.strictObject({ id: z.string(), inputHash: z.string(), state: z.enum(["failed", "skipped"]) }),
  ])).max(5000),
});
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function preparation(dataset: Dataset) {
  return dataset.cases.map((row, i) => {
    const supply = row.supplyLocked || (row.platform === "producthunt" && row.type === "post");
    const baseline = supply ? { kind: "supply" as const, level: 0 as const, cost: false, reason: "仅供给" } :
      classify(row.type === "comment" ? "" : row.title, row.text, row.resolved);
    const evidence: Evidence = {
      ...baseline, id: i + 1, sourceId: 0, platform: row.platform, externalId: row.id, threadId: row.id,
      type: row.type, url: "", title: row.title, text: row.text, authorKey: null, publishedAt: null,
      discoveredAt: "", updatedAt: null, seenAt: "", withdrawn: false, resolved: row.resolved, historical: true,
      revision: 1, confirmed: false, proofFor: null, sourceName: "offline", manual: row.manual, supplyLocked: supply, group: null,
    };
    const text = demandText(evidence);
    const input = text ? demandInput([{ text, options: demandOptions(text) }])[0] : null;
    return { row, baseline, rule: baseline.kind === "pain" && !row.resolved, input,
      inputHash: input ? hash(input) : null };
  });
}

// 只返回进入实际初筛入口的短摘和候选。调用者可自行提供结果，本程序从不发起推理。
export function evaluationInputs(value: unknown) {
  const dataset = datasetSchema.parse(value);
  const rows = preparation(dataset);
  return { version: dataset.version, datasetHash: hash(dataset), provenance: dataset.provenance,
    inputs: rows.filter((r) => r.input != null).map((r) => ({ id: r.row.id, inputHash: r.inputHash, ...r.input })),
    ineligible: rows.filter((r) => !r.input).map((r) => r.row.id) };
}
type Pair = { id: string; label: boolean | null; predicted: boolean | null; reason: string };
export function confusion(rows: Pair[]) {
  const counts = { tp: 0, fp: 0, tn: 0, fn: 0 };
  const errors: { id: string; type: "false_positive" | "false_negative"; reason: string }[] = [];
  let unlabelled = 0, missing = 0;
  for (const r of rows) {
    if (r.label == null) { unlabelled++; continue; }
    if (r.predicted == null) { missing++; continue; }
    if (r.label && r.predicted) counts.tp++;
    else if (r.label) { counts.fn++; errors.push({ id: r.id, type: "false_negative", reason: r.reason }); }
    else if (r.predicted) { counts.fp++; errors.push({ id: r.id, type: "false_positive", reason: r.reason }); }
    else counts.tn++;
  }
  const n = counts.tp + counts.fp + counts.tn + counts.fn;
  const precisionN = counts.tp + counts.fp;
  const recallN = counts.tp + counts.fn;
  return { ...counts, n, labelled: rows.length - unlabelled, unlabelled, missing,
    precision: precisionN ? counts.tp / precisionN : null, precisionDenominator: precisionN,
    recall: recallN ? counts.tp / recallN : null, recallDenominator: recallN, errors };
}
export function evaluateDemand(value: unknown, predictions?: unknown) {
  const dataset = datasetSchema.parse(value);
  const datasetHash = hash(dataset);
  const rows = preparation(dataset);
  const byId = new Map(rows.map((r) => [r.row.id, r]));
  const supplied = predictions == null ? null : outputSchema.parse(predictions);
  const outputs = new Map<string, z.infer<typeof outputSchema>["outputs"][number]>();
  if (supplied) {
    if (supplied.datasetHash !== datasetHash) throw new Error("模型结果不属于当前冻结样本集");
    for (const o of supplied.outputs) {
      const r = byId.get(o.id);
      if (!r || outputs.has(o.id) || !r.input || o.inputHash !== r.inputHash) throw new Error("模型结果编号、短摘或候选版本不匹配");
      outputs.set(o.id, o);
    }
  }
  const evaluated = rows.map((r) => {
    const o = outputs.get(r.row.id);
    const vote = o?.state === "ready" && r.input ? checkedVotes([r.input], [{ row: 0, ...o.vote }])[0] : null;
    const demand = vote && r.input ? interpret(vote, r.input.options, r.input.text, supplied!.modelVersion === "Qwen3-1.7B/demand-v1") : null;
    const predicted = demand ? demand.kind === "pain" || demand.kind === "repeat" : null;
    return { id: r.row.id, label: r.row.label, reason: r.row.reason, rule: r.rule, ruleKind: r.baseline.kind,
      aiEligible: !!r.input, aiState: !r.input ? "ineligible" : o?.state ?? "missing",
      ai: predicted, aiKind: demand?.kind ?? null };
  });
  const matched = evaluated.filter((r) => r.ai != null);
  const pairs = (items: typeof evaluated, layer: "rule" | "ai") =>
    items.map((r) => ({ id: r.id, label: r.label, reason: r.reason, predicted: r[layer] }));
  const labelled = evaluated.filter((r) => r.label != null);
  return {
    version: dataset.version, datasetHash, labels: dataset.provenance, description: dataset.description,
    notice: "合成题只测试逻辑，人工标签也只衡量该固定样本集；不代表市场需求、生产模型效果或真实支付。",
    rule: confusion(pairs(evaluated, "rule")),
    // The gate itself can miss positives. Uncovered rows must never be silently
    // presented as AI negatives (or silently substituted with the rule output).
    aiCoverage: {
      total: evaluated.length, labelled: labelled.length,
      eligible: evaluated.filter((r) => r.aiEligible).length,
      ready: matched.length,
      labelledReady: matched.filter((r) => r.label != null).length,
      failed: evaluated.filter((r) => r.aiState === "failed").length,
      skipped: evaluated.filter((r) => r.aiState === "skipped").length,
      missing: evaluated.filter((r) => r.aiState === "missing").length,
      ineligible: evaluated.filter((r) => !r.aiEligible).length,
      positiveIneligible: evaluated.filter((r) => r.label === true && !r.aiEligible).map((r) => r.id),
    },
    ai: supplied ? {
      modelVersion: supplied.modelVersion, provenance: supplied.provenance,
      ruleMatched: confusion(pairs(matched, "rule")), aiMatched: confusion(pairs(matched, "ai")),
    } : null,
    rows: evaluated.map(({ reason, ...r }) => r),
  };
}
