import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { createHash } from "node:crypto";
import { collapseWhitespace, truncate } from "@aihot/backend/lib/text";
import type { Options, Source, Page, Capture } from "./collect.ts";
import { CollectError, fetchPublicText, validatePublicUrl } from "./collect-net.ts";

const file = /^[A-Za-z\d][A-Za-z\d_-]{0,79}\.json$/;
const maxBytes = 1024 * 1024;
const id = z.string().regex(/^[1-9]\d{0,24}$/);
const post = z.object({
  id,
  conversation_id: id,
  text: z.string().trim().min(1),
  author_id: id.optional(),
  created_at: z.iso.datetime({ offset: true }).optional(),
  referenced_tweets: z.array(z.object({ type: z.string(), id })).optional(),
  note_tweet: z.object({ text: z.string().trim().min(1) }).optional(),
});
const feed = z
  .object({
    data: z.array(post).max(100).optional(),
    meta: z.object({ result_count: z.int().nonnegative().optional(), next_token: z.string().optional() }).optional(),
  })
  .refine(
    (v) =>
      (v.data !== undefined || v.meta?.result_count === 0) &&
      (v.meta?.result_count === undefined || v.meta.result_count === (v.data?.length ?? 0)),
  );

export function isXFile(target: string) {
  return file.test(target);
}
export function validateX(target: string, query: string) {
  if (typeof query !== "string" || query.length > 100 || /[\x00-\x1f\x7f]|:\/\//.test(query))
    return "仅接受 100 字以内的筛选词";
  if (typeof target !== "string" || /[\x00-\x20\\]/.test(target)) return "请输入文件名或公开 HTTPS 地址";
  if (isXFile(target)) return null;
  const url = URL.parse(target);
  if (!url || url.search || url.hash || !url.pathname.endsWith(".json"))
    return "请填专用目录内的文件名或已获准、无查询参数的 .json 地址，不接受 X 接口地址";
  return validatePublicUrl(url);
}

// 专属输入目录，不允许访问任意路径、运行配置、软链接或其他账号的材料。
export function xInbox(dir: string) {
  const inbox = resolve(dir, "x-inbox");
  return async (name: string) => {
    const unavailable = () =>
      new CollectError("invalid", "请在本机专用 x-inbox 中放入获准 JSON 普通文件（最多 1 MB），不要使用链接");
    if (!isXFile(name)) throw unavailable();
    const path = resolve(inbox, name);
    try {
      if ((await realpath(path)) !== path) throw unavailable();
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const st = await handle.stat();
        if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid?.() || st.size > maxBytes || st.size === 0)
          throw unavailable();
        const buf = Buffer.alloc(st.size + 1);
        const { bytesRead } = await handle.read(buf);
        if (bytesRead !== st.size || (await handle.stat()).mtimeMs !== st.mtimeMs) throw unavailable();
        return buf.subarray(0, bytesRead).toString("utf8");
      } finally {
        await handle.close();
      }
    } catch {
      throw unavailable();
    }
  };
}

export async function collectX(s: Source, opts: Options): Promise<Page> {
  const error = validateX(s.target, s.query);
  if (error) throw new CollectError("invalid", error);
  const key = JSON.stringify([s.kind, s.target, s.query]);
  if (Object.keys(s.cursor).length && s.cursor.key !== key) throw new CollectError("invalid", "X 数据源与进度不匹配");
  const local = isXFile(s.target);
  if (local && !opts.readX) throw new CollectError("permission", "本机未启用 X 授权收件夹");
  const raw = local
    ? await opts.readX!(s.target)
    : await fetchPublicText(
        new URL(s.target),
        {
          fetcher: opts.fetcher,
          signal: opts.signal,
          now: opts.now,
          allowPublicDns: s.allowPublicDns === true,
        },
        "application/json",
      );
  const invalid = () =>
    new CollectError(
      "invalid",
      "请提供 X v2 数据页（最多 100 条、1 MB），含字符串 id、conversation_id 和 text。拒绝私信、错误或残缺响应。",
    );
  if (Buffer.byteLength(raw) > maxBytes) throw invalid();
  let data: z.infer<typeof feed>;
  try {
    const json = JSON.parse(raw, (k, v) => {
      const field = k.replace(/[-_]/g, "").toLowerCase();
      if (
        /^(?:directmessages?|privatemessages?|dms?|dmevents?|dmconversationid|accesstoken|refreshtoken|cookies?|errors?|credentials?|account)$/.test(
          field,
        )
      )
        throw invalid();
      if (
        ["datatype", "eventtype", "type"].includes(field) &&
        typeof v === "string" &&
        /^(?:(?:private|direct)[ _-]?messages?|dm[ _-]?events?|message[ _-]?create)$/i.test(v)
      )
        throw invalid();
      return v;
    });
    data = feed.parse(json);
  } catch {
    throw invalid();
  }
  const items: Capture[] = [];
  const seen = new Map<string, string>();
  const word = s.query.toLowerCase();
  for (const row of data.data ?? []) {
    // 在关键词、转发过滤和摘要截断前确认同一原生 ID 只有一种归属和内容。
    const identity = JSON.stringify(row);
    const prior = seen.get(row.id);
    if (prior !== undefined) {
      if (prior !== identity) throw invalid();
      continue;
    }
    seen.set(row.id, identity);
    if (row.referenced_tweets?.some((r) => r.type === "retweeted")) continue;
    if (row.referenced_tweets?.some((r) => r.type === "replied_to") && row.conversation_id === row.id) throw invalid();
    const body = collapseWhitespace((row.note_tweet?.text || row.text).replaceAll("\0", ""));
    if (!body) throw invalid();
    if (!body.toLowerCase().includes(word)) continue;
    const item: Capture = {
      type: row.id === row.conversation_id ? "post" : "comment",
      externalId: row.id,
      threadId: row.conversation_id,
      title: "X · 讨论 " + row.conversation_id,
      text: truncate(body, 500),
      url: "https://x.com/i/status/" + row.id,
      authorKey: row.author_id
        ? "x:" +
          createHash("sha256")
            .update("x:" + row.author_id)
            .digest("hex")
        : null,
      publishedAt: row.created_at ?? null,
    };
    items.push(item);
  }
  return {
    items,
    cursor: { key },
    more: false,
    incomplete: !!data.meta?.next_token,
    requests: local ? 0 : 1,
    note:
      (local ? "已读本机授权文件" : "已读获准的 X 数据页") +
      (data.meta?.next_token ? "，上游还有分页，未跟随。" : "，仅读当前快照。") +
      "未请求 X 计费接口。",
  };
}
