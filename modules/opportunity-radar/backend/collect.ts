// 每页只请求一次。调用方将 items 和 cursor 在同一事务提交；失败时原游标可重放。
// 仓库和 HN 首次取近 90 天，后续按上次完整窗口增量。单工单、YouTube 视频逐轮核对全量。
import type { SourceKind, EvidenceKind } from "../types.ts";
import { z } from "zod";
import { mentionHosts } from "./mentions.ts";
import { collectNetwork, validateNetwork } from "./network-explore.ts";
import { collectExplore, validateExplore } from "./explore.ts";
import { collectFeedback, validateFeedback } from "./feedback.ts";
import { collectReddit, validateReddit } from "./reddit.ts";
import { collectX, validateX } from "./x-feed.ts";
import { validateYoutube, collectYoutube } from "./youtube.ts";
import { validateReview, collectReviews } from "./review-sources.ts";
import type { presetHosts } from "./collect-dns.ts";
import { CollectError, fetchApiJson as request, formatError, gone, permission } from "./collect-net.ts";
import { collectPublic, validatePublic, ghCapture, hnCapture, issue, comment, short } from "./public-sources.ts";
import { collectWeb, validateWeb } from "./web-sources.ts";
export { CollectError } from "./collect-net.ts";
import { stripTags } from "@aihot/backend/lib/text";

export interface Capture {
  kind?: EvidenceKind;
  externalId: string;
  mentionedUrls?: string[];
  detach?: boolean;
  discourseFooter?: "after-text" | "only";
  threadId: string;
  url: string;
  title: string;
  text: string;
  authorKey: string | null;
  publishedAt: string | null;
  updatedAt?: string | null;
  withdrawn?: boolean;
  resolved?: boolean;
  type: "post" | "comment";
}
export type Source = {
  kind: Exclude<SourceKind, "manual">;
  target: string;
  query: string;
  cursor: Record<string, unknown>;
  allowPublicDns?: boolean;
};
export type Options = {
  fetcher?: typeof fetch;
  now?: Date;
  youtubeKey?: string;
  reddit?: { accessToken: string; userAgent: string };
  readX?: (file: string) => Promise<string>;
  signal?: AbortSignal;
  allowPublicDns?: boolean;
  preset?: keyof typeof presetHosts;
};
export type Page = {
  items: Capture[];
  cursor: Record<string, unknown>;
  more: boolean;
  requests: number;
  note?: string;
  incomplete?: boolean;
};

function isWeb(kind: string): kind is "html" | "json" | "rss" {
  return kind === "html" || kind === "json" || kind === "rss";
}
function isPublic(kind: string): kind is "v2ex" | "linuxdo" | "bluesky" | "producthunt" {
  return kind === "v2ex" || kind === "linuxdo" || kind === "bluesky" || kind === "producthunt";
}

