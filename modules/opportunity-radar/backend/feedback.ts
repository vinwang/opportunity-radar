import { createHash } from "node:crypto";
import { load } from "cheerio";
import { XMLValidator } from "fast-xml-parser";
import { z } from "zod";
import { collapseWhitespace, truncate } from "@aihot/backend/lib/text";
import type { Capture, Options, Page, Source } from "./collect.ts";
import { CollectError, fetchPublicText, formatError } from "./collect-net.ts";
import { parseReviewQuery } from "./review-sources.ts";

const store = /^([a-z]{2}):([1-9]\d{4,13})$/;
const channel = /^UC[\w-]{22}$/;
const iso = z.iso.datetime({ offset: true });
const clean = (s: string) => collapseWhitespace(s.replaceAll("\0", ""));
const has = (s: string, word: string) => s.toLowerCase().includes(word.toLowerCase());

export function validateFeedback(kind: string, target: string, query: string) {
  if (typeof target !== "string" || typeof query !== "string") return "请填写有效的目标和筛选词";
  if (kind === "appstore") {
    if (!store.test(target)) return "请填写地区与数字应用 ID，例如 us:544007664";
    if (!parseReviewQuery(query)) return "请填普通关键词，或使用 <=3:关键词 限定最高星级";
  } else {
    if (!channel.test(target)) return "请输入 UC 开头的 24 位 YouTube 频道 ID";
    if (query.length > 100 || query.trim() !== query || /[\x00-\x1f\x7f]|:\/\//.test(query))
      return "请填 100 字以内的普通关键词";
  }
  return null;
}

const label = z.object({ label: z.string() });
const reviews = z.object({
  feed: z.object({
    link: z.array(z.object({ attributes: z.object({ rel: z.string(), href: z.string() }) })),
    entry: z
      .array(
        z.object({
          "im:rating": z.object({ label: z.string().regex(/^[1-5]$/) }),
          "im:version": label.optional(),
          id: z.object({ label: z.string().regex(/^[1-9]\d{0,19}$/) }),
          updated: z.object({ label: iso }),
          title: label,
          content: label,
          author: z.object({ uri: label.optional() }).optional(),
        }),
      )
      .max(50)
      .optional(),
  }),
});

// 只读当前两页。页码漂移不等于差评删除；不跟随响应提供的地址。
async function apple(s: Source, opts: Options, key: string): Promise<Page> {
  const [, country, app] = store.exec(s.target)!;
  const { maxStars, keyword } = parseReviewQuery(s.query)!;
  const page = s.cursor.page ?? 1;
  if (page !== 1 && page !== 2) throw formatError();
  const url = new URL(
    "https://itunes.apple.com/" + country + "/rss/customerreviews/page=" + page + "/id=" + app + "/sortby=mostrecent/json",
  );
  const data = await fetchPublicText(url, { ...opts, preset: "appstore" }, "application/json");
  const { feed } = reviews.parse(JSON.parse(data));
  const rel = (name: string) => feed.link.find((l) => l.attributes.rel === name)?.attributes.href;
  if (rel("self") !== url.href) throw formatError();
  const rows = feed.entry ?? [];
  const items: Capture[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const rating = Number(row["im:rating"].label);
    const title = clean(row.title.label),
      text = clean(row.content.label);
    if (!text || rating > maxStars || !has(title + " " + text, keyword)) continue;
    const id = row.id.label;
    if (seen.has(id)) continue;
    seen.add(id);
    const author = row.author?.uri?.label;
    const version = clean(row["im:version"]?.label ?? "");
    items.push({
      externalId: app + ":" + id,
      threadId: app + ":" + id,
      type: "comment",
      url: "https://apps.apple.com/" + country + "/app/id" + app + "?see-all=reviews&reviewId=" + id,
      title: truncate(
        country.toUpperCase() + " · " + rating + " 星" + (version ? " · v" + version : "") + " · " + title,
        180,
      ),
      text: truncate(text, 500),
      // 订阅仅有更新时间，不把修订的评价当作刚发布的新需求。
      publishedAt: null,
      updatedAt: row.updated.label,
      authorKey: author ? "appstore:" + createHash("sha256").update(author).digest("hex") : null,
    });
  }
  const more = page === 1 && rows.length === 50 && !!rel("next");
  return {
    items,
    more,
    cursor: more ? { key, page: 2 } : { key },
    requests: 1,
    note: "已读取近期评价（最多两页）。商店仅提供更新时间；原文链接打开应用评价区。",
  };
}

async function releases(s: Source, opts: Options, key: string): Promise<Page> {
  const url = new URL("https://www.youtube.com/feeds/videos.xml");
  url.searchParams.set("channel_id", s.target);
  const xml = await fetchPublicText(url, { ...opts, preset: "ytfeed" }, "application/atom+xml,application/xml");
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) throw formatError();
  const $ = load(xml, { xml: true }, false);
  const root = $.root().children("feed");
  const source = root.children("yt\\:channelId").text().trim();
  if (root.length !== 1 || (source !== s.target && "UC" + source !== s.target)) throw formatError();
  const items: Capture[] = [];
  const seen = new Set<string>();
  for (const e of root.children("entry")) {
    const node = $(e);
    const field = (name: string) => node.children(name).first().text().trim();
    const video = field("yt\\:videoId");
    const title = clean(field("title"));
    if (!/^[\w-]{11}$/.test(video) || !title || field("yt\\:channelId") !== s.target) throw formatError();
    const text = clean(node.find("media\\:description").first().text());
    if (seen.has(video) || !has(title + " " + text, s.query)) continue;
    seen.add(video);
    items.push({
      externalId: video,
      threadId: video,
      type: "post",
      kind: "supply",
      url: "https://www.youtube.com/watch?v=" + video,
      title: truncate(title, 180),
      text: truncate(text, 500),
      authorKey: null,
      publishedAt: iso.parse(field("published")),
      updatedAt: iso.parse(field("updated")),
    });
  }
  return { items, cursor: { key }, more: false, requests: 1, note: "频道最新发布，仅供给，不含评论。" };
}

export async function collectFeedback(s: Source, opts: Options): Promise<Page> {
  const issue = validateFeedback(s.kind, s.target, s.query);
  if (issue) throw new CollectError("invalid", issue);
  const key = JSON.stringify([s.kind, s.target, s.query]);
  if (Object.keys(s.cursor).length && s.cursor.key !== key) throw formatError();
  return s.kind === "appstore" ? apple(s, opts, key) : releases(s, opts, key);
}
