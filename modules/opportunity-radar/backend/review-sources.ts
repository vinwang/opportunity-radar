// 两个来源都只是近期窗口。翻出窗口、星级变化或关键词未命中不等于撤回。
import { createHash } from "node:crypto";
import { load } from "cheerio";
import { XMLValidator } from "fast-xml-parser";
import { z } from "zod";
import { collapseWhitespace, stripTags, truncate } from "@aihot/backend/lib/text";
import type { Capture, Options, Page, Source } from "./collect.ts";
import { knownAuthor } from "../types.ts";
import { CollectError, fetchPublicText } from "./collect-net.ts";

export function parseReviewQuery(q: string): { maxStars: number; keyword: string } | null {
  if (typeof q !== "string" || q.length > 100 || q.trim() !== q || /[\x00-\x1f\x7f]|:\/\//.test(q)) return null;
  const filter = /^<=([1-5]):(.*)$/.exec(q);
  const keyword = (filter?.[2] ?? q).trim();
  if (/^[<>=≤≥]/.test(keyword)) return null;
  return { maxStars: Number(filter?.[1] ?? 5), keyword };
}

export function validateReview(kind: string, target: string, query: string): string | null {
  if (kind !== "firefox" && kind !== "wordpress") return "不支持的评价来源";
  if (typeof target !== "string" || !/^[a-z0-9][a-z0-9_-]{0,99}$/.test(target))
    return "请填写插件地址中的小写英文标识，例如 ublock-origin 或 woocommerce";
  return parseReviewQuery(query) ? null : "筛选词可留空，或用 <=3:关键词 筛选 1 至 3 星评价（上限 1～5）";
}

const invalid = () => new CollectError("invalid", "评价来源格式异常，未推进进度，请核对插件标识或订阅地址");
const clean = (text: string) =>
  collapseWhitespace(stripTags(text).replaceAll("\0", "")).replace(/\s+([,.;!?，。！？；])/gu, "$1");
function author(kind: string, id?: number | string) {
  if (!knownAuthor(id)) return null;
  return (
    kind +
    ":" +
    createHash("sha256")
      .update(kind + ":" + id)
      .digest("hex")
  );
}

const ratings = z.object({
  page_count: z.int().nonnegative(),
  count: z.int().nonnegative(),
  results: z
    .array(
      z.object({
        id: z.int().positive(),
        addon: z.object({ slug: z.string() }),
        created: z.iso.datetime({ offset: true }),
        score: z.int().min(1).max(5),
        body: z.string().nullable(),
        user: z.object({ id: z.int().positive() }).nullish(),
        is_deleted: z.boolean(),
        is_developer_reply: z.boolean(),
      }),
    )
    .max(50),
});

async function firefox(target: string, limit: number, page: number, opts: Options) {
  const url = new URL("https://addons.mozilla.org/api/v5/ratings/rating/");
  url.search = new URLSearchParams({
    addon: target,
    filter: "without_empty_body",
    page_size: "50",
    page: String(page),
  }).toString();
  if (limit < 5) url.searchParams.set("score", [1, 2, 3, 4, 5].slice(0, limit).join(","));
  const raw = await fetchPublicText(url, { ...opts, preset: "firefox" }, "application/json");
  let data;
  try {
    data = ratings.parse(JSON.parse(raw));
  } catch {
    throw invalid();
  }
  if (
    (!data.results.length && data.count !== 0) ||
    data.results.length > data.count ||
    (data.count && page > data.page_count)
  )
    throw invalid();
  const rows = [];
  for (const r of data.results) {
    if (r.addon.slug !== target) throw invalid();
    if (r.is_developer_reply) continue;
    const id = String(r.id);
    rows.push({
      id,
      stars: r.score,
      title: "Firefox · " + target,
      text: clean(r.body ?? ""),
      url: "https://addons.mozilla.org/en-US/firefox/addon/" + target + "/reviews/" + id + "/",
      authorKey: author("firefox", r.user?.id),
      date: r.created,
      deleted: r.is_deleted,
    });
  }
  // Never follow the server's next URL. Cap each cycle at two pages, with one transaction per page.
  return { rows, more: page === 1 && data.page_count > 1 };
}

async function wordpress(target: string, opts: Options) {
  const endpoint = new URL("https://wordpress.org/support/plugin/" + target + "/reviews/feed/");
  const xml = await fetchPublicText(endpoint, { ...opts, preset: "wordpress" }, "application/rss+xml, application/xml");
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(xml) || XMLValidator.validate(xml) !== true) throw invalid();
  const $ = load(xml, { xml: true }, false);
  const channel = $.root().children("rss").children("channel");
  if (
    channel.length !== 1 ||
    !channel.children("title").text().trim() ||
    channel.children("link").text().trim() !== endpoint.href
  )
    throw invalid();
  const rows = [];
  for (const node of channel.children("item")) {
    const field = (key: string) => $(node).children(key).first().text().trim();
    const url = field("link");
    const id = /^https:\/\/wordpress\.org\/support\/topic\/([a-z0-9_%-]+)\/$/i.exec(url)?.[1];
    // WordPress emits reply count and score as the first two paragraphs, not part of the user's review.
    const header = /^(?:Replies:\s*[\d,]+\s+)?Rating:\s*([1-5])\s+stars?\b\s*/i.exec(clean(field("description")));
    const title = clean(field("title"));
    if (!id || id.length > 300 || field("guid") !== url || !title || !header) throw invalid();
    rows.push({
      id,
      url,
      stars: Number(header[1]),
      title,
      text: header.input.slice(header[0].length),
      authorKey: author("wordpress", field("dc\\:creator")),
      date: field("pubDate"),
      deleted: false,
    });
  }
  return { rows, more: false };
}

export async function collectReviews(s: Source, opts: Options): Promise<Page> {
  const { kind, target, query, cursor } = s;
  const why = validateReview(kind, target, query);
  if (why) throw new CollectError("invalid", why);
  const { maxStars, keyword } = parseReviewQuery(query)!;
  const key = JSON.stringify([kind, target, query]);
  if (
    Object.keys(cursor).length &&
    (cursor.key !== key || (cursor.page !== 1 && !(kind === "firefox" && cursor.page === 2)))
  )
    throw new CollectError("invalid", "评价进度与当前来源不一致，请重置进度");
  const { rows, more } =
    kind === "firefox"
      ? await firefox(target, maxStars, cursor.page === 2 ? 2 : 1, opts)
      : await wordpress(target, opts);
  const needle = keyword.toLowerCase();
  const items = new Map<string, Capture>();
  for (const row of rows) {
    if (
      !row.deleted &&
      (!row.text ||
        row.stars > maxStars ||
        !((kind === "firefox" ? "" : row.title + " ") + row.text).toLowerCase().includes(needle))
    )
      continue;
    const ms = Date.parse(row.date);
    if (!Number.isFinite(ms)) throw invalid();
    const item: Capture = {
      externalId: row.id,
      threadId: row.id,
      type: "post",
      url: row.url,
      title: row.deleted ? "" : truncate(row.stars + "/5 星 · " + row.title, 180),
      text: row.deleted ? "" : truncate(row.text, 500),
      authorKey: row.deleted ? null : row.authorKey,
      publishedAt: new Date(ms).toISOString(),
      withdrawn: row.deleted,
    };
    if (!items.get(row.id)?.withdrawn) items.set(row.id, item);
  }
  return { items: [...items.values()], cursor: { key, page: more ? 2 : 1 }, more, requests: 1 };
}
