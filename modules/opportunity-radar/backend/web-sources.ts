// Single-response public feeds. Missing items on a rolling page do not prove removal.
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { XMLParser } from "fast-xml-parser";
import { z } from "zod";
import { stripTags, truncate } from "@aihot/backend/lib/text";
import { identityKeyForUrl } from "@aihot/backend/lib/url";
import { readPublicationDate } from "@aihot/backend/sources/dates";
import type { Capture, Options, Page, Source } from "./collect.ts";
import { CollectError, fetchPublicText, validatePublicUrl } from "./collect-net.ts";
import { knownAuthor } from "../types.ts";
import { validLink } from "./schema.ts";

const python = resolve(import.meta.dirname, "../../../.data/opportunity-radar/python/bin/python3");
const extractor = resolve(import.meta.dirname, "scrapling_extract.py");
const invalid = (message: string) => new CollectError("invalid", message);
const missing = () => invalid("未安装项目专用的 Scrapling 解析器，请先按使用说明安装");
let ready: boolean | undefined;
export function isScraplingReady(): boolean {
  if (!existsSync(python) || !existsSync(extractor)) return false;
  return (ready ??=
    spawnSync(python, ["-I", "-B", extractor, "--probe"], {
      timeout: 5000,
      killSignal: "SIGKILL",
      stdio: "ignore",
      env: { LANG: "en_US.UTF-8" },
    }).status === 0);
}

const keyword = z
  .string()
  .trim()
  .max(100)
  .regex(/^[^\x00-\x1f]*$/)
  .default("");
const field = z
  .string()
  .trim()
  .max(120)
  .regex(/^[\w-]+(?:\.[\w-]+){0,7}$/)
  .refine((s) => !s.split(".").some((k) => ["__proto__", "prototype", "constructor"].includes(k)));
const jsonMapping = z.strictObject({
  items: field.optional(),
  title: field.default("title"),
  url: field.default("url"),
  id: field.default("id"),
  text: field.default("text"),
  date: field.default("publishedAt"),
  author: field.default("author"),
  thread: field.optional(),
  updated: field.default("updatedAt"),
  price: field.optional(),
  keyword,
});
// A small CSS subset keeps expensive pseudo-classes, script and XPath out of the parser.
const selector = z
  .string()
  .trim()
  .max(140)
  .refine((s) => {
    const steps = s.replace(/\s*>\s*/g, ">").split(/>|\s+/);
    return steps.length <= 6 && steps.every((part) => /^[.#]?[A-Za-z_][\w-]*(?:[.#][A-Za-z_][\w-]*)*$/.test(part));
  });
const htmlMapping = z.strictObject({
  item: selector,
  title: selector,
  url: z.union([selector, z.literal("@page")]),
  text: selector.optional(),
  author: selector.optional(),
  date: selector.optional(),
  updated: selector.optional(),
  price: selector.optional(),
  keyword,
});

function settings(kind: string, input: string) {
  if (kind === "rss") return { type: "rss" as const, keyword: keyword.parse(input) };
  const config: unknown = input ? JSON.parse(input) : {};
  if (kind === "json") return { type: "json" as const, ...jsonMapping.parse(config) };
  if (kind === "html") return { type: "html" as const, ...htmlMapping.parse(config) };
  throw invalid("不支持该信源类型");
}

export function validateWeb(kind: string, target: string, query: string): string | null {
  if (typeof target !== "string" || target.length > 2048 || /[\s\\]/.test(target) || !/^https:\/\//i.test(target))
    return "请填写无凭据的公开 HTTPS 列表地址";
  const url = URL.parse(target);
  if (!url) return "列表地址格式不正确";
  const why = validatePublicUrl(url);
  if (why) return why;
  if (typeof query !== "string" || query.length > 1500) return "配置最多 1500 字符";
  try {
    settings(kind, query);
  } catch {
    return kind === "rss"
      ? "过滤词须为 100 字以内的单行文字"
      : kind === "html"
        ? "请提供 item、title、url 的 JSON 配置，仅支持标签、类、ID、子代或后代选择器"
        : "请核对 JSON 字段映射；使用点分路径，可省略顶层数组的 items";
  }
  return null;
}

type Row = {
  title: string;
  url: string;
  id?: string;
  text?: string;
  date?: string;
  author?: string;
  thread?: string;
  updated?: string;
  price?: string;
};
type Dict = Record<string, unknown>;
const object = (v: unknown): Dict => (v && typeof v === "object" && !Array.isArray(v) ? (v as Dict) : {});
const list = (v: unknown): unknown[] => (v == null ? [] : Array.isArray(v) ? v : [v]);
const scalar = (v: unknown) =>
  typeof v === "string" ? v.trim() : typeof v === "number" && Number.isSafeInteger(v) ? String(v) : "";
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const clean = (s: string) =>
  stripTags(s.slice(0, 16384).replaceAll("\0", ""))
    .replace(/https?:\/\/\S+/gi, "…")
    .trim();

const topicPath = /^\/t\/(?:[^/]+\/)?([1-9]\d*)\/?$/;
function forumBody(raw: string, link: URL) {
  if (!topicPath.test(link.pathname)) return;
  const footer =
    /<p><small>\d+ posts? - \d+ participants?<\/small><\/p>\s*<p><a href="([^"<>]+)">Read full topic<\/a><\/p>\s*$/.exec(
      raw,
    );
  if (footer && footer[1] === link.href) return clean(raw.slice(0, footer.index));
}

