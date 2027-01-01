export type InquiryStep = {
  route: "hn" | "github" | "repositories";
  query: string;
  why: string;
  state: "pending" | "running" | "done" | "failed" | "skipped";
  received: number;
  retained: number;
  note: string;
};
export type LeadKind = "case" | "intent" | "spend" | "service" | "offer" | "counter" | "adjacent";
export const leadLabels: Record<LeadKind, string> = {
  case: "相似经历",
  intent: "意向待核",
  spend: "其他支出",
  service: "人工服务",
  offer: "现成供给",
  counter: "反例",
  adjacent: "相邻线索",
};
export type Lead = {
  kind: LeadKind;
  title: string;
  text: string;
  url: string;
  platform: string;
  date: string | null;
  reason: string;
  evidenceId?: number;
  externalId?: string;
};
export type Inquiry = {
  targetId?: string;
  aiVersion?: number;
  state: "queued" | "running" | "done" | "partial" | "failed" | "stopped";
  updated: string;
  note: string;
  terms: string[];
  steps: InquiryStep[];
  leads: Lead[];
  sources: { platform: "github" | "hn"; target: string; why: string }[];
  verdict: string;
  next: string;
  independent: number;
  requests: number;
  angles: string[];
};

export type MoneySignal = { id: number; label: string; why: string; repeatOf?: number };
