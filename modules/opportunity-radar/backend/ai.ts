import { z } from "zod";
import type { AISettings } from "../product.ts";
import type { Db, Query } from "./store.ts";
import { disallow, safeExpansion } from "./inquiry-logic.ts";
import { Problem } from "./schema.ts";
import { MODEL_NAME } from "./product-engine.ts";
import { DEFAULT_BASE_URL, validModel } from "../openai.ts";
import { compatibleBase, keyBaseUrl, gptJson, gptKeyReady, gptBlocks } from "./gpt.ts";
import {
  ballot,
  checkedResearch,
  checkedVotes,
  demandInput,
  localReady,
  safeDemandText,
  searchOptions,
  validate,
  type ResearchInput,
} from "./local-research.ts";

const version = z.int().positive();
const request = z.discriminatedUnion("provider", [
  z.strictObject({ provider: z.literal("local"), version }),
  z.strictObject({
    provider: z.literal("openai"),
    version,
    approved: z.literal(true),
    model: z.string().trim().refine(validModel, "请输入有效的模型 ID"),
    baseUrl: z
      .string()
      .default(DEFAULT_BASE_URL)
      .transform(compatibleBase)
      .pipe(z.string({ error: "请填写不含凭据、查询参数的公网 HTTPS 基址" })),
    dailyLimit: z.int().min(1).max(100),
  }),
]);

export async function aiSettings(db: Db, q: Query = db): Promise<AISettings> {
  const [row] = await q`select provider,model,base_url,daily_limit,version,
    (select count(*)::int from radar.receipt_attempts where started_at>now()-interval '24 hours') as used
    from radar.ai_config where id=1`;
  if (!row) throw new Problem("缺少模型配置，已停止派发", 503);
  const officialKeyReady = gptKeyReady(db);
  const bound = keyBaseUrl(db);
  return {
    provider: row.provider,
    baseUrl: row.baseUrl,
    keyBaseUrl: bound,
    officialKeyReady,
    model: row.model,
    dailyLimit: row.dailyLimit,
    version: row.version,
    used: row.used,
    unknown: await gptBlocks(q),
    keyReady: row.baseUrl === DEFAULT_BASE_URL ? officialKeyReady : row.baseUrl === bound,
    localReady: localReady(),
  };
}
export function aiAvailable(a: AISettings) {
  return a.provider === "local" ? a.localReady : a.keyReady && a.unknown === 0 && a.used < a.dailyLimit;
}
export const researchModel = (a: AISettings) =>
  a.provider === "local" ? MODEL_NAME : (a.baseUrl === DEFAULT_BASE_URL ? "OpenAI" : a.baseUrl) + " · " + a.model;
export const demandModel = (a: AISettings) =>
  a.provider === "local"
    ? "Qwen3-1.7B/demand-v2"
    : (a.baseUrl === DEFAULT_BASE_URL ? "OpenAI/" + a.model : researchModel(a)) + "/demand-v1";

export async function checkAI(q: Query, expected?: number) {
  const [row] = await q`select version,provider from radar.ai_config where id=1 for share`;
  if (!row || (expected !== row.version && (row.provider === "openai" || expected !== undefined)))
    throw new Problem("AI 设置已变更，请刷新确认费用后再提交", 409);
}

// 云端只允许去身份短摘。联系人、账号、私密上下文宁可跳过，也不让模型代为脱敏。
export function cloudSafe(text: string) {
  const raw = text.normalize("NFKC").replaceAll("’", "'");
  return (
    safeDemandText(raw) &&
    !disallow.test(raw) &&
    !/\b[A-Z][a-z]+ [A-Z][a-z]+\b/u.test(raw) &&
    !/\b(?:address|passport|medical|health|ssn|iban|routing number|birth|diagnos\w*|bank account|personal data)\b|\d{4,}|[a-zA-Z]{2,}[-_]\d{3,}|(?:账号|账户|验证码|身份证|姓名|我叫|联系方式|住址|手机|病历|银行卡|客户编号)/iu.test(
      raw,
    ) &&
    !/\b(?:i am|i'm|my name is|contact|ask|dear)\s+(?!an? |the |trying |using |unable |having |looking |working )\w+\s+\w+/i.test(
      raw,
    )
  );
}

