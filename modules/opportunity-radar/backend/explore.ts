import { z } from "zod";
import type { Capture, Options, Page, Source } from "./collect.ts";
import { ghCapture, hnCapture, issue, short } from "./public-sources.ts";
import { CollectError, fetchApiJson, formatError, gone, permission } from "./collect-net.ts";

// 每次取三种行为各一页。搜索可能拆词，必须在可见摘要里找到对应表达，不能把搜到等同于购买。
const signals = [
  ["手工重复", "manually", "have to manually", /\bmanually\b/i],
  ["表格绕行", "spreadsheet", "spreadsheet", /\b(?:spreadsheets?|excel|google sheets)\b/i],
  ["愿意付费", "would pay", "willing to pay", /\b(?:would|will|willing to|happy to|happily|i'd|we'd) (?:\w+ )?pay\b/i],
  ["找替代", "alternative to", "looking for an alternative", /\balternatives?\b/i],
  ["耗时", "spend hours", "takes hours", /\b(?:takes?|spen[dt]|waste[ds]?)\b.{0,60}\b(?:hours?|hrs?)\b/i],
  ["雇人处理", "hired", "hired", /\b(?:hire|hired|hiring|outsourc\w*)\b/i],
  ["价格压力", "too expensive", "too expensive", /\b(?:expensive|price increase|costs? too much)\b/i],
  ["工具迁移", "switched from", "switched from", /\b(?:switch(?:ed|ing)?|migrat(?:e|ed|ing)) (?:from|to|away)\b/i],
  [
    "想找工具",
    "wish there",
    "wish there was",
    /\b(?:wish|looking for|is there a)\b.{0,60}\b(?:there|tool|app|way|option|feature)\b/i,
  ],
] as const;
const width = 3;
const size = 25;
const week = 7 * 86400;
const hnId = /^[1-9]\d{0,15}$/;
const ghId = /^([a-z\d](?:[a-z\d-]{0,37}[a-z\d])?\/(?!\.{1,2}#)[\w.-]{1,100})#([1-9]\d{0,11})$/;
const stamp = z.iso.datetime({ offset: true });
const positive = z.int().positive();

export function validateExplore(target: string, query: string): string | null {
  if (target !== "hn" && target !== "github") return "广域探索只支持 Hacker News 评论或 GitHub 公开工单";
  return query === "" ? null : "广域探索自动轮换行为线索，不接受自填搜索词";
}

// 保留原生 ID 和归属，不写入原文或作者。重试时沿用原一批的时间上界。
const progress = z.strictObject({
  key: z.string(),
  known: z.record(z.string(), z.string()),
  batch: z
    .int()
    .min(0)
    .max(signals.length / width - 1)
    .default(0),
  step: z.int().min(0).max(width).default(0),
  until: positive.optional(),
  seen: z
    .array(z.string())
    .max(width * size)
    .default([]),
  last: z.string().optional(),
  check: z.string().optional(),
  verify: z.enum(["repository", "issue", "comment"]).optional(),
});
type Cursor = z.infer<typeof progress>;

function resume(s: Source, now: Date) {
  const key = JSON.stringify([s.kind, s.target, s.query]);
  const r = progress.safeParse(Object.keys(s.cursor).length ? s.cursor : { key, known: {} });
  const hn = s.target === "hn";
  if (!r.success || r.data.key !== key) throw formatError();
  const c = r.data;
  if (
    Object.entries(c.known).some(([k, v]) => (hn ? !hnId.test(k) || !hnId.test(v) : !ghId.test(k) || k !== v)) ||
    c.seen.some((id) => !Object.hasOwn(c.known, id)) ||
    (c.check !== undefined && !Object.hasOwn(c.known, c.check)) ||
    (c.step === width && !c.check) ||
    (c.step !== 0) !== (c.until !== undefined) ||
    (c.verify && (c.step !== width || (c.verify === "comment") !== hn))
  )
    throw formatError();
  if (c.step === 0) {
    c.until = Math.floor(now.getTime() / 1000);
  }
  return c;
}

const hnHit = z.object({
  objectID: z.string().regex(hnId),
  story_id: positive,
  created_at: stamp,
  comment_text: z.string().nullish(),
  author: z.string().nullish(),
});

async function searchHn(phrase: string, until: number, opts: Options) {
  const url = new URL("https://hn.algolia.com/api/v1/search_by_date");
  url.search = new URLSearchParams({
    query: phrase,
    tags: "comment",
    restrictSearchableAttributes: "comment_text",
    numericFilters: "created_at_i>=" + (until - week) + ",created_at_i<" + until,
    hitsPerPage: String(size),
  }).toString();
  const { hits } = z.object({ hits: z.array(hnHit).max(size) }).parse(await fetchApiJson(url, opts));
  return hits
    .filter((r) => r.comment_text?.trim())
    .map((r) => hnCapture(r.objectID, String(r.story_id), r.comment_text, r.author, r.created_at));
}

function githubIssue(raw: unknown, expected?: string) {
  const row = issue
    .extend({
      repository_url: z.string(),
      html_url: z.string(),
      repository: z.object({ private: z.boolean().optional(), visibility: z.string().optional() }).optional(),
    })
    .parse(raw);
  if (row.pull_request) throw formatError();
  if (row.repository?.private || (row.repository?.visibility && row.repository.visibility !== "public"))
    throw permission();
  const repo = row.repository_url.slice("https://api.github.com/repos/".length).toLowerCase();
  const id = repo + "#" + row.number;
  if (
    !ghId.test(id) ||
    (expected && expected !== id) ||
    row.repository_url.toLowerCase() !== "https://api.github.com/repos/" + repo ||
    row.html_url.toLowerCase() !== "https://github.com/" + repo + "/issues/" + row.number
  )
    throw formatError();
  return {
    ...ghCapture(repo, row.number, undefined, row),
    title: short(row.title, 180),
    resolved: row.state === "closed" && row.state_reason === "completed",
  };
}

type Hit = { item: Capture; automatic?: boolean };

function githubHit(raw: unknown): Hit {
  const item = githubIssue(raw);
  const { user, body } = z
    .object({
      user: z.object({ type: z.string().optional(), login: z.string().optional() }).nullish(),
      body: z.string().nullable(),
    })
    .parse(raw);
  const text = (body ?? "").slice(0, 600).normalize("NFKC").trim().replace(/\s+/g, " ");
  const automatic =
    user?.type?.toLowerCase() === "bot" ||
    /\[bot\]$|^(?:renovate(?:-bot)?|dependabot(?:-preview)?|github-actions)$/i.test(user?.login ?? "") ||
    /^(?:(?:\[renovate\]|renovate[: -]+)\s*)?dependency dashboard(?:\s*\(renovate\))?$/i.test(item.title) ||
    /^renovate dashboard$/i.test(item.title) ||
    /^(?:<!--\s*(?:renovate[: -]|dependency dashboard)|this issue (?:lists renovate updates|provides visibility into renovate updates|(?:was|is) automatically (?:generated|created|opened) by (?:a bot|renovate|dependabot|github actions)))/i.test(
      text,
    );
  return { item, automatic };
}

async function searchGithub(phrase: string, until: number, opts: Options) {
  const url = new URL("https://api.github.com/search/issues");
  const iso = (sec: number) => new Date(sec * 1000).toISOString().replace(".000Z", "Z");
  url.search = new URLSearchParams({
    q:
      "is:issue is:public in:title,body updated:" +
      iso(until - week) +
      ".." +
      iso(until - 1) +
      ' "' +
      phrase +
      '" -author:app/renovate -author:app/dependabot',
    sort: "updated",
    order: "desc",
    per_page: String(size),
  }).toString();
  const result = z
    .object({
      incomplete_results: z.boolean(),
      items: z
        .array(
          z
            .object({
              pull_request: z.unknown().optional(),
              repository: z.object({ private: z.boolean().optional(), visibility: z.string().optional() }).optional(),
            })
            .passthrough(),
        )
        .max(size),
    })
    .parse(await fetchApiJson(url, opts));
  if (result.incomplete_results) throw new CollectError("temporary", "GitHub 搜索未完成，保留本页进度");
  return result.items
    .filter(
      (r) =>
        !r.pull_request &&
        !r.repository?.private &&
        (!r.repository?.visibility || r.repository.visibility === "public"),
    )
    .map(githubHit);
}

export type ExplorePage = Page & { unavailable?: string[] };

async function review(c: Cursor, hn: boolean, opts: Options): Promise<Capture | "unavailable" | null> {
  const id = c.check!;
  if (hn) {
    const data = await fetchApiJson(new URL("https://hn.algolia.com/api/v1/items/" + id), opts, true);
    const missing = () => {
      if (c.verify === "comment") return "unavailable" as const;
      c.verify = "comment";
      return null;
    };
    if (data === gone || data === null) return missing();
    const row = z
      .object({
        id: positive,
        type: z.literal("comment"),
        story_id: positive,
        text: z.string().nullish(),
        author: z.string().nullish(),
        created_at: stamp,
        deleted: z.boolean().optional(),
        dead: z.boolean().optional(),
      })
      .parse(data);
    if (String(row.id) !== id || String(row.story_id) !== c.known[id]) throw formatError();
    if (row.deleted || row.dead || /^\[(deleted|dead)\]$/i.test(row.text?.trim() ?? ""))
      return hnCapture(id, c.known[id]);
    if (!row.text?.trim()) return missing();
    return hnCapture(id, c.known[id], row.text, row.author, row.created_at);
  }
  const [, repo, n] = ghId.exec(id)!;
  const base = "https://api.github.com/repos/" + repo;
  if (c.verify === "repository") {
    const repository = await fetchApiJson(new URL(base), opts, true);
    if (repository === gone) return "unavailable";
    const result = z.object({ private: z.literal(false), full_name: z.string() }).safeParse(repository);
    if (!result.success || result.data.full_name.toLowerCase() !== repo) throw permission();
    c.verify = "issue";
    return null;
  }
  const data = await fetchApiJson(new URL(base + "/issues/" + n), opts, true);
  if (data !== gone) return githubIssue(data, id);
  if (c.verify === "issue") return ghCapture(repo, Number(n));
  c.verify = "repository";
  return null;
}

export async function collectExplore(s: Source, opts: Options): Promise<ExplorePage> {
  const error = validateExplore(s.target, s.query);
  if (error || s.kind !== "explore") throw new CollectError("invalid", error || "来源类型不是广域探索");
  const c = resume(s, opts.now ?? new Date());
  const hn = s.target === "hn";
  const group = signals.slice(c.batch * width, (c.batch + 1) * width);
  const items: Capture[] = [];
  let unavailable: string[] | undefined;
  let more = true;
  if (c.step < width) {
    const [, hnQuery, ghQuery, keep] = group[c.step];
    const hits: Hit[] = hn
      ? (await searchHn(hnQuery, c.until!, opts)).map((item) => ({ item }))
      : await searchGithub(ghQuery, c.until!, opts);
    for (const { item, automatic } of hits) {
      const t = Date.parse(item.updatedAt ?? item.publishedAt ?? "") / 1000;
      if (t < c.until! - week || t >= c.until!) continue;
      if (c.seen.includes(item.externalId)) continue;
      // 只拦新增。已入库的工单即使改成模板、移除关键词或关闭，也要同步修订。
      if (!Object.hasOwn(c.known, item.externalId) && (automatic || !keep.test(item.title + " " + item.text))) continue;
      items.push(item);
      c.known[item.externalId] = item.threadId;
      c.seen.push(item.externalId);
    }
    c.step++;
    if (c.step === width) {
      const seen = new Set(c.seen);
      const pending = Object.keys(c.known)
        .filter((id) => !seen.has(id))
        .sort();
      c.check = pending.find((id) => id > (c.last ?? "")) ?? pending[0];
    }
    more = c.step < width || !!c.check;
  } else {
    const item = await review(c, hn, opts);
    if (item === "unavailable") {
      // 不可见并非已删除。只隔离本来源的关联；HN 保留轮查位置，转为可见后可恢复。
      const id = c.check!;
      const repo = id.split("#")[0];
      unavailable = hn ? [id] : Object.keys(c.known).filter((key) => key.startsWith(repo + "#"));
      if (!hn) for (const key of unavailable) delete c.known[key];
      c.last = id;
      more = false;
    } else if (item) {
      items.push(item);
      c.last = item.externalId;
      if (item.withdrawn) delete c.known[item.externalId];
      more = false;
    }
  }
  if (!more) {
    delete c.until;
    delete c.verify;
    delete c.check;
    c.step = 0;
    c.seen = [];
    c.batch = (c.batch + 1) % (signals.length / width);
  }
  if (unavailable) {
    return {
      items,
      cursor: c,
      more,
      requests: 1,
      unavailable,
      incomplete: true,
      note: hn
        ? "轮查评论两次未见正文，已隔离本来源的该条关联，保留原记录待复核。"
        : "工单及所属仓库均不可见，已隔离本来源的 " + unavailable.length + " 条关联，其他仓库继续轮换。",
    };
  }
  return {
    items,
    cursor: c,
    more,
    requests: 1,
    note: "近 7 天按行为取样（非全量）：" + group.map((s) => s[0]).join("、") + "；每组最多 " + size + " 条。",
  };
}