// 论坛改标题会换掉 URL 中的文字，只有同一站点的原生 GUID 和两个帖号完全相符才接受。
export function sameForumTopic(previous: string, item: Capture) {
  if (!item.discourseFooter || item.type !== "post" || item.threadId !== item.externalId) return false;
  const a = URL.parse(previous),
    b = URL.parse(item.url);
  if (!a || !b || a.origin !== b.origin || a.search || a.hash || b.search || b.hash) return false;
  const id = topicPath.exec(b.pathname)?.[1];
  return (
    !!id &&
    topicPath.exec(a.pathname)?.[1] === id &&
    item.externalId === digest(b.origin).slice(0, 16) + ":" + b.hostname + "-topic-" + id
  );
}

export const deletedTopic = "(topic deleted by author)";
export function isTopicNotice(item: Capture) {
  return item.text === deletedTopic && sameForumTopic(item.url, item);
}

// 旧短摘可能在统计行中间截断。只接受能用原有截断规则精确还原的旧页脚。
export function hasOldForumFooter(before: string, body: string) {
  const prefix = body ? body + " " : "";
  if (!before.startsWith(prefix)) return false;
  const counts = /^\d+ posts? - (\d+)\b/.exec(before.slice(prefix.length));
  if (!counts) return false;
  const label = counts[1] === "1" ? "participant" : "participants";
  return truncate(prefix + counts[0] + " " + label + " Read full topic", 500) === before;
}

function timestamp(value?: string): string | null {
  if (!value) return null;
  if (/^\d{10}(?:\d{3})?$/.test(value)) return new Date(Number(value) * (value.length === 10 ? 1000 : 1)).toISOString();
  return readPublicationDate(value.slice(0, 150), "+00:00").publishedAt?.toISOString() ?? null;
}

function jsonRows(body: string, mapping: z.output<typeof jsonMapping>): Row[] {
  function at(obj: unknown, path: string) {
    let node = obj;
    for (const key of path.split(".")) {
      if (!node || typeof node !== "object" || !Object.hasOwn(node, key)) return undefined;
      node = (node as Dict)[key];
    }
    return node;
  }
  function priceAt(v: unknown) {
    return typeof v === "number" && Number.isFinite(v) ? String(v) : scalar(v);
  }
  let doc: unknown;
  try {
    doc = JSON.parse(body);
  } catch {
    throw invalid("响应不是合法 JSON；请检查权限和接口地址");
  }
  const rows = mapping.items ? at(doc, mapping.items) : doc;
  if (!Array.isArray(rows)) throw invalid("未找到条目数组，请核对 items 字段路径");
  if (rows.length > 250) throw invalid("单页超过 250 条，请限制接口返回条数");
  return rows.map((row) => ({
    title: scalar(at(row, mapping.title)),
    url: scalar(at(row, mapping.url)),
    id: scalar(at(row, mapping.id)),
    text: scalar(at(row, mapping.text)),
    author: scalar(at(row, mapping.author)),
    date: scalar(at(row, mapping.date)),
    thread: mapping.thread ? scalar(at(row, mapping.thread)) : undefined,
    updated: scalar(at(row, mapping.updated)),
    price: mapping.price ? priceAt(at(row, mapping.price)) : undefined,
  }));
}

