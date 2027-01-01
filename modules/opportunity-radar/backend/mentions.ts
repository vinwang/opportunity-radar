import { load } from "cheerio";

// 只保留评论中明确出现的链接。不访问链接、不保存追踪参数，不把 HN 讨论改算作另一平台的用户。
export const mentionHosts = { x: "x.com", reddit: "reddit.com", youtube: "youtube.com" } as const;

function canonical(raw: string) {
  const url = URL.parse(raw);
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return;
  const host = url.hostname.replace(/^www\./, "");
  const path = url.pathname;
  if (["x.com", "twitter.com", "mobile.twitter.com"].includes(host)) {
    const id = /^\/(?:\w{1,15}|i\/web)\/status\/([1-9]\d{0,24})(?:\/|$)/i.exec(path)?.[1];
    if (id) return "https://x.com/i/status/" + id;
  }
  if (["reddit.com", "old.reddit.com"].includes(host)) {
    const match = /^\/(?:r\/([a-z0-9_]{2,21})\/)?comments\/([a-z0-9]{1,16})(?:\/[^/]+)?(?:\/([a-z0-9]{1,16}))?\/?$/i.exec(
      path,
    );
    if (match)
      return (
        "https://www.reddit.com/" +
        (match[1] ? "r/" + match[1] + "/" : "") +
        "comments/" +
        match[2] +
        "/" +
        (match[3] ? "_/" + match[3] + "/" : "")
      );
  }
  if (["youtube.com", "m.youtube.com", "youtu.be"].includes(host)) {
    const id =
      host === "youtu.be"
        ? path.slice(1)
        : path === "/watch"
          ? url.searchParams.get("v")
          : /^\/(?:shorts|live)\/([\w-]{11})\/?$/.exec(path)?.[1];
    const comment = url.searchParams.get("lc");
    if (id && /^[\w-]{11}$/.test(id))
      return "https://www.youtube.com/watch?v=" + id + (comment && /^[\w.-]{1,256}$/.test(comment) ? "&lc=" + comment : "");
  }
}

export function references(html: string) {
  if (!/(?:x\.com|twitter\.com|reddit\.com|youtube\.com|youtu\.be)/i.test(html)) return [];
  const $ = load(html, null, false);
  const found = new Set<string>();
  for (const link of $("a[href]")) {
    const safe = canonical($(link).attr("href") ?? "");
    if (safe) found.add(safe);
    if (found.size >= 8) break;
  }
  return [...found];
}
