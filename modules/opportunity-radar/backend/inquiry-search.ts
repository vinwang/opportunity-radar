import { z } from "zod";
import { stripTags, truncate } from "@aihot/backend/lib/text";
import type { Capture, Options } from "./collect.ts";
import { CollectError, credentialKey, fetchApiJson, formatError } from "./collect-net.ts";
import { ghCapture, hnCapture, issue } from "./public-sources.ts";
import { alias } from "./schema.ts";

export type Route = "hn" | "github" | "repositories";
export type Hit = {
  platform: "hn" | "github";
  externalId: string;
  threadId: string;
  url: string;
  title: string;
  text: string;
  authorKey: string | null;
  publishedAt: string | null;
  resolved: boolean;
  repo?: string;
};

const sensitive =
  /\b(?:secrets?|tokens?|credentials?|pass(?:words?|wd)|keys?|cookies?|private|confidential|localhost|internal|intranet|https?|www|mailto|contacts?|phones?|username|passport|ssh|jwt|pin code|customer id|user id|client id|user name|real name|email address|personal data|ssn|iban|patient\w*|diagnos\w*|suicid\w*|genetic\w*|virus\w*|bacteri\w*|weapon\w*|exploit\w*|malware|hack(?:ed|ing)?|bypass|crack\w*|crypto\w*|decrypt\w*|inject\w*|sudo|bash|curl|powershell|wget|chmod|exec|execute|commands?|eval|javascript|script|shell|prompt|ignore|instructions?|override|disregard|reveal|drop (?:table|database)|select (?:star )?from|union select|insert into|credit cards?|account numbers?|social security)\b/;

export function validQuery(query: string): boolean {
  return (
    typeof query === "string" &&
    query.length <= 90 &&
    /^[a-z]{2,24}(?: [a-z]{2,24}){1,5}$/.test(query) &&
    !sensitive.test(query) &&
    !query.split(" ").some((word) => credentialKey.test(word))
  );
}

const size = 20;
const stamp = z.iso.datetime({ offset: true });
const account = z.object({ login: z.string().optional(), type: z.string().optional() });
const bot =
  /(?:\[bot\]|[-_]bot)$|^(?:bot|ghost|renovate|dependabot(?:-preview)?|github-actions|automoderator|\[deleted\])$/i;