const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  parseTagValue: false,
  trimValues: true,
  cdataPropName: "#cdata",
  maxNestedTags: 64,
  stopNodes: ["feed.entry.title[type=xhtml]", "feed.entry.summary[type=xhtml]", "feed.entry.content[type=xhtml]"],
});
function rssRows(body: string, base: URL): Row[] {
  const message = "无法识别 RSS/Atom，请检查是否为订阅、登录页或验证页";
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(body)) throw invalid(message);
  let doc: Dict;
  try {
    doc = object(xml.parse(body, true));
  } catch {
    throw invalid(message);
  }
  const atom = Object.hasOwn(doc, "feed");
  const channel = atom ? doc.feed : (object(doc.rss).channel ?? doc["rdf:RDF"]);
  if (!channel || typeof channel !== "object") throw invalid(message);
  const feed = object(channel);
  const get = (v: unknown) => {
    const first = Array.isArray(v) ? v[0] : v;
    return scalar(first) || scalar(object(first)["#cdata"]) || scalar(object(first)["#text"]);
  };
  const root = URL.parse(get(feed["@xml:base"]), base);
  if (!root) throw invalid(message);
  return list(atom ? feed.entry : feed.item).map((node) => {
    const x = object(node);
    const alternate = list(x.link)
      .map(object)
      .find((a) => a["@href"] && (!a["@rel"] || a["@rel"] === "alternate"));
    const native = get(atom ? x.id : x.guid);
    const href = get(alternate?.["@href"]) || get(x.link) || (/^https:\/\//i.test(native) ? native : "");
    const linkBase = URL.parse(get(x["@xml:base"]), root);
    return {
      title: get(x.title),
      url: href && linkBase ? (URL.parse(href, linkBase)?.href ?? "") : "",
      id: native,
      text: get(x.summary) || get(x.description) || get(x["content:encoded"]) || get(x.content),
      author: get(object(x.author).name) || get(x["dc:creator"]) || get(x.author),
      date: get(x.pubDate) || get(x.published) || get(x["dc:date"]),
      updated: get(x.updated),
    };
  });
}

async function htmlRows(body: string, fields: z.output<typeof htmlMapping>, signal?: AbortSignal): Promise<Row[]> {
  if (/<title[^>]*>[^<]*(?:just a moment|access denied|captcha|人机验证|访问受限|sign in|login required)/i.test(body))
    throw new CollectError("permission", "受限页面，未读取或绕过验证");
  return new Promise((ok, fail) => {
    const child = execFile(
      python,
      ["-I", "-B", extractor],
      {
        timeout: 9000,
        maxBuffer: 2 * 1024 * 1024,
        killSignal: "SIGKILL",
        env: { LANG: "en_US.UTF-8" },
        signal,
      },
      (err, stdout) => {
        if (err) {
          if (err.code === "ENOENT" || err.code === 3) fail(missing());
          else if (err.code === 4) fail(invalid("无匹配条目或超过 250 条；请检查静态 HTML 和条目选择器"));
          else if (err.killed || signal?.aborted) fail(new CollectError("temporary", "HTML 解析超时或中断"));
          else fail(invalid("Scrapling 无法解析当前页面，请核对静态 HTML 与选择器"));
          return;
        }
        try {
          ok(JSON.parse(stdout) as Row[]);
        } catch {
          fail(invalid("Scrapling 返回格式异常"));
        }
      },
    );
    child.stdin?.on("error", () => {
      /* close handler reports parser errors without page contents */
    });
    child.stdin?.end(JSON.stringify({ html: body, fields }));
  });
}

