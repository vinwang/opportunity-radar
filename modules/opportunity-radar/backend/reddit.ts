import { createHash } from "node:crypto";
import { load } from "cheerio";
import { XMLValidator } from "fast-xml-parser";
import { z } from "zod";
import { collapseWhitespace, stripTags, truncate } from "@aihot/backend/lib/text";
import type { Capture, Options, Page, Source } from "./collect.ts";
import { knownAuthor } from "../types.ts";
import { CollectError, fetchPublicText, fetchRedditJson, formatError } from "./collect-net.ts";

const targetPattern = /^r\/([a-z0-9][a-z0-9_]{1,20})\/(new|hot|comments(?:\/([a-z0-9]{1,16}))?)$/i;
const nativeId = /^t([13])_([a-z0-9]{1,16})$/i;
const removed = /^\[\s*(?:deleted|removed|removed by (?:reddit|moderators?))\s*\]$/i;

export function validateReddit(target: string, query: string): string | null {
  const match = typeof target === "string" && targetPattern.exec(target);
  if (!match || /^(all|popular|friends|mod|random|randnsfw)$/i.test(match[1]) || /[\r\n]/.test(target))
    return "请填单个社区：r/SaaS/new、r/SaaS/hot、r/SaaS/comments 或 r/SaaS/comments/帖子ID";
  if (typeof query !== "string" || query.trim() !== query || query.length > 100 || /[\x00-\x1f\x7f]|:\/\//.test(query))
    return "Reddit 筛选仅接受 100 字以内的本地关键词";
  return null;
}

function authorKey(name: string) {
  const user = name
    .trim()
    .replace(/^\/?u\//i, "")
    .toLowerCase();
  if (!/^[a-z\d_-]{1,32}$/.test(user) || user === "automoderator" || !knownAuthor(user)) return null;
  return (
    "reddit:" +
    createHash("sha256")
      .update("reddit:" + user)
      .digest("hex")
  );
}

function date(value?: string | number) {
  const ms = typeof value === "number" ? value * 1000 : Date.parse(value ?? "");
  return Number.isFinite(ms) && ms > 0 && ms < 8.64e15 ? new Date(ms).toISOString() : null;
}

function plain(input: string) {
  return collapseWhitespace(
    input
      .replaceAll("\0", "")
      .replace(
        /(?:https?:\/\/(?:www\.|old\.)?reddit\.com)?\/(?:u|user)\/[a-z\d_-]+|(?:^|\s)u\/[a-z\d_-]+/gi,
        " [匿名]",
      ),
  );
}

type Raw = {
  id: string;
  root?: string;
  author?: string;
  title?: string;
  body: string;
  permalink?: string;
  published?: string | number;
  updated?: string | number;
  deleted?: boolean;
};

// 只信官方链接中的社区、原帖和回复 ID。统一重建地址，丢弃跟踪、作者和外部跳转。
function permalinkIds(link: string, sub: string) {
  if (!/^(?:https:\/\/(?:www\.|old\.)?reddit\.com)?\/(?:r\/|comments\/)/i.test(link)) throw formatError();
  const url = new URL(link, "https://www.reddit.com");
  const path = /^\/(?:r\/(\w+)\/)?comments\/([a-z0-9]{1,16})(?:\/[^/]+)?(?:\/([a-z0-9]{1,16}))?\/?$/i.exec(
    url.pathname,
  );
  if (!path || (path[1] && path[1].toLowerCase() !== sub)) throw formatError();
  return { root: "t3_" + path[2].toLowerCase(), reply: path[3]?.toLowerCase() };
}

function capture(raw: Raw, sub: string, mode: string, fixed?: string): Capture {
  const id = nativeId.exec(raw.id);
  if (!id) throw formatError();
  const comment = id[1] === "1";
  const link = raw.permalink ? permalinkIds(raw.permalink, sub) : null;
  const root = (comment ? raw.root || link?.root : raw.id)?.toLowerCase();
  if (
    !root ||
    !/^t3_[a-z0-9]{1,16}$/.test(root) ||
    (link && link.root !== root) ||
    (fixed && "t3_" + fixed !== root) ||
    (!fixed && (mode === "comments") !== comment) ||
    (link?.reply && (!comment || id[2].toLowerCase() !== link.reply))
  )
    throw formatError();

  const body = plain(raw.body);
  const title = comment ? "Reddit · r/" + sub + " · " + root : plain(raw.title ?? "");
  const withdrawn = !!raw.deleted || removed.test(body) || (!comment && removed.test(title));
  if (!withdrawn && (!title || (comment && !body))) throw formatError();
  return {
    externalId: raw.id.toLowerCase(),
    threadId: root,
    type: comment ? "comment" : "post",
    url:
      "https://www.reddit.com/r/" +
      sub +
      "/comments/" +
      root.slice(3) +
      "/" +
      (comment ? "_/" + id[2].toLowerCase() + "/" : ""),
    title: withdrawn ? "" : truncate(title, 180),
    text: withdrawn ? "" : truncate(body || title, 500),
    authorKey: withdrawn ? null : authorKey(raw.author ?? ""),
    publishedAt: date(raw.published),
    updatedAt: date(raw.updated),
    withdrawn,
  };
}

function atom(xml: string): Raw[] {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) throw formatError();
  const $ = load(xml, { xml: true }, false);
  const root = $.root().children("feed");
  if (root.length !== 1 || !root.children("title").text().trim()) throw formatError();
  const rows: Raw[] = [];
  for (const node of root.children("entry")) {
    const entry = $(node);
    const field = (key: string) => entry.children(key).first().text().trim();
    const permalink = entry.children('link[rel="alternate"],link:not([rel])').first().attr("href");
    if (!permalink) throw formatError();
    // 去掉 Atom 中 submitted by / [link] 等署名尾注，评论标题也可能含作者名。
    const content = field("content") || field("summary");
    const body = content.split(/<!--\s*SC_OFF\s*-->/i, 2).at(-1)!;
    const text = body.split(/<!--\s*SC_ON\s*-->|(?:\s+|^)submitted by\s*<a\b/i, 1)[0];
    rows.push({
      id: field("id"),
      title: stripTags(field("title")),
      body: stripTags(text),
      author: entry.children("author").children("name").text().trim(),
      permalink,
      published: field("published"),
      updated: field("updated"),
    });
  }
  return rows;
}

const listing = z.object({
  kind: z.literal("Listing"),
  data: z.object({ children: z.array(z.object({ kind: z.enum(["t1", "t3", "more"]), data: z.unknown() })) }),
});
const entity = z.object({
  id: z.string().regex(/^[a-z0-9]{1,16}$/i),
  name: z.string().optional(),
  subreddit: z.string().optional(),
  title: z.string().optional(),
  author: z.string().nullish(),
  body: z.string().nullish(),
  selftext: z.string().nullish(),
  permalink: z.string().optional(),
  link_id: z.string().optional(),
  parent_id: z.string().optional(),
  created_utc: z.number().nullish(),
  edited: z.union([z.number(), z.literal(false)]).nullish(),
  removed_by_category: z.string().nullish(),
  removed: z.boolean().nullish(),
  replies: z.unknown().optional(),
});

function fromListing(payload: unknown, sub: string, fixed?: string) {
  const rows: Raw[] = [];
  let partial = false;
  function visit(input: unknown, root?: string, depth = 0, parentId?: string) {
    if (depth > 30) throw formatError();
    for (const child of listing.parse(input).data.children) {
      if (child.kind === "more") {
        partial = true;
        continue;
      }
      const d = entity.parse(child.data);
      const id = child.kind + "_" + d.id.toLowerCase();
      if ((d.name && d.name.toLowerCase() !== id) || (d.subreddit && d.subreddit.toLowerCase() !== sub))
        throw formatError();
      if (parentId && (child.kind !== "t1" || (d.parent_id && parentId !== d.parent_id))) throw formatError();
      const parent = d.parent_id?.startsWith("t3_") ? d.parent_id : undefined;
      const thread = child.kind === "t3" ? id : d.link_id || root || parent;
      if ((parent && parent !== thread) || (root && root !== thread)) throw formatError();
      const body = child.kind === "t3" ? d.selftext : d.body;
      rows.push({
        id,
        root: thread,
        title: d.title,
        body: body ?? "",
        author: d.author ?? undefined,
        permalink: d.permalink,
        published: d.created_utc ?? undefined,
        updated: d.edited || undefined,
        deleted: !!(d.removed_by_category || d.removed),
      });
      if (d.replies) visit(d.replies, thread, depth + 1, id);
    }
  }
  if (fixed) {
    if (!Array.isArray(payload) || payload.length !== 2) throw formatError();
    const root = "t3_" + fixed;
    visit(payload[0], root);
    if (rows.length !== 1 || rows[0].id !== root) throw formatError();
    visit(payload[1], root);
  } else visit(payload);
  return { rows, partial };
}

export async function collectReddit(source: Source, opts: Options): Promise<Page> {
  const { kind, target, query, cursor } = source;
  const invalid = validateReddit(target, query);
  if (invalid || (kind !== "reddit" && kind !== "redditfeed"))
    throw new CollectError("invalid", invalid ?? "错误的 Reddit 来源类型");
  const key = JSON.stringify([kind, target, query]);
  if (Object.keys(cursor).length && cursor.key !== key) throw new CollectError("invalid", "Reddit 进度与订阅不匹配");
  const [, sub, mode, fixed] = targetPattern.exec(target.toLowerCase())!;
  const path = "/r/" + target.split("/")[1] + "/" + mode;
  let rows: Raw[];
  let note: string;
  let incomplete = false;
  if (kind === "redditfeed") {
    const url = new URL("https://www.reddit.com" + path + "/.rss");
    const xml = await fetchPublicText(
      url,
      { fetcher: opts.fetcher, signal: opts.signal, preset: "redditfeed", allowPublicDns: opts.allowPublicDns },
      "application/atom+xml",
    );
    rows = atom(xml);
    note = "仅 Atom 当前窗口，非完整历史或评论树";
  } else {
    const url = new URL("https://oauth.reddit.com" + path);
    url.searchParams.set("limit", "100");
    url.searchParams.set("raw_json", "1");
    if (fixed) url.searchParams.set("sort", "new");
    const parsed = fromListing(await fetchRedditJson(url, opts), sub, fixed);
    rows = parsed.rows;
    incomplete = parsed.partial;
    note = parsed.partial ? "含 more 占位，仅可见评论，未取折叠或省略的分支" : "仅当前一页可见记录，非完整历史";
  }

  // 滚动窗口漏项不能证明删除。明确删除标记须绕过筛选，并优先于同页的旧副本。
  const items = new Map<string, Capture>();
  const needle = query.toLowerCase();
  for (const row of rows) {
    const item = capture(row, sub, mode, fixed);
    if (items.get(item.externalId)?.withdrawn) continue;
    const searchable = item.type === "post" ? [row.title, row.body].join(" ") : row.body;
    if (!item.withdrawn && !plain(searchable).toLowerCase().includes(needle)) continue;
    items.set(item.externalId, item);
  }
  return { items: [...items.values()], cursor: { key }, requests: 1, more: false, note, incomplete };
}