export async function configureAI(db: Db, body: unknown) {
  const input = request.parse(body);
  return db.begin(async (tx) => {
    await tx`select id from radar.ai_config where id=1 for update`;
    const old = await aiSettings(db, tx);
    if (input.version !== old.version) throw new Problem("AI 设置已更新，请刷新后再操作", 409);
    if (input.provider === "openai") {
      if (!gptKeyReady(db, input.baseUrl, input.model)) throw new Problem("未找到与完整接口地址匹配的独立密钥", 409);
      if (old.unknown) throw new Problem("请先核对在途或未知的 接口账单", 409);
    }
    const cloud = input.provider === "openai";
    await tx`update radar.ai_config set provider=${input.provider},model=${cloud ? input.model : "Qwen3-1.7B"},
      base_url=${cloud ? input.baseUrl : DEFAULT_BASE_URL},daily_limit=${cloud ? input.dailyLimit : 0},approved=${cloud},version=version+1 where id=1`;
    // 不把已排队的离线工作转交付费提供方，反向切换也不继续派发旧工作。
    if (old.provider !== input.provider || (cloud && (old.model !== input.model || old.baseUrl !== input.baseUrl))) {
      await tx`update radar.demand_reviews set state='failed' where state='queued'`;
      await tx`update radar.product_research set state='failed',note='模型已更换，需重新提交' where state='queued'`;
    }
    return { version: old.version + 1 };
  });
}

const triage = `Classify each short quote independently. Return JSON {"votes":[{"row":0,"kind":"pain","action":"verify","object":0}]} in input order.
kind: repeat (explicit recurrent personal task friction), pain (actual unresolved first-person difficulty or concrete request for help), solved (adequate workaround or resolved), supply (product release or seller), other (opinions, price alone, hypothetical, hearsay, developer assignment or insufficient detail). Complaints about cost alone do not imply a business need.
action: verify, transfer, prepare, find, track, restore or other. Object is the zero-based index into the SAME row's options of the specific work object, or null if unclear. Never select an unrelated background detail. For non-pain and non-repeat use other and null.`;

export async function cloudDemand(db: Db, a: AISettings, rows: Parameters<typeof demandInput>[0], signal: AbortSignal) {
  const input = demandInput(rows);
  if (!input.every((row) => cloudSafe(row.text))) throw new Problem("初筛含不适合云端处理的材料，未发送");
  return gptJson(
    db,
    a.model,
    a.dailyLimit,
    "demand",
    triage,
    input,
    (data) => checkedVotes(input, z.strictObject({ votes: z.array(z.unknown()) }).parse(data).votes),
    signal,
    a.baseUrl,
  );
}

export async function cloudSearch(db: Db, a: AISettings, examples: ResearchInput["examples"], signal: AbortSignal) {
  const options = searchOptions(examples, signal).filter((term) => safeExpansion("", term));
  if (!options.length) return [];
  const indices = await gptJson(
    db,
    a.model,
    a.dailyLimit,
    "search",
    'Return JSON {"indices":[]} containing up to four unique zero-based phrase indices to find independent users facing the same task. Skip names, fragments, vague terms and sensitive material.',
    options,
    (data) =>
      z
        .strictObject({
          indices: z
            .array(
              z
                .int()
                .min(0)
                .max(options.length - 1),
            )
            .max(4)
            .refine((v) => new Set(v).size === v.length),
        })
        .parse(data).indices,
    signal,
    a.baseUrl,
  );
  return indices.map((i) => options[i]);
}

const study = `Judge whether the quotes support the same unmet task. Return JSON only:
{"votes":{"A":"A","B":"C"},"primary":"A","opposite":null,"alternative":"A","trial":"B","risk":"A"}.
Vote for exactly the provided letters: A direct supporting difficulty, B solved or counterexample, C unrelated. Counter rows cannot support. Primary is the strongest supporting letter or null if none. Opposite is strongest counterexample letter or null.
Choose an alternative A built-in settings B manual review C compare logs D templates. Trial A change a setting B compare input/output C replay D compare human and tool. Risk A already solved B review too slow C sample access D rare E different causes.`;
export async function cloudStudy(db: Db, a: AISettings, input: ResearchInput, signal: AbortSignal) {
  const { examples } = validate(input, signal);
  if (!examples.every((e) => cloudSafe(e.text))) throw new Problem("部分摘录不适合云端处理，未发送");
  const quotes = Object.fromEntries(examples.map((e, i) => ["ABCD"[i], { text: e.text, counter: !!e.counter }]));
  const result = await gptJson(
    db,
    a.model,
    a.dailyLimit,
    "research",
    study,
    quotes,
    (data) => ballot.omit({ detail: true }).parse(data),
    signal,
    a.baseUrl,
  );
  return checkedResearch(input, result, a.model);
}
