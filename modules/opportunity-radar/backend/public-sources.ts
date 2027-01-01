// 公开订阅和原生条目：窗口外的条目不等于已删除。只接受平台固定入口，不接受任意 URL 或凭据。
import { createHash } from "node:crypto";
import { load } from "cheerio";
import { XMLValidator } from "fast-xml-parser";
import { z } from "zod";
import { knownAuthor } from "../types.ts";
import { references } from "./mentions.ts";
import { collapseWhitespace, stripTags, truncate } from "@aihot/backend/lib/text";
import type { Capture, Options, Page, Source } from "./collect.ts";
import { CollectError, fetchPublicText } from "./collect-net.ts";

const replyTarget = /^topic:([1-9]\d{0,11})$/;
const domain = /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d])?$/i;

export function validatePublic(kind: string, target: string, query: string): string | null {
  if (typeof target !== "string" || target.trim() !== target || !target || target.length > 200)
    return "目标标识不能为空或含首尾空格";
  if (typeof query !== "string" || query.trim() !== query || query.length > 100 || /[\x00-\x1f\x7f]|:\/\//.test(query))
    return "本地筛选词仅接受 100 字以内的普通文字";
  switch (kind) {
    case "v2ex":
      return /^[a-z\d_]{1,50}$/i.test(target) || replyTarget.test(target)
        ? null
        : "请填 V2EX 节点名或 topic:话题数字编号";
    case "linuxdo":
      return /^(latest|[a-z\d_-]{1,80}\/[1-9]\d{0,9})$/i.test(target)
        ? null
        : "请填 latest 或分类缩写/编号，例如 develop/4";
    case "bluesky":
      return domain.test(target) ? null : "请填 Bluesky 公开账号，例如 bsky.app，不含 @";
    case "producthunt":
      return target === "latest" ? null : "Product Hunt 官方发布订阅请填 latest";
    default:
      return "此平台未提供自动采集，请使用授权导入";
  }
}

const invalid = () => new CollectError("invalid", "公开订阅格式异常，已停止本页，未覆盖旧记录");
const normalize = (s: string) => collapseWhitespace(s.replaceAll("\0", ""));
function author(platform: string, id?: number | string | null): string | null {
  if (!knownAuthor(id)) return null;
  return (
    platform +
    ":" +
    createHash("sha256")
      .update(platform + ":" + id)
      .digest("hex")
  );
}
function date(input?: string | number | null) {
  if (!input) return null;
  const ms = typeof input === "number" ? input * 1000 : Date.parse(input);
  return Number.isFinite(ms) && ms > 0 && ms < 8.64e15 ? new Date(ms).toISOString() : null;
}

const id = z.int().positive();
// 广域搜索和定向跟踪共用平台编号、作者口径和短摘，避免同一条原文产生两个身份。
export const short = (s: string, n = 500) => truncate(normalize(s), n);
const stamp = z.iso.datetime({ offset: true });
const ghCommon = z.object({
  user: z.object({ id: id, type: z.string().optional() }).nullish(),
  body: z.string().nullable(),
  created_at: stamp,
  updated_at: stamp,
});
export const issue = ghCommon.extend({
  number: id,
  title: z.string().min(1),
  state: z.enum(["open", "closed"]),
  state_reason: z.string().nullish(),
  comments: z.int().nonnegative(),
  pull_request: z.unknown().optional(),
});
export const comment = ghCommon.extend({ id: id });
export function ghCapture(repo: string, id: number, commentId?: string, raw?: z.infer<typeof ghCommon>): Capture {
  const threadId = `${repo}#${id}`;
  return {
    threadId,
    type: commentId ? "comment" : "post",
    externalId: commentId ? `${threadId}:${commentId}` : threadId,
    url: `https://github.com/${repo}/issues/${id}${commentId ? "#issuecomment-" + commentId : ""}`,
    title: `GitHub · ${threadId}`,
    text: short(raw?.body ?? ""),
    authorKey: author("github", raw?.user?.type === "Bot" ? null : raw?.user?.id),
    publishedAt: raw?.created_at ?? null,
    updatedAt: raw?.updated_at ?? null,
    withdrawn: !raw,
  };
}

export function hnCapture(
  id: string,
  story: string,
  text?: string | null,
  name?: string | null,
  created?: string,
): Capture {
  return {
    externalId: id,
    threadId: story,
    type: "comment",
    url: `https://news.ycombinator.com/item?id=${id}`,
    title: `Hacker News · #${story}`,
    text: short(stripTags(text ?? "")),
    authorKey: author("hn", name),
    mentionedUrls: references(text ?? ""),
    publishedAt: created ?? null,
    withdrawn: !text,
  };
}

const v2Item = z.object({
  id,
  topic_id: id.optional(),
  title: z.string().optional(),
  content: z.string().nullish(),
  content_rendered: z.string().nullish(),
  member: z.object({ id: id.optional() }).nullish(),
  member_id: id.nullish(),
  created: id,
  last_modified: z.int().nullish(),
  deleted: z.union([z.boolean(), z.literal(0), z.literal(1)]).optional(),
});
async function v2ex(target: string, options: Options): Promise<Capture[]> {
  const topic = replyTarget.exec(target)?.[1];
  const url = new URL(
    topic ? "https://www.v2ex.com/api/replies/show.json" : "https://www.v2ex.com/api/topics/show.json",
  );
  url.searchParams.set(topic ? "topic_id" : "node_name", topic ?? target);
  const rows = z.array(v2Item).parse(JSON.parse(await fetchPublicText(url, options, "application/json")));
  return rows.map((row) => {
    if (topic ? String(row.topic_id) !== topic : !row.deleted && !row.title?.trim()) throw invalid();
    const threadId = topic ?? String(row.id);
    const body = row.content || stripTags(row.content_rendered ?? "");
    return {
      externalId: topic ? "reply:" + row.id : String(row.id),
      threadId,
      type: topic ? "comment" : "post",
      url: "https://www.v2ex.com/t/" + threadId + (topic ? "#r_" + row.id : ""),
      title: topic ? "V2EX · 话题 #" + threadId : (row.title ?? ""),
      text: row.deleted ? "" : body,
      authorKey: author("v2ex", row.member?.id ?? row.member_id),
      publishedAt: date(row.created),
      updatedAt: date(row.last_modified),
      withdrawn: Boolean(row.deleted),
    };
  });
}

const bskyFeed = z.object({
  feed: z.array(
    z.object({
      reason: z.object({ $type: z.string() }).optional(),
      post: z.object({
        uri: z.string().max(320),
        author: z.object({ did: z.string() }),
        record: z.object({ text: z.string(), createdAt: z.string() }),
      }),
    }),
  ),
});
async function bluesky(target: string, options: Options): Promise<Capture[]> {
  const url = new URL("https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed");
  url.search = new URLSearchParams({ actor: target, limit: "25", filter: "posts_no_replies" }).toString();
  const { feed } = bskyFeed.parse(JSON.parse(await fetchPublicText(url, options, "application/json")));
  const posts: Capture[] = [];
  for (const { post, reason } of feed) {
    if (reason?.$type === "app.bsky.feed.defs#reasonRepost" || !post.record.text.trim()) continue;
    const parsed = /^at:\/\/(did:(?:plc|web):[a-z\d.%-]+)\/app\.bsky\.feed\.post\/([a-z\d_-]+)$/i.exec(post.uri);
    if (!parsed || parsed[1] !== post.author.did) throw invalid();
    posts.push({
      externalId: post.uri,
      threadId: post.uri,
      type: "post",
      url: "https://bsky.app/profile/" + parsed[1] + "/post/" + parsed[2],
      title: truncate(normalize(post.record.text), 80),
      text: post.record.text,
      authorKey: author("bluesky", parsed[1]),
      publishedAt: date(post.record.createdAt),
    });
  }
  return posts;
}

async function feed(kind: "linuxdo" | "producthunt", target: string, options: Options): Promise<Capture[]> {
  const products = kind === "producthunt";
  const url = new URL(
    products
      ? "https://www.producthunt.com/feed"
      : "https://linux.do/" + (target === "latest" ? "latest" : "c/" + target) + ".rss",
  );
  const xml = await fetchPublicText(url, options, "application/atom+xml, application/rss+xml, application/xml");
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) throw invalid();
  const $ = load(xml, { xml: true }, false);
  const root = products ? $.root().children("feed") : $.root().children("rss").children("channel");
  if (root.length !== 1 || !root.children("title").text().trim()) throw invalid();
  const posts: Capture[] = [];
  for (const node of root.children(products ? "entry" : "item")) {
    const item = $(node);
    const field = (name: string) => item.children(name).first().text().trim();
    const title = stripTags(field("title"));
    const href = products ? item.children('link[rel="alternate"],link:not([rel])').first().attr("href") : field("link");
    if (!href || !title) throw invalid();
    const link = new URL(href);
    if (link.protocol !== "https:" || link.host !== url.host || link.username || link.password) throw invalid();
    const nativeId = products
      ? /^tag:www\.producthunt\.com,2005:Post\/(\d+)$/.exec(field("id"))?.[1]
      : /^\/t\/(?:[^/]+\/)?(\d+)(?:\/|$)/.exec(link.pathname)?.[1];
    if (!nativeId) throw invalid();
    const text = stripTags(products ? field("summary") || field("content") : field("description"));
    posts.push({
      externalId: nativeId,
      threadId: nativeId,
      type: "post",
      url: products ? link.origin + link.pathname : "https://linux.do/t/" + nativeId,
      title: products ? "Product Hunt · " + title : title,
      text,
      authorKey: products ? null : author(kind, field("dc\\:creator")),
      publishedAt: date(field(products ? "published" : "pubDate")),
      updatedAt: products ? date(field("updated")) : null,
    });
  }
  return posts;
}

