import { knownAuthor, type Evidence, type Grade } from "./types.ts";

export const productWeights = {
  pain: 15,
  payment: 20,
  persistence: 10,
  reach: 15,
  gap: 10,
  delivery: 10,
  upkeep: 10,
  fit: 5,
  resilience: 5,
} as const;
export type FitKey = keyof typeof productWeights;
export type Rating = 0 | 0.5 | 1;
export const productLabels: Record<FitKey, string> = {
  pain: "痛点真实性",
  payment: "付费证据",
  persistence: "需求持续性",
  reach: "获客可行性",
  gap: "竞品突破空间",
  delivery: "自动交付",
  upkeep: "低维护",
  fit: "个人技术匹配",
  resilience: "抗 AI 替代",
};

export const feedbackLabels = {
  like: "感兴趣",
  dismiss: "不感兴趣",
  build: "开发成本太高",
  reach: "获客太难",
  competition: "竞争太激烈",
  maintenance: "维护成本太高",
  value: "商业价值不足",
  incumbent: "已有成熟竞品",
} as const;
export type FeedbackReason = keyof typeof feedbackLabels;
export type Preference = { key: string; domain: string; reason: FeedbackReason };
export const riskLabels = {
  manual: "长期依赖人工服务",
  custom: "每个客户都要定制",
  team: "需要大型团队",
  expensive: "依赖昂贵服务",
  acquisition: "没有可行的获客渠道",
  prompt: "一句提示就能替代",
  restricted: "依赖受限或不稳定的数据",
} as const;
export type Risk = keyof typeof riskLabels;
export type Evaluation = { ratings: Partial<Record<FitKey, Rating>>; risks: Risk[] };
export type ProductAssessment = {
  score: number;
  unknown: number;
  blocked: boolean;
  risks: Risk[];
  people: number;
  threads: number;
  hasCost: boolean;
  level: Grade;
  dimensions: { key: FitKey; label: string; weight: number; rating: Rating | null; reason: string }[];
};

const questions = {
  reach: "在哪里合规找到有预算的客户？",
  gap: "现有产品和免费方案还缺哪一步？",
  delivery: "客户能否自行完成输入、处理和取回结果？",
  upkeep: "异常处理和售后每周占几小时？",
  fit: "能否用现有技术和业余时间独立交付？",
  resilience: "通用 AI 不能稳定替代哪一步？",
};
const day = 86_400_000;

// 只有本卡复核过的高等级证据才属于当前产品；未保存的设想不能借用其他卡的购买记录。
export function evaluateProduct(
  evidence: Evidence[],
  evaluation: Evaluation,
  now: Date,
  cardId?: number,
): ProductAssessment {
  const people = new Set<string>();
  const threads = new Set<string>();
  const dated: { person: string; thread: string; time: number }[] = [];
  let hasCost = false;
  let level: Grade = 0;
  for (const e of evidence) {
    if (!e.confirmed || e.withdrawn || e.resolved || e.supplyLocked || e.kind !== "pain" || e.level < 1) continue;
    if ((e.level >= 2 || e.proofFor != null) && (cardId == null || e.proofFor !== cardId)) continue;
    const person = e.authorKey?.trim();
    const time = Date.parse(e.publishedAt ?? "");
    if (!person || !knownAuthor(person) || !e.threadId.trim() || !e.url.trim() || time > now.getTime()) continue;
    const thread = e.platform + ":" + e.threadId;
    people.add(person);
    threads.add(thread);
    hasCost ||= e.cost;
    if (e.level > level) level = e.level;
    if (time >= now.getTime() - 90 * day) dated.push({ person, thread, time });
  }
  // 对照原帖的间隔；同一事故的转述或同一人的反复追问不能证明跨周需求。
  const separated = (days: number) =>
    dated.some((a) =>
      dated.some((b) => a.person !== b.person && a.thread !== b.thread && a.time - b.time >= days * day),
    );
  const span = separated(30) ? 30 : separated(7) ? 7 : 0;
  const observed: Record<"pain" | "payment" | "persistence", [Rating | null, string]> = {
    pain: [
      !people.size ? null : people.size >= 3 && threads.size >= 2 && hasCost ? 1 : 0.5,
      people.size
        ? `已核 ${people.size} 位需求方、${threads.size} 个讨论，${hasCost ? "有" : "尚无"}已核成本记录。`
        : "尚无可区分、已核实的需求方。",
    ],
    payment: [
      level === 4 ? 1 : level >= 2 ? 0.5 : null,
      level === 4
        ? "本方案试点已付款，尚不代表复购。"
        : level === 3
          ? "同任务已有其他支出，不是本产品的成交。"
          : level === 2
            ? "已核询价或意愿，不是成交。"
            : "没有归属本方案的已核付费线索，挂牌价不计。",
    ],
    persistence: [
      span === 30 ? 1 : span === 7 ? 0.5 : null,
      span ? `近 90 天内，不同人、不同讨论的原文相隔至少 ${span} 天。` : "缺少近 90 天跨周、跨讨论的独立复现。",
    ],
  };
  let score = 0,
    unknown = 0;
  const dimensions = (Object.keys(productWeights) as FitKey[]).map((key) => {
    const weight = productWeights[key];
    const value = evaluation.ratings[key];
    const input = value === 1 || value === 0.5 || value === 0 ? value : null;
    let rating: Rating | null, reason: string;
    if (key === "pain" || key === "payment" || key === "persistence") {
      [rating, reason] = observed[key];
      if (input != null && rating != null && input < rating) {
        rating = input;
        reason += "已按个人判断调低。";
      } else if (input != null && (rating == null || input > rating)) reason += "个人判断不能补足证据。";
    } else {
      rating = input;
      reason = (input == null ? "待核对" : "个人判断") + "：" + questions[key];
    }
    if (rating == null) unknown += weight;
    else score += weight * rating;
    return { key, label: productLabels[key], weight, rating, reason };
  });
  const risks = [...new Set(evaluation.risks)];
  return {
    score,
    unknown,
    blocked: risks.length > 0,
    risks,
    people: people.size,
    threads: threads.size,
    hasCost,
    level,
    dimensions,
  };
}