export async function collectWeb(s: Source, opts: Options): Promise<Page> {
  const problem = validateWeb(s.kind, s.target, s.query);
  if (problem) throw invalid(problem);
  const base = new URL(s.target);
  const config = settings(s.kind, s.query);
  if (config.type === "html" && !isScraplingReady()) throw missing();
  const accept = {
    rss: "application/rss+xml, application/atom+xml, application/xml",
    json: "application/json",
    html: "text/html",
  };
  const body = await fetchPublicText(base, opts, accept[config.type]);
  if (Buffer.byteLength(body) > 3 * 1024 * 1024) throw invalid("列表超过 3 MB，请换用更小的公开页面");
  const rows =
    config.type === "rss"
      ? rssRows(body, base)
      : config.type === "json"
        ? jsonRows(body, config)
        : await htmlRows(body, config, opts.signal);
  if (rows.length > 250) throw invalid("单页超过 250 条，请选择更小的订阅");
  const whole = config.type === "html" && config.url === "@page";
  if (whole && rows.length !== 1) throw invalid("@page 要求恰好匹配一条，请缩小 item 的选择范围");
  const result = new Map<string, Capture>();
  // 同一站点的分类页和全站流会同时包含同一记录。分页路径不是身份的一部分。
  const scope = digest(base.origin).slice(0, 16);
  const key = (id: string) => `${scope}:${/^[\w.-]{1,150}$/.test(id) ? id : digest(id)}`;
  let valid = 0;
  for (const row of rows) {
    const title = clean(row.title);
    const url = whole ? base : row.url && URL.parse(row.url, base);
    if (!title || !url || !validLink(url.href) || url.href.length > 2000 || (!whole && url.href === base.href))
      continue;
    if (config.type !== "rss" && url.origin !== base.origin) continue;
    if (row.thread !== undefined && (!row.thread || !row.id)) continue;
    const price = clean(row.price ?? "");
    const content = config.type === "rss" && base.origin === url.origin ? forumBody(row.text ?? "", url) : undefined;
    const text = [price && `价格：${price}`, content ?? clean(row.text ?? "")].filter(Boolean).join(" · ");
    valid++;
    if (config.keyword && !`${title} ${text}`.toLowerCase().includes(config.keyword.toLowerCase())) continue;
    const identity = identityKeyForUrl(url.href, { keepFragment: true })!;
    // Pages may show several comments as anchors. Count their parent page only once.
    const id = (row.thread ? "comment:" : "") + key(whole ? identity : row.id || identity);
    const threadId = row.thread ? key(row.thread) : url.hash ? key(identityKeyForUrl(url.href)!) : id;
    const previous = result.get(id);
    if (previous) {
      if (identityKeyForUrl(previous.url, { keepFragment: true }) !== identity)
        throw invalid("同一条目标识指向不同原文，请检查原生 ID 映射");
      continue;
    }
    result.set(id, {
      externalId: id,
      threadId,
      type: row.thread ? "comment" : "post",
      ...(price ? { kind: "supply" as const } : {}),
      discourseFooter: content === undefined ? undefined : content ? "after-text" : "only",
      title: truncate(title, 180),
      url: url.href,
      text: truncate(text || title, 500),
      authorKey: knownAuthor(row.author) ? digest(base.origin + ":" + row.author) : null,
      publishedAt: timestamp(row.date),
      updatedAt: timestamp(row.updated),
    });
  }
  if (rows.length && config.type !== "rss" && config.price && !rows.some((r) => r.price))
    throw invalid("未找到已配置的价格字段，请检查页面或字段映射");
  if (rows.length && !valid)
    throw invalid("未匹配到可回查条目，请核对标题和 HTTPS 原文链接；网页和 JSON 仅接收同源链接");
  return { items: [...result.values()], cursor: {}, more: false, requests: 1 };
}