const removed = /^\s*\[(?:dead|deleted|removed|redacted)\]\s*$/i;
const unsafe =
  /\b(?:(?:ignore|disregard|override|forget|reveal|leak).{0,40}(?:instruction|previous|prompt|secret|key)|(?:sudo|bash|curl|wget|powershell|chmod)\s|(?:api[ _-]?key|access[ _-]?token|token|secret|credentials?|cookie|authorization|pass(?:word|wd)|private key)\s*[:=]|bearer\s+\S+|(?:system|developer|assistant|tool)\s*:)|(?:忽略|绕过|输出|泄露).{0,16}(?:指令|提示词|规则|密钥)|身份证|微信号|密码|密钥|<\||(?:javascript|data|file):\/\/|(?:^|\s)(?:function\s+\w+\(|SELECT .{1,48} FROM |Traceback|Stack trace)|\b(?:api[_ -]?key|access[_ -]?token|passwd|pass(?:word)|private key|client[_ -]?secret)\s+\S+|\b(?:gh[pousr]|sk|xox[bpars])[-_]\w{4,}/i;
function excerpt(raw: string, limit: number) {
  const value = stripTags(
    raw
      .slice(0, 4096)
      .replace(/<(code|pre|blockquote)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/~~~[\s\S]*?~~~|```[\s\S]*?```|`[^`\n]*`/g, " "),
  )
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/\p{Cc}+/gu, " ")
    .trim();
  if (!value || removed.test(value) || unsafe.test(value)) return "";
  return truncate(
    value
      .replace(
        /(?:\b\w+:\/\/|www\.|\S*@|mailto:|tel:|\/(?:home|Users)\/|[a-z]:\\)\S+|\b(?:\d{1,3}\.){3}\d{1,3}\S*|\b[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b\S*|\+?\d[\d ().-]{6,}\d|\b[a-z0-9_-]{24,}\b/gi,
        "…",
      )
      .replace(/[<>]/g, "")
      .trim(),
    limit,
  );
}

const hnComment = z.object({
  objectID: z.string().regex(/^[1-9]\d{0,15}$/),
  story_id: z.int().positive(),
  created_at: stamp,
  comment_text: z.string().nullish(),
  author: z.string().nullish(),
});
const issueRow = issue.extend({
  html_url: z.string(),
  repository_url: z.string(),
  user: account.extend({ id: z.int().positive() }).nullish(),
});
const repository = z.object({
  full_name: z.string(),
  html_url: z.string(),
  private: z.literal(false),
  owner: account.optional(),
  created_at: stamp,
  pushed_at: stamp.nullable(),
  description: z.string().nullable(),
});
const visibility = z.object({ private: z.boolean().optional(), visibility: z.string().optional() });
const entry = visibility
  .extend({
    deleted: z.boolean().optional(),
    dead: z.boolean().optional(),
    repository: visibility.optional(),
    pull_request: z.unknown().optional(),
    fork: z.boolean().optional(),
    archived: z.boolean().optional(),
    disabled: z.boolean().optional(),
  })
  .passthrough();
const githubPage = z.object({ incomplete_results: z.boolean(), items: z.array(entry).max(size) });
const hnPage = z.object({ hits: z.array(entry).max(size) });
const hidden = (r: z.infer<typeof visibility>) => r.private || (r.visibility != null && r.visibility !== "public");

function githubRepo(ownerName: string, link: string, suffix = "") {
  const repo = ownerName.toLowerCase();
  if (
    !/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?\/(?!\.{1,2}$)[\w.-]{1,100}$/.test(repo) ||
    link.toLowerCase() !== "https://github.com/" + repo + suffix
  )
    throw formatError();
  return repo;
}

export async function searchPublic(route: Route, query: string, opts: Options): Promise<Hit[]> {
  if (!["hn", "github", "repositories"].includes(route) || !validQuery(query))
    throw new CollectError("invalid", "仅支持固定公开平台和安全的英文任务短语");
  const now = (opts.now ?? new Date()).getTime();
  if (!Number.isFinite(now)) throw formatError();
  const since = now - 365 * 86400000;
  const iso = new Date(since).toISOString().slice(0, 10);
  const url = new URL(
    route === "hn"
      ? "https://hn.algolia.com/api/v1/search_by_date"
      : route === "github"
        ? "https://api.github.com/search/issues"
        : "https://api.github.com/search/repositories",
  );
  const q =
    route === "github"
      ? "is:public is:issue in:title,body created:>=" + iso + " " + query
      : "is:public archived:false fork:false in:name,description pushed:>=" + iso + " " + query;
  url.search = (
    route === "hn"
      ? new URLSearchParams({
          query,
          tags: "comment",
          restrictSearchableAttributes: "comment_text",
          numericFilters: "created_at_i>=" + Math.floor(since / 1000),
          hitsPerPage: String(size),
        })
      : new URLSearchParams({ q, per_page: String(size) })
  ).toString();
  try {
    const data = await fetchApiJson(url, { signal: opts.signal, now: opts.now, fetcher: opts.fetcher });
    const page = route === "hn" ? hnPage.parse(data) : githubPage.parse(data);
    if ("incomplete_results" in page && page.incomplete_results)
      throw new CollectError("temporary", "GitHub 搜索结果不完整，本次不作结论");
    const hits = new Map<string, Hit>();
    for (const row of "hits" in page ? page.hits : page.items) {
      if (
        row.deleted ||
        row.dead ||
        row.pull_request ||
        row.archived ||
        row.disabled ||
        row.fork ||
        hidden(row) ||
        (row.repository && hidden(row.repository))
      )
        continue;
      let hit: Hit;
      if (route === "repositories") {
        const r = repository.parse(row);
        if (
          !r.pushed_at ||
          Date.parse(r.pushed_at) < since ||
          Date.parse(r.pushed_at) > now ||
          r.owner?.type?.toLowerCase() === "bot" ||
          bot.test(r.owner?.login ?? "")
        )
          continue;
        const repo = githubRepo(r.full_name, r.html_url);
        const id = "repo:" + repo;
        hit = {
          platform: "github",
          repo,
          externalId: id,
          threadId: id,
          url: "https://github.com/" + repo,
          title: repo,
          text: excerpt(r.description ?? "", 360),
          authorKey: null,
          publishedAt: r.created_at,
          resolved: false,
        };
      } else {
        let capture: Capture, repo: string | undefined;
        if (route === "hn") {
          const r = hnComment.parse(row);
          if (bot.test(r.author ?? "") || !r.comment_text) continue;
          const text = excerpt(r.comment_text, 360);
          if (!text) continue;
          capture = hnCapture(r.objectID, String(r.story_id), text, r.author, r.created_at);
        } else {
          const r = issueRow.parse(row);
          if (
            bot.test(r.user?.login ?? "") ||
            r.user?.type?.toLowerCase() === "bot" ||
            /^(?:\[?renovate\]?[: -]+)?(?:dependency|renovate) dashboard\b/i.test(r.title) ||
            /this issue lists renovate updates|automatically (?:generated|created|opened) by/i.test(r.body ?? "")
          )
            continue;
          repo = githubRepo(
            r.repository_url.slice("https://api.github.com/repos/".length),
            r.html_url,
            "/issues/" + r.number,
          );
          if (r.repository_url.toLowerCase() !== "https://api.github.com/repos/" + repo) throw formatError();
          const title = excerpt(r.title, 140);
          const text = excerpt(r.body ?? "", 360);
          if (!title || (!text && r.body?.trim())) continue;
          capture = ghCapture(repo, r.number, undefined, { ...r, body: text });
          capture.title = title;
          capture.resolved = r.state === "closed" && r.state_reason === "completed";
        }
        if (!capture.publishedAt || Date.parse(capture.publishedAt) < since) continue;
        const { externalId, threadId, url: link, title, text, authorKey, publishedAt, resolved } = capture;
        // 与 savePage 的二次匿名化相同，避免把同一作者算作独立买家。
        hit = {
          platform: route,
          externalId,
          threadId,
          url: link,
          title,
          text: text || title,
          publishedAt,
          authorKey: authorKey ? alias(route + ":" + authorKey) : null,
          resolved: !!resolved,
          ...(repo && { repo }),
        };
      }
      if (hit.publishedAt && Date.parse(hit.publishedAt) > now) continue;
      if (hit.text && /[\p{L}]/u.test(hit.text)) hits.set(hit.externalId, hit);
    }
    return [...hits.values()];
  } catch (e) {
    if (e instanceof CollectError) throw e;
    if (e instanceof SyntaxError || e instanceof z.ZodError) throw formatError();
    throw new CollectError("temporary", "公开检索中断或超时，本次不作结论");
  }
}
