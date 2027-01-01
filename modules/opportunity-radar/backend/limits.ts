import type { Db, Tx } from "./store.ts";
import { presetHosts } from "./collect-dns.ts";
import { isXFile } from "./x-feed.ts";
export const isLocal = (s: { kind: string; target: string }) => s.kind === "x" && isXFile(s.target);
export function limitScope(s: { kind: string; target: string }) {
  if (["rss", "json", "html"].includes(s.kind) || (s.kind === "x" && !isLocal(s))) return new URL(s.target).hostname;
  if (s.kind === "explore") return s.target === "github" ? "api.github.com" : "hn.algolia.com";
  if (s.kind === "hnlinks") return "hn.algolia.com";
  if (s.kind === "reddit" || s.kind === "redditfeed") return "www.reddit.com";
  if (Object.hasOwn(presetHosts, s.kind)) return presetHosts[s.kind as keyof typeof presetHosts];
  return s.kind === "github" ? "api.github.com" : s.kind === "hn" ? "hn.algolia.com" : s.kind;
}
export async function limitUntil(tx: Db | Tx, s: { kind: string; target: string }) {
  const [entry] = await tx`select until_at from radar.cooldowns where scope=${limitScope(s)} and until_at>now()`;
  return entry?.untilAt?.toISOString() as string | undefined;
}
export async function rememberLimit(tx: Db | Tx, s: { kind: string; target: string }, until: string) {
  await tx`insert into radar.cooldowns(scope,until_at) values(${limitScope(s)},${until})
    on conflict(scope) do update set until_at=greatest(radar.cooldowns.until_at,excluded.until_at)`;
}