export async function collectPublic(s: Source, opts: Options): Promise<Page> {
  const { kind, target, query, cursor } = s;
  const issue = validatePublic(kind, target, query);
  if (issue) throw new CollectError("invalid", issue);
  const key = JSON.stringify([kind, target, query]);
  if (Object.keys(cursor).length && cursor.key !== key) throw new CollectError("invalid", "公开订阅进度不属于当前来源");
  try {
    const posts =
      kind === "v2ex"
        ? await v2ex(target, opts)
        : kind === "bluesky"
          ? await bluesky(target, opts)
          : kind === "linuxdo" || kind === "producthunt"
            ? await feed(kind, target, opts)
            : null;
    if (!posts) throw invalid();
    const items: Capture[] = [];
    const seen = new Set<string>();
    const needle = query.toLowerCase();
    for (const item of posts) {
      if (seen.has(item.externalId)) continue;
      seen.add(item.externalId);
      const title = normalize(item.title),
        text = normalize(item.text);
      if (!item.withdrawn && !(title + " " + text).toLowerCase().includes(needle)) continue;
      items.push({ ...item, title: truncate(title, 180), text: truncate(text, 500) });
    }
    return { items, cursor: { key }, more: false, requests: 1 };
  } catch (error) {
    if (error instanceof CollectError) throw error;
    if (
      error instanceof z.ZodError ||
      error instanceof SyntaxError ||
      (error as { code?: string }).code === "ERR_INVALID_URL"
    )
      throw invalid();
    throw new CollectError("temporary", "公开订阅读取失败，保留上次进度");
  }
}
