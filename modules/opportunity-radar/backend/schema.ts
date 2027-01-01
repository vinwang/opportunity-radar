import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { z } from "zod";
import { isBlockedAddress } from "@aihot/backend/lib/url";
import { credentialKey } from "./collect-net.ts";
import { connectorKinds, knownAuthor } from "../types.ts";
import { WEIGHTS } from "./judge.ts";
import type { Evidence } from "../types.ts";

export class Problem extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const str = (n: number) =>
  z
    .string()
    .trim()
    .max(n)
    .refine((s) => !s.includes("\0"), "请去除空字符");
const required = (n: number) => str(n).refine(Boolean, "不能为空");
const id = z.int().positive().max(2147483647);
const instant = z.iso.datetime({ offset: true });
const kind = z.enum(["pain", "supply", "related", "counter", "noise"]);
const decision = z.enum(["watch", "ready", "testing", "paused", "dropped"]);
const rating = z.union([z.literal(0), z.literal(0.5), z.literal(1)]);
export const validLink = (s: string) => {
  try {
    const u = new URL(s);
    const host = u.hostname.replace(/^\[|\]$/g, "");
    return (
      u.protocol === "https:" &&
      !u.username &&
      !u.password &&
      !u.port &&
      !/[\x00-\x20\\<>]/.test(s) &&
      !/(?:^#|[?&#;])(?:token|access[_-]?token|api[_-]?key|client[_-]?secret|password|signature)=/i.test(u.hash) &&
      (isIP(host)
        ? !isBlockedAddress(host)
        : host.includes(".") && !/(^|\.)(local|internal|localhost)\.?$/i.test(host)) &&
      ![...u.searchParams.keys()].some((key) => credentialKey.test(key.trim()))
    );
  } catch {
    return false;
  }
};
export const inbound = z.strictObject({
  platform: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9_-]{0,29}$/),
  externalId: required(320),
  threadId: required(320),
  type: z.enum(["post", "comment"]).default("post"),
  url: required(2000).refine(validLink, "请填写无凭据的公开 HTTPS 链接"),
  title: required(220),
  text: required(2400),
  authorKey: str(180)
    .nullish()
    .transform((a) => (a && knownAuthor(a) ? a : null)),
  publishedAt: instant.nullish().transform((v) => v ?? null),
  updatedAt: instant.nullish(),
  kind: kind.optional(),
  level: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]).optional(),
  cost: z.boolean().optional(),
  reason: str(500).optional(),
  confirmed: z.literal(false).optional(),
  group: str(80).nullish(),
  resolved: z.boolean().default(false),
});
export type Inbound = z.output<typeof inbound>;
export const importSchema = z.strictObject({ items: z.array(inbound).min(1).max(100) });
export const cardFields = z.strictObject({
  title: required(130),
  buyer: str(500),
  problem: str(1500),
  alternative: str(1500),
  gap: str(1200),
  channel: str(500),
  nextStep: str(800),
  stopRule: str(800),
  decision,
  rationale: required(800),
  reviewOn: z.iso.date().nullable(),
  ratings: z.strictObject(Object.fromEntries(Object.keys(WEIGHTS).map((k) => [k, rating.optional()]))),
});
export const cardSchema = cardFields.extend({
  evidenceIds: z
    .array(id)
    .max(500)
    .transform((ids) => [...new Set(ids)]),
  version: instant.optional(),
});
export type CardInput = z.output<typeof cardSchema>;
export const directionGuardSchema=z.strictObject({id,version:z.int().positive()});
export const sourceSchema = z.strictObject({
  name: required(80),
  kind: z.enum(connectorKinds),
  allowPublicDns: z.boolean().default(false),
  authorized: z.boolean().optional(),
  supplyOnly: z.boolean().default(false),
  broadIntake: z.boolean().default(false),
  marketContext: z.boolean().default(false),
  directionGuard: directionGuardSchema.optional(),
  target: required(2048),
  query: str(1500).default(""),
  intervalHours: z
    .union([z.literal(0), z.literal(6), z.literal(12), z.literal(24), z.literal(48), z.literal(168)])
    .default(0),
});
export const reviewSchema = z
  .strictObject({
    revision: id,
    kind,
    level: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    cost: z.boolean(),
    reason: required(500),
    group: str(80).nullable(),
    confirmed: z.boolean(),
    proofFor: id.nullable(),
    person: str(100)
      .refine((p) => !p || knownAuthor(p), "匿名或未知身份请留空；要移除原代号请选择清除")
      .optional(),
    clearPerson: z.boolean().optional(),
    resolved: z.boolean(),
  })
  .refine((v) => (v.kind === "pain" ? v.level >= 1 : v.level === 0 && !v.cost), "仅亲历需求可以标记成本与 E1–E4")
  .refine((v) => !v.confirmed || v.level < 2 || v.proofFor !== null, "请明确付款证据对应哪一张机会卡")
  .refine((v) => v.level !== 4 || (v.confirmed && v.reason.length >= 8), "真实成交需要人工核实和依据");
export type ReviewInput = z.output<typeof reviewSchema>;
export function alias(s: string) {
  return createHash("sha256").update(s.trim().toLowerCase()).digest("hex").slice(0, 24);
}
export function onlyThisTask(item: Evidence, cardId: number): Evidence {
  return item.level >= 2 && item.proofFor !== cardId ? { ...item, confirmed: false } : item;
}
