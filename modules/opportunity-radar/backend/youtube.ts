import { createHash } from "node:crypto";
import { z } from "zod";
import { collapseWhitespace, truncate } from "@aihot/backend/lib/text";
import type { Capture, Options, Page, Source } from "./collect.ts";
import { CollectError, fetchApiJson, formatError } from "./collect-net.ts";

const videoPattern = /^[\w-]{11}$/;
const channelPattern = /^UC[\w-]{22}$/;

export function validateYoutube(target: string): string | null {
  return typeof target === "string" && (videoPattern.test(target) || channelPattern.test(target))
    ? null
    : "请填写 11 位 YouTube 视频 ID 或 UC 开头的 24 位频道 ID";
}

const video = z.string().regex(videoPattern);
const id = z
  .string()
  .max(256)
  .regex(/^[\w-]+(?:\.[\w-]+)*$/)
  .refine((s) => !Object.hasOwn(Object.prototype, s));
const count = z.int().nonnegative();
const token = z.string().min(1).max(2048);
const stamp = z.iso.datetime({ offset: true });
const comment = z.object({
  id,
  snippet: z.object({
    publishedAt: stamp,
    updatedAt: stamp,
    textDisplay: z.string(),
    videoId: video.optional(),
    authorChannelId: z.object({ value: z.string() }).nullish(),
    parentId: id.optional(),
  }),
});
const thread = z.object({
  snippet: z.object({
    topLevelComment: comment,
    totalReplyCount: count,
    videoId: video.optional(),
    channelId: z.string().optional(),
    isPublic: z.literal(true).optional(),
  }),
  replies: z.object({ comments: z.array(comment) }).optional(),
});
const response = z.object({ items: z.array(z.unknown()).max(100), nextPageToken: token.optional() });

// 保留既有视频的二元回复队列；频道每个父评论各自携带视频 ID，不能用频道 ID 拼观看地址。
const references = z.record(id, z.array(id).length(1));
const progress = z.object({
  key: z.string(),
  known: references,
  current: references.optional(),
  threads: z.array(z.union([z.tuple([id, count]), z.tuple([id, count, video])])).optional(),
  token: token.optional(),
  replyToken: token.optional(),
  seen: z.array(id).optional(),
});

export async function collectYoutube(s: Source, opts: Options): Promise<Page> {
  const invalid = validateYoutube(s.target);
  if (invalid) throw new CollectError("invalid", invalid);
  const channel = channelPattern.test(s.target);
  const key = JSON.stringify([s.kind, s.target, s.query]);
  const parsed = progress.safeParse(Object.keys(s.cursor).length ? s.cursor : { key, known: {} });
  if (!parsed.success || parsed.data.key !== key) throw new CollectError("invalid", "采集位置与来源不符，请重置进度");
  const c = parsed.data;
  const pending = c.threads?.[0];
  if ((pending && (pending.length === 3) !== channel) || (!pending && (c.replyToken || c.seen)) || (channel && c.token))
    throw formatError();
  const pageToken = pending ? c.replyToken : c.token;
  const url = new URL("https://www.googleapis.com/youtube/v3/" + (pending ? "comments" : "commentThreads"));
  url.searchParams.set("textFormat", "plainText");
  url.searchParams.set("maxResults", "100");
  url.searchParams.set("part", pending ? "snippet" : "snippet,replies");
  if (pending) url.searchParams.set("parentId", pending[0]);
  else {
    url.searchParams.set(channel ? "allThreadsRelatedToChannelId" : "videoId", s.target);
    url.searchParams.set("order", "time");
  }
  if (pageToken) url.searchParams.set("pageToken", pageToken);
  const page = response.safeParse(await fetchApiJson(url, opts));
  if (!page.success || (pageToken && page.data.nextPageToken === pageToken)) throw formatError();

  const items: Capture[] = [];
  const current = (c.current ??= {});
  const emit = (videoId: string, threadId: string, commentId: string, snippet?: z.infer<typeof comment>["snippet"]) => {
    if (snippet) {
      if ((snippet.parentId && snippet.parentId !== threadId) || (snippet.videoId && snippet.videoId !== videoId))
        throw formatError();
      if (!snippet.textDisplay.toLowerCase().includes(s.query.toLowerCase()) && !Object.hasOwn(c.known, commentId)) return;
      current[commentId] = [threadId];
    }
    const author = snippet?.authorChannelId?.value;
    items.push({
      externalId: commentId,
      threadId,
      type: "comment",
      url: `https://www.youtube.com/watch?v=${videoId}&lc=${commentId}`,
      title: `YouTube · ${videoId}`,
      text: truncate(collapseWhitespace((snippet?.textDisplay ?? "").replaceAll("\0", "")), 500),
      authorKey:
        author && author !== "[deleted]"
          ? "youtube:" +
            createHash("sha256")
              .update("youtube:" + author)
              .digest("hex")
          : null,
      publishedAt: snippet?.publishedAt ?? null,
      updatedAt: snippet?.updatedAt ?? null,
      withdrawn: !snippet,
    });
  };

  if (pending) {
    const [parent, expected, videoId = s.target] = pending;
    const seen = (c.seen ??= []);
    for (const reply of z.array(comment).parse(page.data.items)) {
      if (reply.id === parent) throw formatError();
      emit(videoId, parent, reply.id, reply.snippet);
      seen.push(reply.id);
    }
    c.replyToken = page.data.nextPageToken;
    if (!c.replyToken) {
      // 翻页时回复数发生变化，不据不完整的快照撤回旧回复。
      if (new Set(seen).size !== expected)
        for (const [prior, ref] of Object.entries(c.known)) if (ref[0] === parent) current[prior] = ref;
      c.threads!.shift();
      delete c.seen;
    }
  } else {
    if (!channel) c.token = page.data.nextPageToken;
    for (const t of z.array(thread).parse(page.data.items)) {
      const top = t.snippet.topLevelComment;
      const videoId = t.snippet.videoId ?? top.snippet.videoId ?? (channel ? null : s.target);
      if (
        !videoId ||
        (!channel && videoId !== s.target) ||
        (channel && t.snippet.channelId && s.target !== t.snippet.channelId)
      )
        throw formatError();
      if (top.snippet.parentId) throw formatError();
      emit(videoId, top.id, top.id, top.snippet);
      const replies = t.replies?.comments ?? [];
      if (t.snippet.totalReplyCount !== replies.length || new Set(replies.map((r) => r.id)).size !== replies.length) {
        (c.threads ??= []).push(
          channel ? [top.id, t.snippet.totalReplyCount, videoId] : [top.id, t.snippet.totalReplyCount],
        );
      } else
        for (const reply of replies) {
          if (reply.id === top.id) throw formatError();
          emit(videoId, top.id, reply.id, reply.snippet);
        }
    }
  }
  const more = !!(c.token || c.threads?.length);
  if (!more) {
    // 频道只看最新 100 个顶级讨论，离开窗口不能说明删除；单视频则已走完外层和回复分页。
    if (!channel)
      for (const [prior, [root]] of Object.entries(c.known)) if (!Object.hasOwn(current, prior)) emit(s.target, root, prior);
    c.known = current;
    delete c.current;
  }
  return { items, cursor: c, more, requests: 1 };
}
