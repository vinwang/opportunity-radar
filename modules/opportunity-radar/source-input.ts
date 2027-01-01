import type { OnlineKind, Source } from "./types.ts";
// 只提取公开标识，实际请求一律由服务端从固定平台地址构造。
export function targetFromLink(k: OnlineKind, value: string) {
  if (!value.startsWith("https://")) return value;
  const u = URL.parse(value);
  if (!u || !value.startsWith(u.origin + "/") || u.port) return value;
  const site = u.hostname.replace(/^www\./, "");
  const path = u.pathname;
  if (k === "github" && site === "github.com") {
    const repo = /^\/([\w-]+\/[\w.-]+)(?:\/issues(?:\/([1-9]\d*))?)?\/?$/.exec(path);
    if (repo) return repo[1] + (repo[2] ? "#" + repo[2] : "");
  }
  if (k === "v2ex" && site === "v2ex.com") {
    const topic = /^\/t\/(\d+)\/?$/.exec(path)?.[1];
    return topic ? "topic:" + topic : (/^\/go\/([\w-]+)\/?$/.exec(path)?.[1] ?? value);
  }
  if (k === "bluesky" && site === "bsky.app") return /^\/profile\/([a-z0-9.-]+)\/?$/i.exec(path)?.[1] ?? value;
  if (k === "appstore" && site === "apps.apple.com") {
    const m = /^\/([a-z]{2})\/app\/(?:[^/]+\/)?id([1-9]\d{4,13})\/?$/i.exec(path);
    if (m) return m[1].toLowerCase() + ":" + m[2];
  }
  if (k === "firefox" && site === "addons.mozilla.org")
    return /^\/(?:[\w-]+\/)?firefox\/addon\/([\w-]+)(?:\/|$)/.exec(path)?.[1] ?? value;
  if (k === "wordpress" && site === "wordpress.org")
    return /^\/(?:support\/plugin|plugins)\/([\w-]+)(?:\/|$)/.exec(path)?.[1] ?? value;
  if ((k === "reddit" || k === "redditfeed") && (site === "reddit.com" || site === "old.reddit.com")) {
    const m = /^\/r\/(\w+)\/(?:(new|hot|comments(?:\/[a-z0-9]+)?)(?:\/|$)|$)/i.exec(path);
    if (m) return "r/" + m[1] + "/" + (m[2] || "new");
  }
  if (k === "youtube" && site === "youtu.be") return /^\/([\w-]{11})\/?$/.exec(path)?.[1] ?? value;
  if ((k === "youtube" || k === "ytfeed") && (site === "youtube.com" || site === "m.youtube.com")) {
    const channel = /^\/channel\/(UC[\w-]{22})(?:\/|$)/.exec(path)?.[1];
    if (channel) return channel;
    if (k === "youtube") {
      const video = path === "/watch" ? u.searchParams.get("v") : /^\/(?:shorts|live)\/([\w-]{11})(?:\/|$)/.exec(path)?.[1];
      if (video && /^[\w-]{11}$/.test(video)) return video;
    }
  }
  return value;
}

const recognizable: OnlineKind[] = [
  "github",
  "appstore",
  "firefox",
  "wordpress",
  "v2ex",
  "bluesky",
  "ytfeed",
  "youtube",
  "redditfeed",
];
export function sourceFromLink(value: string) {
  for (const kind of recognizable) {
    const target = targetFromLink(kind, value);
    if (target !== value) return { kind, target };
  }
  return null;
}

export function existingSource(feeds: Source[], kind: OnlineKind, target: string, query: string) {
  const value = ["github", "linuxdo", "v2ex", "bluesky", "reddit", "redditfeed"].includes(kind)
    ? target.toLowerCase()
    : target;
  return feeds.find((s) => s.kind === kind && s.target === value && s.query === query);
}
