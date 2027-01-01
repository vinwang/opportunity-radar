import type { Source } from "./types.ts";

export const scheduleHours = { broad: 6, targeted: 24, supply: 168 } as const;
export function sourceGroup(s: Source): keyof typeof scheduleHours {
  return s.supplyOnly ? "supply" : s.kind === "explore" || s.kind === "network" ? "broad" : "targeted";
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