export function rankProducts<T extends { key: string; domain: string; assessment: ProductAssessment }>(
  products: T[],
  preferences: Preference[],
  limit = 5,
): (T & { rankReason: string })[] {
  const count = Math.min(5, Math.trunc(limit));
  if (!(count > 0)) return [];
  const latest = new Map(preferences.map((p) => [p.key, p]));
  const domains = new Map<string, number>();
  for (const p of latest.values()) {
    if (!p.domain.trim()) continue;
    domains.set(p.domain, (domains.get(p.domain) ?? 0) + (p.reason === "like" ? 1 : -1));
  }
  const seen = new Set<string>();
  const ranked = products
    .flatMap((product) => {
      const vote = latest.get(product.key);
      if (seen.has(product.key) || product.assessment.blocked || vote?.reason === "dismiss") return [];
      seen.add(product.key);
      // 反馈只影响同证据等级内的排序，同一项不叠加本人偏好与领域偏好。
      const related = domains.get(product.domain) ?? 0;
      const delta = vote ? (vote.reason === "like" ? 5 : -5) : Math.max(-2, Math.min(2, related));
      const rankReason = vote
        ? "你的反馈：" + feedbackLabels[vote.reason] + (delta > 0 ? "，优先展示" : "，降低优先级")
        : delta > 0
          ? "同领域偏好略微提升排序"
          : delta < 0
            ? "同领域反馈略微降低排序"
            : product.assessment.unknown === 100
              ? "暂未评分，按原文的重复操作、付费说法和时效安排核查顺序"
              : "按已核证据等级和产品评估排序";
      return [{ product, rankReason, priority: product.assessment.score + delta }];
    })
    .sort((a, b) => b.product.assessment.level - a.product.assessment.level || b.priority - a.priority);
  const picks = ranked.slice(0, count);
  const last = picks.length - 1;
  const unexplored = ({ product }: { product: T }) =>
    !!product.domain.trim() && !domains.has(product.domain) && !latest.has(product.key);
  if (domains.size && last > 0 && !picks.some(unexplored)) {
    const extra = ranked
      .slice(count)
      .find((r) => unexplored(r) && r.product.assessment.level === picks[last].product.assessment.level);
    if (extra) picks[last] = { ...extra, rankReason: "探索位：保留一个未反馈过的领域" };
  }
  return picks.map(({ product, rankReason }) => ({ ...product, rankReason }));
}
