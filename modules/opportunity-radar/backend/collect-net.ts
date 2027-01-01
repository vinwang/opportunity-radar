import { Agent, fetch as publicFetch } from "undici";
import type { Options } from "./collect.ts";
import { collectorLookup, presetHosts, publicHost } from "./collect-dns.ts";

export class CollectError extends Error {
  kind: "permission" | "rate" | "temporary" | "invalid";
  retryAt?: string;
  credential: boolean;
  constructor(kind: CollectError["kind"], message: string, retryAt?: string, credential = false) {
    super(message);
    this.kind = kind;
    this.retryAt = retryAt;
    this.credential = credential;
  }
}

// 每种域名授权独立连接池。未勾选公开 DNS 的信源不能借用此前通过 DoH 建立的连接。
const pool = (mode: Parameters<typeof collectorLookup>[0]) =>
  new Agent({
    allowH2: false,
    connect: { lookup: collectorLookup(mode), rejectUnauthorized: true },
  });
const preset = pool("preset");
const direct = pool("system");
const optedIn = pool("opt-in");
export const gone = Symbol("gone");
const maxBytes = 6 * 1024 * 1024;
export const formatError = () => new CollectError("invalid", "上游格式异常，未推进采集进度，请检查来源");
export const permission = () => new CollectError("permission", "来源不可访问，请检查权限、目标或平台限制");

const restricted =
  /(?:^|\.)(?:t\.me|telegram\.(?:org|me|dog)|reddit\.com|redd\.it|redditmedia\.com|redditstatic\.com|x\.com|twitter\.com|t\.co|youtube\.com|youtube-nocookie\.com|youtu\.be|googleapis\.com|play\.google\.com|chromewebstore\.google\.com|chrome\.google\.com|baidu\.com|g2\.com|capterra\.com|softwareadvice\.com|getapp\.com|indiehackers\.com|alternativeto\.net|itunes\.apple\.com|apps\.apple\.com|appstore\.com|producthunt\.com|jina\.ai|rsshub\.app)$/i;
export const credentialKey =
  /^(?:api[-_]?key|access[-_]?key|token|(?:access|refresh|api|id)[-_]?token|client[-_]?secret|password|passwd|secret|signature|sig|key|auth(?:orization)?|session(?:id)?|cookie|bearer|oauth.*|x-(?:amz|goog)-(?:signature|credential|security-token))$/i;

function checkEndpoint(url: URL): string | null {
  if (url.protocol !== "https:" || url.username || url.password || url.port)
    return "仅支持无账号、默认端口的 HTTPS 公开地址";
  if (!publicHost(url.hostname)) return "请使用完整公网域名，不接受 IP、内网或本地地址";
  if (url.href.length > 2048 || url.hash) return "来源地址不得包含锚点，且长度不能超过 2048";
  if ([...url.searchParams.keys()].some((k) => credentialKey.test(k.trim()))) return "请勿在公开地址中填写凭据";
  return null;
}

export function validatePublicUrl(url: URL): string | null {
  return (
    checkEndpoint(url) ??
    (restricted.test(url.hostname) ? "此平台不能通过通用来源采集，请使用获准的专用入口或授权导入" : null)
  );
}

