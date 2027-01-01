import { createHash } from "node:crypto";
import { z } from "zod";
import { stripTags, truncate } from "@aihot/backend/lib/text";
import { CollectError, fetchPublicText, formatError } from "./collect-net.ts";
import type { Capture, Options, Page, Source } from "./collect.ts";

// 目录决定在线站点和翻页，只有已核实的实务社区能进轮转。不访问已有 RSS 的 Stack Overflow 和 Meta。
const communities = [
  "graphicdesign",
  "webapps",
  "pm",
  "writing",
  "video",
  "photo",
  "ux",
  "music",
  "gis",
  "webmasters",
  "freelancing",
  "blender",
  "gardening",
  "travel",
  "sustainability",
  "opendata",
  "salesforce",
  "magento",
  "sound",
  "softwarerecs",
  "ebooks",
  "3dprinting",
  "woodworking",
  "civicrm",
  "communitybuilding",
  "coffee",
  "crafts",
  "languagelearning",
  "literature",
] as const;
type Site = (typeof communities)[number];
const origin = (site: Site) => "https://" + site + ".stackexchange.com";

export function validateNetwork(target: string, query: string): string | null {
  return target === "discover" && query === "" ? null : "跨站探索从实务社区目录自动选站，无需填入网址或关键词";
}

const number = z.int().nonnegative();
const id = z.int().positive();
const cursor = z.strictObject({
  key: z.string(),
  page: id.max(20),
  cycle: number,
  remaining: z.array(z.enum(communities)).max(2),
});
const result = z.object({
  backoff: number.optional(),
  quota_remaining: number.optional(),
  error_id: id.optional(),
  has_more: z.boolean().optional(),
  items: z.array(z.unknown()).max(100).optional(),
});
const directory = z.object({
  site_url: z.string(),
  api_site_parameter: z.string(),
  site_type: z.string(),
  site_state: z.string(),
});
const time = id.max(4102444800);
const question = z.object({
  question_id: id,
  link: z.string(),
  title: z.string().trim().min(1),
  body: z.string(),
  creation_date: time,
  last_edit_date: time.optional(),
  accepted_answer_id: id.optional(),
  closed_date: time.optional(),
  owner: z.object({ account_id: z.int().optional(), user_id: z.int().optional() }).nullish(),
  tags: z.array(z.string()).optional(),
});

async function request(url: URL, opts: Options) {
  const text = await fetchPublicText(url, { ...opts, preset: "network" }, "application/json");
  const data = result.parse(JSON.parse(text));
  // API 在 HTTP 200 包装内也会要求 backoff。沿用平台级冷却，不丢失本页游标。
  const exhausted = data.quota_remaining === 0;
  if (data.backoff || exhausted || data.error_id === 502) {
    const now = (opts.now ?? new Date()).getTime();
    const delay = Math.max((data.backoff ?? 60) * 1000, exhausted ? 86400_000 : 0);
    if (!Number.isFinite(new Date(now + delay).getTime())) throw formatError();
    throw new CollectError(
      "rate",
      exhausted ? "Stack Exchange 匿名配额已用尽" : "Stack Exchange 要求暂停读取",
      new Date(now + delay).toISOString(),
    );
  }
  if (data.error_id || data.quota_remaining === undefined || data.has_more === undefined || !data.items)
    throw formatError();
  return { items: data.items, more: data.has_more, quota: data.quota_remaining };
}

const sensitive =
  /\b(?:security|passwords?|credentials?|exploit\w*|penetration testing|malware|hack(?:ed|ing)?|bypass|crack\w*|crypto\w*|encrypt\w*|decrypt\w*|medical|medicine|cancer|clinical|diagnosis|vaccin\w*|biology|genetic\w*|viruses?|bacteri\w*|adult|sex\w*|porn\w*|children?|minor|suicid\w*|weapons?|firearms?|explosive\w*|elections?|politic\w*|warfare|military)\b/i;
const task =
  /\b(?:manually|repetitive|tedious|time.consuming|automat\w*|batch|bulk|every (?:time|week|day|month)|spend (?:\d+ )?hours?|workflow|migrat\w*|alternatives?|switch(?:ed|ing)? (?:to|from)|(?:looking for|recommend|need|find) (?:an? |some )?(?:software|app|tool|plugin|service)|(?:cost|price|subscription|pay|paid|budget)|(?:how (?:do|can) i|how to|i (?:need|want|have|would like) to) (?:convert|customize|create|schedule|combine|track|process|extract|resize|align|manage|compare|sync|share|print|record|remove|clean|edit|export|import|move|replace|merge|copy|sort|organize|filter|calculate|collect|transfer|display|format|upload|download|save|recover|generate)\w*)\b/i;