const repoPattern = /^([a-z\d](?:[a-z\d-]{0,37}[a-z\d])?\/[\w.-]{1,100})(?:#([1-9]\d{0,11}))?$/i;
const badText = /[\x00-\x1f\x7f]|:\/\/|^\/\//;
export function validateSource(kind: string, target: string, query: string): string | null {
  const credential =
    /(?:^|[;\s"'?&#])(?:access[_-]?token|api[_-]?key|token|secret|authorization|cookie|bearer|client[_-]?secret)\s*[:= ]\s*[^\s]+/i;
  if (credential.test(query) || (kind === "hn" && credential.test(target))) return "不能把凭据放在查询词中";
  if (kind === "network") return validateNetwork(target, query);
  if (kind === "explore") return validateExplore(target, query);
  if (kind === "x") return validateX(target, query);
  if (kind === "redditfeed" || kind === "reddit") return validateReddit(target, query);
  if (kind === "ytfeed" || kind === "appstore") return validateFeedback(kind, target, query);
  if (kind === "firefox" || kind === "wordpress") return validateReview(kind, target, query);
  if (isWeb(kind)) return validateWeb(kind, target, query);
  if (isPublic(kind)) return validatePublic(kind, target, query);
  if (typeof target !== "string" || !target.trim() || target.trim() !== target || badText.test(target))
    return "请输入目标标识，不要输入网址或首尾空格";
  if (typeof query !== "string" || query.length > 100 || query.trim() !== query || badText.test(query))
    return "筛选词须为 100 字以内的普通文字";
  if (kind === "github") {
    const parsed = repoPattern.exec(target);
    if (!parsed || /\/\.{1,2}$/.test(parsed[1])) return "请输入 owner/repo 或 owner/repo#工单号";
    if (parsed[2] && query) return "指定工单会读取完整讨论，请留空关键词";
    if (/["\\:]/.test(query)) return "GitHub 只接受普通关键词，不要填写搜索限定符";
  } else if (kind === "hnlinks") {
    if (!Object.hasOwn(mentionHosts, target)) return "请选择 X、Reddit 或 YouTube 的外部引用讨论";
  } else if (kind === "hn") {
    if (target.length > 96) return "Hacker News 搜索词不超过 96 字";
  } else if (kind === "youtube") {
    return validateYoutube(target);
  } else return "不支持该自动采集平台";
  return null;
}

const number = z.number().int().nonnegative();
const identifier = z
  .string()
  .regex(/^[\w-]{1,256}$/)
  .refine((s) => s !== "__proto__");
const stamp = z.iso.datetime({ offset: true });
const progress = z.object({
  key: z.string(),
  // 保留 ID 和帖子归属，不在游标中复制原文、作者或密钥。
  known: z.record(identifier, z.array(identifier)),
  window: z.object({ since: number, until: number, low: number, high: number, page: number }).optional(),
  end: number.optional(),
  lastCheck: identifier.optional(),
  check: identifier.optional(),
  verify: z.enum(["repository", "issue"]).optional(),
  comments: z.array(z.tuple([number.positive(), number])).optional(),
  seen: z.array(identifier).optional(),
});
type Cursor = z.infer<typeof progress>;
const matches = (s: string, query: string) => !query || s.toLowerCase().includes(query.toLowerCase());

// 冻结本轮时间上界；搜索接口最多允许 1000 个结果，超出时按时间二分，先同步较新的片段。
function searchWindow(c: Cursor, now: Date) {
  if (!c.window) {
    const until = Math.floor(now.getTime() / 1000);
    const since = c.end ? c.end - 120 : until - 90 * 86400;
    if (since >= until) throw new CollectError("temporary", "请检查系统时钟后再同步");
    c.window = { since, until, low: since, high: until, page: 0 };
  }
  return c.window;
}
function advance(c: Cursor, total: number, rows: number): boolean {
  const w = c.window!;
  if (total > 1000) {
    if (w.high - w.low < 2) throw new CollectError("invalid", "单秒结果过多，请缩小搜索范围");
    w.low = Math.floor((w.low + w.high) / 2);
    w.page = 0;
    return false;
  }
  if (w.page * 50 + rows < total) {
    if (rows !== 50) throw formatError();
    w.page++;
  } else if (w.low > w.since) {
    w.high = w.low;
    w.low = w.since;
    w.page = 0;
  } else {
    c.end = w.until;
    delete c.window;
    // 每个完整窗口额外轮查一条历史记录，捕捉已不在搜索结果中的编辑或撤回。
    const ids = Object.keys(c.known);
    if (ids.length) c.check = ids[(ids.indexOf(c.lastCheck ?? "") + 1) % ids.length];
  }
  return true;
}

async function github(s: Source, c: Cursor, opts: Options): Promise<Capture[]> {
  const [, repo, fixed] = repoPattern.exec(s.target.toLowerCase())!;
  const base = `https://api.github.com/repos/${repo}/issues/`;
  const items: Capture[] = [];
  const reconcile = (id: number, ids: string[]) => {
    const keep = new Set(ids);
    for (const old of c.known[id] ?? []) if (!keep.has(old)) items.push(ghCapture(repo, id, old));
    c.known[id] = ids;
  };
  if (c.comments?.length) {
    const [id, count] = c.comments[0];
    const seen = c.seen ?? [];
    const page = Math.floor(seen.length / 100) + 1;
    const raw = await request(new URL(`${id}/comments?per_page=100&page=${page}`, base), opts);
    const rows = z.array(comment).max(100).parse(raw);
    for (const row of rows) {
      const cid = String(row.id);
      seen.push(cid);
      items.push(ghCapture(repo, id, cid, row));
    }
    if (rows.length === 100 && seen.length < count) c.seen = seen;
    else {
      const unique = [...new Set(seen)];
      // 讨论在读取过程中变化时，保留已有证据；下一次完整快照再判断删除。
      if (unique.length === count) reconcile(id, unique);
      else c.known[id] = [...new Set([...(c.known[id] ?? []), ...unique])];
      delete c.seen;
      c.comments.shift();
    }
    return items;
  }

  const id = Number(fixed ?? c.check);
  let posts: z.infer<typeof issue>[];
  if (id) {
    // 仓库转私有同样会返回 404。先核实仓库公开，再复读工单，不能据首次 404 撤回一条而放出其余历史。
    if (c.verify === "repository") {
      const data = await request(new URL("https://api.github.com/repos/" + repo), opts);
      const project = z.object({ full_name: z.string(), private: z.literal(false) }).safeParse(data);
      if (!project.success || project.data.full_name.toLowerCase() !== repo) throw permission();
      c.verify = "issue";
      return [];
    }
    const response = await request(new URL(String(id), base), opts, id in c.known);
    if (response === gone && !fixed && c.verify !== "issue") {
      c.verify = "repository";
      return [];
    }
    delete c.verify;
    if (c.check) {
      c.lastCheck = c.check;
      delete c.check;
    }
    if (response === gone) {
      reconcile(id, []);
      delete c.known[id];
      return [...items, ghCapture(repo, id)];
    }
    const row = issue.parse(response);
    if (row.number !== id || row.pull_request) throw new CollectError("invalid", "目标不是指定的 GitHub Issue");
    posts = [row];
  } else {
    const w = searchWindow(c, opts.now ?? new Date());
    const start = new Date(w.low * 1000).toISOString().replace(".000Z", "Z");
    const end = new Date((w.high - 1) * 1000).toISOString().replace(".000Z", "Z");
    const url = new URL("https://api.github.com/search/issues");
    url.search = new URLSearchParams({
      q: `repo:${repo} is:issue updated:${start}..${end}${s.query ? ' in:title,body,comments "' + s.query + '"' : ""}`,
      sort: "updated",
      order: "desc",
      per_page: "50",
      page: String(w.page + 1),
    }).toString();
    const result = z
      .object({ total_count: number, incomplete_results: z.boolean(), items: z.array(issue) })
      .parse(await request(url, opts));
    if (result.incomplete_results) throw new CollectError("temporary", "GitHub 返回不完整结果，请稍后再试");
    if (!advance(c, result.total_count, result.items.length)) return [];
    posts = result.items.filter((t) => !t.pull_request);
  }
  for (const row of posts) {
    if (c.check === String(row.number)) {
      c.lastCheck = c.check;
      delete c.check;
    }
    items.push({
      ...ghCapture(repo, row.number, undefined, row),
      title: short(row.title, 180),
      resolved: row.state === "closed" && row.state_reason === "completed",
    });
    if (row.comments > 0) {
      c.known[row.number] ??= [];
      (c.comments ??= []).push([row.number, row.comments]);
    } else reconcile(row.number, []);
  }
  return items;
}

const nativeId = z.string().regex(/^[1-9]\d{0,15}$/);
const hnResult = z.object({
  objectID: nativeId,
  story_id: number.positive(),
  created_at: stamp,
  author: z.string().nullish(),
  comment_text: z.string().nullish(),
});
async function hn(s: Source, c: Cursor, opts: Options): Promise<Capture[]> {
  const linked = s.kind === "hnlinks" ? mentionHosts[s.target as keyof typeof mentionHosts] : undefined;
  const mentions = (item: Capture) =>
    !linked || item.mentionedUrls?.some((u) => new URL(u).hostname.replace(/^www\./, "") === linked);
  if (c.check) {
    const id = nativeId.parse(c.check);
    const data = await request(new URL(`https://hacker-news.firebaseio.com/v0/item/${id}.json`), opts);
    const story = c.known[id]?.[0];
    if (!story || !data) throw formatError();
    const row = z
      .object({
        id: number,
        deleted: z.boolean().optional(),
        dead: z.boolean().optional(),
        by: z.string().optional(),
        time: number.optional(),
        text: z.string().optional(),
      })
      .parse(data);
    if (String(row.id) !== id) throw formatError();
    c.lastCheck = id;
    delete c.check;
    if (row.deleted || row.dead) {
      delete c.known[id];
      return [hnCapture(id, story)];
    }
    if (!row.text || !row.time) throw formatError();
    const item = hnCapture(id, story, row.text, row.by, new Date(row.time * 1000).toISOString());
    if (linked && (!mentions(item) || !matches(stripTags(row.text), s.query))) {
      item.detach = true;
      delete c.known[id];
    }
    return [item];
  }

  const w = linked ? null : searchWindow(c, opts.now ?? new Date());
  const url = new URL("https://hn.algolia.com/api/v1/search_by_date");
  url.search = new URLSearchParams({
    query: linked ?? s.target,
    tags: "comment",
    ...(w ? { numericFilters: `created_at_i>=${w.low},created_at_i<${w.high}`, page: String(w.page) } : {}),
    hitsPerPage: linked ? "100" : "50",
  }).toString();
  const result = z.object({ nbHits: number, hits: z.array(hnResult) }).parse(await request(url, opts));
  if (w && !advance(c, result.nbHits, result.hits.length)) return [];
  const items: Capture[] = [];
  for (const r of result.hits) {
    // 全文过滤，入库仍只留固定摘要；同一原文经不同关键词发现不会反复触发修订。
    if (r.comment_text && matches(stripTags(r.comment_text), s.query)) {
      const item = hnCapture(r.objectID, String(r.story_id), r.comment_text, r.author, r.created_at);
      if (!mentions(item)) continue;
      c.known[item.externalId] = [item.threadId];
      items.push(item);
    }
  }
  if (linked) {
    const ids = Object.keys(c.known);
    if (ids.length) c.check = ids[(ids.indexOf(c.lastCheck ?? "") + 1) % ids.length];
  }
  return items;
}

export async function collectPage(source: Source, opts: Options = {}): Promise<Page> {
  const invalid = validateSource(source.kind, source.target, source.query);
  if (invalid) throw new CollectError("invalid", invalid);
  try {
    const shared = { fetcher: opts.fetcher, signal: opts.signal, now: opts.now };
    if (source.kind === "network") return await collectNetwork(source, shared);
    if (source.kind === "explore") return await collectExplore(source, shared);
    const allowPublicDns = source.allowPublicDns === true;
    if (source.kind === "x") return await collectX(source, { ...shared, readX: opts.readX });
    if (source.kind === "reddit" || source.kind === "redditfeed")
      return await collectReddit(source, {
        ...shared,
        allowPublicDns,
        reddit: source.kind === "reddit" ? opts.reddit : undefined,
      });
    if (source.kind === "ytfeed" || source.kind === "appstore") return await collectFeedback(source, shared);
    if (source.kind === "youtube")
      return await collectYoutube(source, { ...shared, allowPublicDns, youtubeKey: opts.youtubeKey });
    if (source.kind === "firefox" || source.kind === "wordpress") return await collectReviews(source, shared);
    if (isPublic(source.kind)) return await collectPublic(source, { ...shared, preset: source.kind });
    if (isWeb(source.kind))
      return await collectWeb(source, { ...shared, allowPublicDns: source.allowPublicDns === true });
    const key = JSON.stringify([source.kind, source.target, source.query]);
    const parsed = progress.safeParse(Object.keys(source.cursor).length ? source.cursor : { key, known: {} });
    if (!parsed.success || parsed.data.key !== key) throw new CollectError("invalid", "采集位置与来源不符，请重置进度");
    const c = parsed.data;
    const items = await { github, hn, hnlinks: hn }[source.kind](source, c, shared);
    return {
      items,
      cursor: c,
      more: !!(c.window || c.check || c.comments?.length),
      requests: 1,
      note: source.kind === "hnlinks" ? "仅核对 HN 最近 100 条搜索结果中带原帖链接的评论，不是原平台回复。" : undefined,
    };
  } catch (error) {
    if (error instanceof CollectError) throw error;
    if (opts.signal?.aborted) throw new CollectError("temporary", "已停止，保留进度");
    if (error instanceof z.ZodError || error instanceof SyntaxError) throw formatError();
    if ((error as { cause?: { code?: string } })?.cause?.code === "EBLOCKED")
      throw new CollectError(
        "temporary",
        isWeb(source.kind) && !source.allowPublicDns
          ? "未解析到可信公网地址。已拒绝私网；若仅为测试网段，可单独允许公开 DNS"
          : "来源 DNS 未能提供可信公网地址，已停止连接",
      );
    throw new CollectError("temporary", "来源连接失败或超时，已保留上次进度");
  }
}
