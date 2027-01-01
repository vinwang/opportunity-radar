// 缺失标识先归空；占位符一旦哈希，看起来也像不同的人。
export function knownAuthor(value: string | number | null | undefined) {
  const s = String(value ?? "")
    .normalize("NFKC")
    .trim();
  return (
    !!s &&
    !/^(?:0|-+|\?+|anonymous(?: user)?|guest|unknown(?: user)?|unauthenticated|n\/?a|null|none|undefined|\[?(?:deleted|removed)\]?|匿名(?:用户)?|未知(?:用户)?|游客|已注销)$/i.test(
      s,
    )
  );
}

export type EvidenceKind = "pain" | "counter" | "supply" | "noise" | "related";
export type Grade = 0 | 1 | 2 | 3 | 4;
export type Decision = "watch" | "ready" | "testing" | "paused" | "dropped";
export type Factors = Partial<
  Record<"pain" | "payment" | "persistence" | "reach" | "gap" | "delivery" | "upkeep" | "fit", 0 | 0.5 | 1>
>;
export type Demand = {
  model?: string;
  kind: "repeat" | "pain" | "solved" | "supply" | "other";
  action: string;
  object: string;
};
export interface Evidence {
  demand?: Demand;
  id: number;
  sourceId: number;
  sourceIds?: number[];
  firstSourceId?: number | null;
  platform: string;
  externalId: string;
  mentionedUrls?: string[];
  threadId: string;
  type: "post" | "comment";
  url: string;
  title: string;
  text: string;
  authorKey: string | null;
  publishedAt: string | null;
  discoveredAt: string;
  updatedAt: string | null;
  withdrawn: boolean;
  resolved: boolean;
  historical: boolean;
  revision: number;
  kind: EvidenceKind;
  level: Grade;
  cost: boolean;
  reason: string;
  confirmed: boolean;
  proofFor: number | null;
  priorNote?: string;
  sourceName: string;
  manual: boolean;
  supplyLocked?: boolean;
  seenAt: string;
  group: string | null;
}
export interface Opportunity {
  id: number;
  productKey?: string | null;
  title: string;
  buyer: string;
  problem: string;
  alternative: string;
  gap: string;
  channel: string;
  nextStep: string;
  stopRule: string;
  decision: Decision;
  rationale: string;
  reviewOn: string | null;
  ratings: Factors;
  updatedAt: string;
}
export interface Assessment {
  people: number;
  threads: number;
  platforms: number;
  level: Grade;
  hasCost: boolean;
  counterCount: number;
  score: number;
  unknown: number;
  eligible: boolean;
  missing: string[];
  trend: { d7: number; d30: number; d90: number };
}
export type OpportunityEventKind = "demand" | "intent" | "spend" | "pilot" | "counter" | "due";
export type OpportunityEvent = {
  key: string; kind: OpportunityEventKind; evidenceId: number | null;
  recordedAt: string | null; dueOn: string | null; acknowledgedAt: string | null; pending: boolean;
};
export type DemandWindow = {
  start: string; end: string; originalRows: number; originalBackfill: number; reviewed: number; confirmedPain: number;
  authors: number; threads: number; unknownAuthors: number;
  firstCollected: number; fresh: number; backfill: number; unknownOriginalTime: number;
  onlineSources: number; coveredSources: number; completeSourceDays: number; loggedComplete: number;
  loggedIncomplete: number; legacyComplete: number;
};
export type DemandComparison = {
  days: 7 | 30; current: DemandWindow; previous: DemandWindow; comparable: boolean;
  change: number | null; reason: string;
};
export type OpportunityProgress = {
  unknownPublished: number; today: DemandWindow; comparisons: DemandComparison[]; events: OpportunityEvent[];
};
export interface Card extends Opportunity {
  progress?: OpportunityProgress;
  assessment: Assessment;
  evidenceIds: number[];
  recommended: boolean;
}
export const connectorKinds = [
  "explore",
  "network",
  "github",
  "hn",
  "ytfeed",
  "youtube",
  "redditfeed",
  "reddit",
  "x",
  "hnlinks",
  "appstore",
  "firefox",
  "wordpress",
  "v2ex",
  "linuxdo",
  "bluesky",
  "producthunt",
  "rss",
  "json",
  "html",
] as const;
export type OnlineKind = (typeof connectorKinds)[number];
export type SourceKind = OnlineKind | "manual";

