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

// Official directories verified separately; direct links are only those
// documented by the publisher. Availability, retention/use permission and
// region/feed configuration still require the owner's explicit preview.
export const contextPresets = [
  {name:"中国 · 国家统计局最新发布",scope:"中文 · 产业与消费、宏观数据",docs:"https://www.stats.gov.cn/wzgl/rss/",target:"https://www.stats.gov.cn/sj/zxfb/rss.xml"},
  {name:"美国 · 劳工统计局",scope:"英文 · 劳动与价格数据",docs:"https://www.bls.gov/help/hlp_rss.htm",target:"https://www.bls.gov/feed/bls_latest.rss"},
  {name:"欧盟 · Eurostat 数据更新",scope:"英文 · 企业、经济与人口统计",docs:"https://ec.europa.eu/eurostat/web/user-guides/data-browser/api-data-access/api-detailed-guidelines/catalogue-api/rss",target:"https://ec.europa.eu/eurostat/api/dissemination/catalogue/rss/en/statistics-update.rss"},
  {name:"台湾 · 国家发展委员会",scope:"中文 · 景气与产业政策",docs:"https://www.ndc.gov.tw/rss.aspx",target:""},
  {name:"日本 · 经济产业省",scope:"日文 · 商业、工业与政策",docs:"https://www.meti.go.jp/rss/",target:""},
  {name:"英国 · 政府政策与新闻",scope:"英文 · 公共政策、社会与经济",docs:"https://www.gov.uk/search/news-and-communications?order=updated-newest",target:""},
  {name:"欧盟 · TED 采购公告",scope:"招标背景，不是订单或市场验证",docs:"https://ted.europa.eu/en/simap/rss-feed",target:""},
  {name:"Google Trends · Trending Now",scope:"按地区选择热点 RSS；关注热度，不是需求",docs:"https://support.google.com/trends/answer/3076011",target:""},
] as const;
