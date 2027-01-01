import type { Dashboard } from "./types.ts";

// 试跑数字按当前可见的唯一证据统计，不能把各个订阅的累计条数相加。
export function trialStats(d: Pick<Dashboard, "sources" | "evidence" | "generatedAt">) {
  const end = Math.max(...d.sources.filter(s=>!s.marketContext).map((s) => Date.parse(s.trialEndsAt ?? "") || 0));
  if (!(end > 0)) return null;
  const duration = 48 * 3600_000;
  const start = end - duration;
  const now = Date.parse(d.generatedAt);
  const feeds = d.sources.filter((s) => !s.marketContext && !s.archived && Date.parse(s.trialEndsAt ?? "") === end);
  const ids = new Set(feeds.map((s) => s.id));
  const seen = d.evidence.filter(
    (e) =>
      !e.withdrawn &&
      Date.parse(e.discoveredAt) >= start &&
      Date.parse(e.discoveredAt) < Math.min(now + 1, end) &&
      (e.firstSourceId != null
        ? ids.has(e.firstSourceId)
        : !e.manual && (e.sourceIds ?? [e.sourceId]).some((id) => ids.has(id))),
  );
  // 首轮和复采取决于该订阅的实际完成时间，不以标题日期代替。首轮最后一页与完成记录在同一事务，时间相等。
  const first = new Map(feeds.map((s) => [s.id, Date.parse(s.trialFirstAt ?? "")]));
  const followups = new Set(
    seen
      .filter((e) => e.firstSourceId != null && Date.parse(e.discoveredAt) > (first.get(e.firstSourceId) ?? Infinity))
      .map((e) => e.id),
  );
  const fresh = seen.filter((e) => !e.historical && e.publishedAt && Date.parse(e.publishedAt) <= now);
  const history = seen.filter((e) => e.historical);
  const completed = feeds.filter((s) => (s.trialRuns ?? 0) > 0);
  return {
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    ended: now >= end,
    progress: Math.max(0, Math.min(1, (now - start) / duration)),
    count: feeds.length,
    completed: completed.length,
    repeated: feeds.filter((s) => (s.trialRuns ?? 0) > 1).length,
    issues: feeds.filter((s) => ["partial", "blocked", "error", "limited"].includes(s.state)).length,
    seen: seen.length,
    followups,
    fresh: fresh.length,
    history: history.length,
  };
}