const clean = (s: string) =>
  stripTags(s.replaceAll("\0", "").replace(/<(pre|code|blockquote)\b[^>]*>[\s\S]*?<\/\1>/gi, " "))
    .replace(/(?:https?:\/\/|www\.)\S+|[\w.+-]*@[\w.-]+|\b\d[\d .()-]{8,}\d\b/gi, "…")
    .trim();

function parseQuestions(site: Site, rows: unknown[]) {
  const items = new Map<number, Capture>();
  for (const row of z.array(question).max(30).parse(rows)) {
    const url = URL.parse(row.link);
    const ref = /^\/(?:questions|q)\/([1-9]\d*)(?:\/|$)/.exec(url?.pathname ?? "");
    if (
      !url ||
      url.origin !== origin(site) ||
      !row.link.startsWith(url.origin + "/") ||
      ref?.[1] !== String(row.question_id)
    )
      throw formatError();
    const title = clean(row.title),
      body = clean(row.body);
    const words = title + " " + body;
    if (!title || !body || sensitive.test(words + " " + (row.tags ?? []).join(" ")) || !task.test(words)) continue;
    const { account_id, user_id } = row.owner ?? {};
    const person =
      account_id && account_id > 0 ? "account:" + account_id : user_id && user_id > 0 ? site + ":" + user_id : null;
    const key = site + ":" + row.question_id;
    items.set(row.question_id, {
      type: "post",
      externalId: key,
      threadId: key,
      url: origin(site) + "/questions/" + row.question_id,
      title: truncate("[" + site + "] " + title, 180),
      text: truncate(body, 500),
      authorKey: person
        ? "network:" +
          createHash("sha256")
            .update("network:" + person)
            .digest("hex")
        : null,
      publishedAt: new Date(row.creation_date * 1000).toISOString(),
      updatedAt: row.last_edit_date ? new Date(row.last_edit_date * 1000).toISOString() : null,
      resolved: !!(row.accepted_answer_id || row.closed_date),
    });
  }
  return [...items.values()];
}

export async function collectNetwork(s: Source, opts: Options): Promise<Page> {
  const invalid = validateNetwork(s.target, s.query);
  if (invalid || s.kind !== "network") throw new CollectError("invalid", invalid ?? "错误的实务社区来源");
  const key = JSON.stringify([s.kind, s.target, s.query]);
  try {
    const c = cursor.parse(Object.keys(s.cursor).length ? s.cursor : { key, page: 1, cycle: 0, remaining: [] });
    if (c.key !== key || new Set(c.remaining).size !== c.remaining.length) throw formatError();
    const site = c.remaining[0];
    const url = new URL("https://api.stackexchange.com/2.3/" + (site ? "questions" : "sites"));
    if (!site) {
      url.search = new URLSearchParams({ page: String(c.page), pagesize: "100" }).toString();
      const data = await request(url, opts);
      const online = new Set(
        z
          .array(directory)
          .min(1)
          .parse(data.items)
          .filter((r) => r.site_type === "main_site" && ["normal", "open_beta"].includes(r.site_state))
          .map((r) => r.api_site_parameter + "|" + r.site_url.replace(/\/$/, "")),
      );
      const choices = communities.filter((id) => online.has(id + "|" + origin(id)));
      // 每走完一圈目录后，把每页候选窗口向后挪两站，避免永远只看流量靠前的网站。
      const offset = choices.length ? (c.cycle * 2) % choices.length : 0;
      c.remaining = choices.slice(offset).concat(choices.slice(0, offset)).slice(0, 2);
      if (data.more) {
        if (c.page === 20) throw formatError();
        c.page++;
      } else {
        c.page = 1;
        c.cycle++;
      }
      return {
        items: [],
        cursor: c,
        more: !!c.remaining.length,
        requests: 1,
        incomplete: !c.remaining.length,
        note: c.remaining.length
          ? "目录预选 " + c.remaining.join("、") + "；正式采集再读取问题。匿名配额余 " + data.quota
          : "此页没有符合范围的社区，下一轮继续目录。",
      };
    }
    url.search = new URLSearchParams({
      site,
      pagesize: "30",
      sort: "creation",
      order: "desc",
      filter: "withbody",
    }).toString();
    const data = await request(url, opts);
    const items = parseQuestions(site, data.items);
    c.remaining.shift();
    return {
      items,
      cursor: c,
      more: !!c.remaining.length,
      requests: 1,
      note:
        "已检查 " + site + " 最近 " + data.items.length + " 个问题；按实际任务取样，不是全量。匿名配额余 " + data.quota,
    };
  } catch (error) {
    if (error instanceof CollectError) throw error;
    if (error instanceof z.ZodError || error instanceof SyntaxError) throw formatError();
    throw error;
  }
}