export function permissionNotice(kind: SourceKind) {
  if (kind === "youtube")
    return "我有独立免费配额，且已获准将这些评论保留在本机、跨来源归组并生成研究评分。仅有 API 密钥不代表具备这些许可。";
  if (kind === "reddit" || kind === "redditfeed")
    return "我已获准用此渠道免费自动读取、短期保存并分析社区内容，授权覆盖本次用途。公开可见不等于获准。";
  if (kind === "x") return "数据由我提供或经授权免费取得，可定期读取、保留及分析，不含私信、登录信息或付费接口。";
  if (["rss", "json", "html"].includes(kind)) return "我确认来源允许自动读取及本机保存，不含凭据或私有内容";
  return "";
}
export interface Source {
  id: number;
  name: string;
  kind: SourceKind;
  target: string;
  query: string;
  state: "idle" | "running" | "ok" | "partial" | "error" | "blocked" | "limited" | "queued";
  enabled: boolean;
  lastSuccess: string | null;
  lastAttempt: string | null;
  nextAt: string | null;
  intervalHours: number;
  trialEndsAt?: string | null;
  trialRuns?: number;
  trialFirstAt?: string | null;
  message: string;
  total: number;
  lastNew: number;
  lastChanged: number;
  requests: number;
  requestLimit: number;
  checkpoint: boolean;
  allowPublicDns?: boolean;
  supplyOnly?: boolean;
  broadIntake?: boolean;
  marketContext?: boolean;
  archived?: boolean;
  quarantined?: boolean;
  needsApproval?: boolean;
  blockedUntil: string | null;
}
export interface DecisionLog {
  id: number;
  cardId: number;
  decision: Decision;
  note: string;
  createdAt: string;
  score: number;
  unknown: number;
  level: Grade;
}
export type Topic = {
  actionable?: boolean;
  title: string;
  ids: number[];
  people: number;
  threads: number;
  why: string;
  draft: Pick<Opportunity, "buyer" | "problem" | "alternative" | "gap" | "channel" | "nextStep" | "stopRule">;
  counterIds: number[];
};
export type PriceChange = {
  id: number;
  evidenceId: number;
  previous: string;
  current: string;
  revision: number;
  changedAt: string;
};
export type CoverageDay = {
  date: string;
  arrived: number;
  revised: number;
  verified: number;
  actions: number;
  sources: number;
};
export interface DailyReview {
  day: string;
  minutes: number;
  finding: string;
  action: "verify" | "observe" | "pause";
  version: number;
}
export type QualityEvidence = {
  observed: number;
  firstCollected: number;
  fresh: number;
  historical: number;
  firstTimeUnknown: number;
  overlap: number;
  unknownFirstSource: number;
  undatedAssociations: number;
  reviewed: number;
  pain: number;
  authors: number;
  threads: number;
  secondCase: number;
  intent: number;
  priorSpend: number;
  pilotPaid: number;
  counter: number;
  reviewRate: number | null;
  painRate: number | null;
};
export type QualitySource = {
  sourceId: number;
  trackedFrom: string | null;
  fullWindowTracked: boolean;
  recordedDays: number;
  loggedRuns: number;
  finishedRuns: number;
  complete: number;
  partial: number;
  error: number;
  blocked: number;
  limited: number;
  interrupted: number;
  running: number;
  legacyComplete: number;
  completeRate: number | null;
  requestReservations: number;
  notSent: number;
  uncertainRequests: number;
  evidence: QualityEvidence | null;
  suggestion: string;
};
export type QualityPeriod = {
  days: 7 | 30;
  start: string;
  end: string;
  sources: QualitySource[];
  uniqueEvidence: number;
  uniqueFirstCollected: number;
};
export type SourceQuality = { periods: QualityPeriod[] };
export interface Dashboard {
  isolatedOffline?:boolean;
  workspaceVersion?: string;
  evidenceVersion?: string;
  poolOnly?: boolean;
  poolCount?: number;
  poolGroups?: { label:string; count:number }[];
  poolCards?: Pick<Card,"id"|"title"|"evidenceIds">[];
  sourceQuality?: SourceQuality;
  business?: import("./product.ts").Business;
  reviews?: DailyReview[];
  cards: Card[];
  evidence: Evidence[];
  sources: Source[];
  logs: DecisionLog[];
  report: string;
  generatedAt: string;
  youtubeConfigured: boolean;
  redditConfigured?: boolean;
  redditIssue?: boolean;
  workerOk?: boolean;
  topics?: Topic[];
  webParser?: boolean;
  changes?: PriceChange[];
  coverage?: CoverageDay[];
  exportVersion: number;
}
