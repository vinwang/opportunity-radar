import { beijingDate } from "@aihot/contracts/time";
import type { Card, Topic, Dashboard } from "./types.ts";

// 原文已在同一张卡里，就回到那张卡。只共享一条反馈不代表两个问题相同。
export function topicCard(cards: Card[], task: Topic) {
  const saved = cards.find((c) => task.ids.length > 0 && task.ids.every((id) => c.evidenceIds.includes(id)));
  if (saved) return { card: saved, additional: false };
  const partial = cards.find((c) => c.title === task.title && task.ids.some((id) => c.evidenceIds.includes(id)));
  if (partial) return { card: partial, additional: true };
}

export function dailyTopics(cards: Card[], topics: Topic[], newIds: Set<number>) {
  const hasNew = (task: Topic) => task.ids.some((id) => newIds.has(id));
  return topics
    .filter((task) => {
      if (!task.actionable) return false;
      const link = topicCard(cards, task);
      return (
        !link ||
        (link.additional &&
          !["paused", "dropped"].includes(link.card.decision) &&
          task.ids.some((id) => newIds.has(id) && !link.card.evidenceIds.includes(id)))
      );
    })
    .sort((a, b) => Number(hasNew(b)) - Number(hasNew(a)));
}

export const DAILY_LIMIT = 5;
type PickItem = { card: Card; topic?: never } | { topic: Topic; card?: never };

// 首页和日报使用同一顺序；待核问题不会因展示位置而获得推荐验证资格。
export function dailySelection(
  data: Pick<Dashboard, "cards" | "topics" | "evidence" | "generatedAt">,
  followups: ReadonlySet<number> = new Set(),
) {
  const today = beijingDate(data.generatedAt);
  const active = data.cards.filter((c) => !["paused", "dropped"].includes(c.decision));
  const selected = active
    .filter((c) => c.recommended)
    .sort((a, b) => b.assessment.level - a.assessment.level || b.assessment.score - a.assessment.score)
    .slice(0, DAILY_LIMIT);
  const due = active.filter((c) => c.reviewOn && c.reviewOn <= today).sort((a, b) => a.reviewOn!.localeCompare(b.reviewOn!));
  const picks: PickItem[] = selected.map((card) => ({ card }));
  const shown = new Set(selected.map((c) => c.id));
  const addDue = (card: Card) => {
    if (!shown.has(card.id) && picks.length < DAILY_LIMIT) {
      picks.push({ card });
      shown.add(card.id);
    }
  };
  // 保留一个到期提醒，其余位置先给新问题。其余复查仍在机会库。
  const firstDue = due.find((c) => !shown.has(c.id));
  if (firstDue) addDue(firstDue);
  const used = new Set(data.cards.flatMap((c) => c.evidenceIds));
  const available = new Set<number>();
  const recent = new Set<number>();
  for (const e of data.evidence) {
    if (e.withdrawn || e.resolved || e.kind !== "pain" || used.has(e.id)) continue;
    available.add(e.id);
    if (followups.has(e.id) || (!e.historical && beijingDate(e.discoveredAt) === today)) recent.add(e.id);
  }
  for (const topic of dailyTopics(data.cards, data.topics ?? [], recent)) {
    if (picks.length >= DAILY_LIMIT) break;
    if (!topic.ids.some((id) => available.has(id))) continue;
    const link = topicCard(data.cards, topic);
    if (link && shown.has(link.card.id)) continue;
    // 改过名的卡片已经展示时，不能因同一组反馈多了一条又占一个位置。
    if (
      picks.some((p) => p.card && p.card.evidenceIds.length >= 2 && p.card.evidenceIds.every((id) => topic.ids.includes(id)))
    )
      continue;
    picks.push({ topic });
    if (link) shown.add(link.card.id);
    for (const id of topic.ids) available.delete(id);
  }
  due.forEach(addDue);
  return { selected, due, picks };
}
