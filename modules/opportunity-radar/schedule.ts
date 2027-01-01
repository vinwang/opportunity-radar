import type { Source } from "./types.ts";

export const scheduleHours = { broad: 6, targeted: 24, supply: 168 } as const;
export function sourceGroup(s: Source): keyof typeof scheduleHours {
  return s.supplyOnly ? "supply" : s.kind === "explore" || s.kind === "network" || (s.kind === "rss" && s.broadIntake) ? "broad" : "targeted";
}
export function isScheduled(s: Source) {
  return !s.archived && s.kind !== "manual" && !s.trialEndsAt && s.enabled && s.intervalHours > 0;
}
export function canSchedule(s: Source) {
  return (
    s.kind !== "manual" &&
    !s.archived &&
    !s.quarantined &&
    !s.needsApproval &&
    !["blocked", "error", "running", "queued"].includes(s.state) &&
    (!s.trialEndsAt || Date.parse(s.trialEndsAt) <= Date.now())
  );
}

// Candidate catalogue, not a statement of current availability or permission.
// Whole feeds do not require a preset product/category keyword.
export const discoveryPresets = [
  {kind:"explore",target:"hn",name:"Hacker News · 行为线索",scope:"跨领域公开评论；行为词轮换取样",whole:false},
  {kind:"explore",target:"github",name:"GitHub · 跨仓库工单",scope:"不限定仓库；近 7 天有更新的工单",whole:false},
  {kind:"network",target:"discover",name:"Stack Exchange · 实务问答",scope:"目录内 29 个实务社区轮换，每轮最多两个",whole:false},
  {kind:"rss",target:"https://community.shopify.com/latest.rss",name:"店铺经营 · 全站社区",scope:"电商/小生意",whole:true},
  {kind:"rss",target:"https://discuss.frappe.io/latest.rss",name:"中小企业 · Frappe 社区",scope:"进销存、流程、传统业务",whole:true},
  {kind:"rss",target:"https://ask.libreoffice.org/latest.rss",name:"办公 · LibreOffice 全站",scope:"文档、表格、日常工作",whole:true},
  {kind:"rss",target:"https://gardening.stackexchange.com/feeds",name:"园艺 · 最新问答",scope:"生活、生产与养护",whole:true},
  {kind:"rss",target:"https://woodworking.stackexchange.com/feeds",name:"木工 · 最新问答",scope:"工艺、材料和制作",whole:true},
  {kind:"rss",target:"https://travel.stackexchange.com/feeds",name:"旅行 · 最新问答",scope:"消费者日常与出行",whole:true},
  {kind:"rss",target:"https://cooking.stackexchange.com/feeds",name:"烹饪 · 最新问答",scope:"家庭、食品与日常任务",whole:true},
] as const;
// Existing verified subscription example; candidate must still be previewed.