async function read(
  url: URL,
  opts: Options,
  headers: Record<string, string>,
  dispatcher: Agent,
  allowGone = false,
  postBody?: string,
): Promise<string | typeof gone> {
  const timeout = AbortSignal.timeout(15_000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  signal.throwIfAborted();
  const init = {
    ...(postBody ? { method: "POST", body: postBody } : {}),
    headers,
    signal,
    redirect: "manual" as const,
    credentials: "omit" as const,
  };
  const res = opts.fetcher ? await opts.fetcher(url.href, init) : await publicFetch(url.href, { ...init, dispatcher });
  if (res.redirected || (res.status >= 300 && res.status < 400)) {
    await res.body?.cancel();
    throw new CollectError("invalid", "信源发生跳转，已拒绝跟随，请核对最终公开地址");
  }
  if (!res.ok) {
    const google = url.hostname === "www.googleapis.com";
    let reason = "";
    const stack =
      opts.preset === "network" && url.hostname === presetHosts.network && [400, 429, 502, 503].includes(res.status);
    let backoff = 0;
    if (((google && [400, 401, 403].includes(res.status)) || stack) && res.body) {
      // 只取错误代码，不把上游返回的密钥、响应或其他详情写入日志。
      let raw = "";
      for await (const chunk of res.body) {
        if (raw.length + chunk.length > 16384) break;
        raw += Buffer.from(chunk).toString("utf8");
      }
      try {
        const envelope = JSON.parse(raw);
        if (stack) {
          const seconds = Number.isSafeInteger(envelope?.backoff) && envelope.backoff > 0 ? envelope.backoff : 0;
          backoff = Math.max(
            seconds,
            envelope?.error_id === 502 && !seconds ? 60 : 0,
            envelope?.quota_remaining === 0 ? 86400 : 0,
          );
        } else {
          const data = envelope?.error;
          reason = [data?.errors?.[0]?.reason, data?.details?.[0]?.reason]
            .filter((r) => typeof r === "string")
            .join(" ");
        }
      } catch {
        /* 非结构化拒绝只停当前资源。 */
      }
    } else await res.body?.cancel();
    if (/quotaExceeded|dailyLimitExceeded|rateLimitExceeded/i.test(reason)) {
      const after = /quotaExceeded|dailyLimitExceeded/i.test(reason) ? 86400000 : 60000;
      throw new CollectError(
        "rate",
        "YouTube 免费额度暂不可用，已暂停同平台请求",
        new Date((opts.now ?? new Date()).getTime() + after).toISOString(),
      );
    }
    const badKey =
      google && (res.status === 401 || /API_KEY|keyInvalid|accessNotConfigured|SERVICE_DISABLED/i.test(reason));
    if (
      badKey ||
      (url.hostname === "oauth.reddit.com" && res.status === 401) ||
      (postBody && [400, 401, 403].includes(res.status))
    )
      throw new CollectError("permission", "平台未接受此专用凭据", undefined, true);
    if (/commentsDisabled/i.test(reason)) throw new CollectError("permission", "此视频没有开放评论，未停用其他视频");
    const remaining = res.headers.get("x-ratelimit-remaining");
    if (
      backoff ||
      res.status === 429 ||
      (res.status === 403 && (remaining === "0" || res.headers.has("retry-after")))
    ) {
      const after = res.headers.get("retry-after");
      const now = (opts.now ?? new Date()).getTime();
      const until = after
        ? /^\d+$/.test(after)
          ? now + Number(after) * 1000
          : Date.parse(after)
        : Number(res.headers.get("x-ratelimit-reset")) * 1000 + (url.hostname.endsWith(".reddit.com") ? now : 0);
      const waitUntil = Math.max(
        now + backoff * 1000,
        until > now && until < 8.64e15 ? until : now + (backoff ? 0 : 60_000),
      );
      if (!Number.isFinite(new Date(waitUntil).getTime())) throw formatError();
      const retryAt = new Date(waitUntil).toISOString();
      throw new CollectError("rate", "已达来源限额，等待平台允许再采集", retryAt);
    }
    if (allowGone && (res.status === 404 || res.status === 410)) return gone;
    if (res.status === 401 || res.status === 403)
      throw new CollectError(
        "permission",
        `HTTP ${res.status}：站点要求登录或拒绝访问，已停止采集，请核对授权或改用授权导入`,
      );
    if ([404, 410].includes(res.status) || (res.status === 422 && url.pathname === "/search/issues"))
      throw permission();
    throw new CollectError(res.status >= 500 ? "temporary" : "invalid", `上游 HTTP ${res.status}，已停止本页采集`);
  }
  if (res.headers.get("cf-mitigated") === "challenge") {
    await res.body?.cancel();
    throw new CollectError("permission", "站点要求人工验证，已停止采集");
  }
  if (!res.body || Number(res.headers.get("content-length")) > maxBytes) {
    await res.body?.cancel();
    throw formatError();
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const part of res.body) {
    if ((bytes += part.byteLength) > maxBytes) throw formatError();
    chunks.push(Buffer.from(part));
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (
    /^\s*</.test(text) &&
    /<title[^>]*>\s*(?:Just a moment|Attention Required!|Captcha|Security Verification|Access Denied|Sign in|Log in|登录|请登录|人机验证|安全验证)|<script\b[^>]*\/cdn-cgi\/challenge-platform\//i.test(
      text.slice(0, 65536),
    )
  ) {
    throw new CollectError("permission", "站点返回登录或验证页，未读取内容，请使用获准渠道");
  }
  return text;
}

function headers(accept: string) {
  if (!accept || /[\r\n\0]/.test(accept)) throw new CollectError("invalid", "不支持的响应类型");
  return { Accept: accept, "User-Agent": "Opportunity-Radar/1.0" };
}

export async function fetchPublicText(url: URL, opts: Options, accept = "*/*"): Promise<string> {
  const bad = opts.preset ? checkEndpoint(url) : validatePublicUrl(url);
  if (bad) throw new CollectError("invalid", bad);
  if (opts.preset && url.hostname !== presetHosts[opts.preset])
    throw new CollectError("invalid", "预置信源的目标站点不匹配");
  const dispatcher = opts.preset ? preset : opts.allowPublicDns === true ? optedIn : direct;
  const text = await read(url, opts, headers(accept), dispatcher);
  if (text === gone) throw permission();
  return text;
}

export async function fetchApiJson(url: URL, opts: Options, allowGone = false): Promise<unknown> {
  const bad = checkEndpoint(url);
  if (bad) throw new CollectError("invalid", bad);
  const requestHeaders: Record<string, string> = headers("application/json");
  if (url.hostname === "www.googleapis.com" && /^\/youtube\/v3\/(?:comments|commentThreads)$/.test(url.pathname)) {
    if (!opts.youtubeKey?.trim()) throw new CollectError("permission", "未配置 YouTube Data API 密钥");
    requestHeaders["X-Goog-Api-Key"] = opts.youtubeKey.trim();
  } else if (!["api.github.com", "hn.algolia.com", "hacker-news.firebaseio.com"].includes(url.hostname)) {
    throw new CollectError("invalid", "不支持的接口域名");
  }
  const google = url.hostname === "www.googleapis.com";
  const text = await read(
    url,
    opts,
    requestHeaders,
    google && opts.allowPublicDns === true ? optedIn : preset,
    allowGone,
  );
  if (text === gone) return gone;
  return JSON.parse(text);
}

export type RedditApp = {
  clientId: string;
  clientSecret: string;
  userAgent: string;
  cached?: { accessToken: string; expiresAt: number };
};

// 只读公开社区，应用授权不等于可以读取私信或借用浏览器登录状态。
export function redditApp(raw: string): RedditApp | undefined {
  if (!raw) return;
  try {
    const { clientId, clientSecret, userAgent } = JSON.parse(raw);
    if (
      typeof clientId === "string" &&
      /^[\w-]{4,128}$/.test(clientId) &&
      typeof clientSecret === "string" &&
      /^[\w-]{4,256}$/.test(clientSecret) &&
      typeof userAgent === "string" &&
      /^[\w.-]+:[\w.-]+:[\w.-]+ \(by \/u\/[\w-]{2,32}\)$/.test(userAgent)
    )
      return { clientId, clientSecret, userAgent };
  } catch {
    /* No raw JSON or credentials in errors. */
  }
  throw new CollectError("permission", "请检查专用 reddit.json 的应用标识、密钥与 User-Agent 格式");
}

function redditCached(app: RedditApp, now: number) {
  return app.cached && app.cached.expiresAt > now + 60_000 ? app.cached.accessToken : undefined;
}

export async function redditAccess(
  app: RedditApp,
  opts: Options,
  beforeRefresh?: () => Promise<void>,
): Promise<NonNullable<Options["reddit"]>> {
  const now = (opts.now ?? new Date()).getTime();
  const { userAgent } = app;
  const cached = redditCached(app, now);
  if (cached) return { accessToken: cached, userAgent };
  await beforeRefresh?.();
  const url = new URL("https://www.reddit.com/api/v1/access_token");
  const response = await read(
    url,
    opts,
    {
      Accept: "application/json",
      "User-Agent": userAgent,
      Authorization: "Basic " + Buffer.from(app.clientId + ":" + app.clientSecret).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    opts.allowPublicDns === true ? optedIn : direct,
    false,
    "grant_type=client_credentials",
  );
  if (response === gone) throw permission();
  let token;
  try {
    token = JSON.parse(response);
  } catch {
    throw formatError();
  }
  const accessToken = token?.access_token;
  if (
    typeof accessToken !== "string" ||
    !/^[\w.~+/=-]{1,4096}$/.test(accessToken) ||
    !/^bearer$/i.test(token.token_type) ||
    !Number.isSafeInteger(token.expires_in) ||
    token.expires_in <= 0
  )
    throw new CollectError("permission", "Reddit 应用未取得读取许可，已停止，未尝试登录或其他来源", undefined, true);
  app.cached = { accessToken, expiresAt: now + Math.min(3600, token.expires_in) * 1000 };
  return { accessToken, userAgent };
}

export async function fetchRedditJson(url: URL, opts: Options): Promise<unknown> {
  const params = url.searchParams;
  if (
    checkEndpoint(url) ||
    url.hostname !== "oauth.reddit.com" ||
    !/^\/r\/[a-z0-9_]{2,21}\/(?:new|hot|comments(?:\/[a-z0-9]{1,16})?)$/i.test(url.pathname) ||
    params.get("limit") !== "100" ||
    params.get("raw_json") !== "1" ||
    params.size !== (params.has("sort") ? 3 : 2) ||
    (params.has("sort") && params.get("sort") !== "new")
  )
    throw new CollectError("invalid", "Reddit 接口只接受公开社区列表和指定讨论");
  const access = opts.reddit;
  if (!access || !/^[\w.~+/=-]{1,4096}$/.test(access.accessToken) || !/^[\x20-\x7e]{1,200}$/.test(access.userAgent))
    throw new CollectError("permission", "没有独立 Reddit 应用读取许可");
  const text = await read(
    url,
    opts,
    {
      Accept: "application/json",
      "User-Agent": access.userAgent,
      Authorization: "Bearer " + access.accessToken,
    },
    opts.allowPublicDns === true ? optedIn : direct,
  );
  if (text === gone) throw permission();
  return JSON.parse(text);
}
