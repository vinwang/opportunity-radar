// Browser-only parsing. Only the selected, normalized feedback fields cross the HTTP boundary.
type Row = Record<string, unknown>;
const object = (x: unknown): x is Row => !!x && typeof x === "object" && !Array.isArray(x);
const str = (x: unknown) => (typeof x === "string" ? x.trim() : "");
const identifier = (x: unknown) => (Number.isSafeInteger(x) ? String(x) : str(x));
const fail = (where: string, why: string): never => {
  throw new Error(where + "：" + why);
};
const bytes = (s: string) => new TextEncoder().encode(s).length;
const sizeLimit = 1024 * 1024;
const account =
  /^(?:passwords?|passwd|account(?:s|Settings)?|direct[_-]?messages?|private[_-]?messages?|credentials?|login[_-]?history|密码|私信|账户信息)$/i;
const auth =
  /^(?:api[-_]?key|access[-_]?key|token|access[-_]?token|refresh[-_]?token|password|passwd|secret|signature|sig|key|auth(?:orization)?|session(?:id)?|cookies?|bearer|oauth.*|x-(?:amz|goog)-(?:signature|credential|security-token))$/i;

function timestamp(input: unknown, where: string) {
  if (input == null || input === "") return null;
  const s = str(input);
  const ms =
    typeof input === "number"
      ? input * 1000
      : /(?:Z|[+-]\d\d:?\d\d)$/i.test(s) || / [+-]\d{4} \d{4}$/.test(s)
        ? Date.parse(s)
        : NaN;
  if (!Number.isFinite(ms) || Math.abs(ms) >= 8.64e15) fail(where, "时间需为带时区的完整日期，未知请留空");
  return new Date(ms).toISOString();
}

function permalink(value: string, where: string) {
  const u = URL.parse(value);
  if (
    !u ||
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.port ||
    !u.hostname.includes(".") ||
    /(^|\.)(local|internal|localhost)\.?$/i.test(u.hostname) ||
    /^\d+\.\d+\.\d+\.\d+$/.test(u.hostname) ||
    [...u.searchParams.keys()].some((k) => auth.test(k.trim())) ||
    [...new URLSearchParams(u.hash.slice(1)).keys()].some((k) => auth.test(k.trim()))
  )
    return fail(where, "请填写无账号凭据的公开 HTTPS 原文链接");
  return u.href;
}

const headers = new Map<string, string>();
for (const [k, names] of Object.entries({
  platform: ["来源平台", "平台", "来源"],
  url: ["链接", "链接地址", "原文地址", "原文链接", "网址", "link", "permalink"],
  text: ["内容", "原文", "正文", "简短转述", "评论内容", "原文短摘", "评论", "摘要", "content", "body", "comment"],
  title: ["标题", "主题", "名称"],
  type: ["类型", "材料类型", "记录类型"],
  externalId: ["编号", "原生id", "原生编号", "评论id", "主键", "id", "原始id", "帖子id"],
  threadId: ["话题id", "原帖id", "原帖编号", "讨论编号", "讨论串id", "讨论串编号", "根帖id", "conversationid"],
  publishedAt: ["发布时间", "发表时间", "原文时间", "日期", "时间", "date", "createdat"],
  updatedAt: ["更新时间"],
  group: ["分组", "类别", "任务分组"],
  authorKey: ["作者代号", "匿名代号", "非实名代号"],
}))
  for (const name of [k.toLowerCase(), ...names]) headers.set(name, k);

function csv(text: string, accept: (row: Row, where: string) => void) {
  let line = 1,
    start = 1,
    cell = "",
    row: string[] = [],
    keys: string[] | undefined;
  let state: "open" | "quoted" | "closed" = "open";
  function finish() {
    if (row.length === 1 && !row[0].trim()) return;
    const where = `CSV 第 ${start} 行`;
    if (!keys) {
      const names = row.map((k) =>
        k
          .trim()
          .toLowerCase()
          .replace(/[\s_-]/g, ""),
      );
      if (names.some((k) => account.test(k))) fail(where, "仅支持反馈片段，不接收账号导出");
      keys = names.map((k) => headers.get(k) ?? "");
      if (!keys.includes("url") || !keys.includes("text")) fail(where, "至少要有链接（url）和正文（text）列");
      if (keys.some((k, i) => k && keys!.indexOf(k) !== i)) fail(where, "有重复表头，请检查列名和别名");
    } else {
      if (row.length !== keys.length) fail(where, "列数与表头不符");
      accept(Object.fromEntries(keys.flatMap((k, i) => (k && row[i].trim() ? [[k, row[i]]] : []))), where);
    }
  }
  // A quoted field may span several lines. Report its physical starting line, not the record index.
  for (let i = 0; i <= text.length; i++) {
    const char = text[i] ?? "\n";
    if (state === "quoted") {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else state = "closed";
      } else {
        cell += char;
        if (char === "\n") line++;
      }
    } else if (char === "," || char === "\n") {
      row.push(cell);
      cell = "";
      state = "open";
      if (row.length > 256) fail(`CSV 第 ${start} 行`, "列数过多");
      if (char === "\n") {
        finish();
        row = [];
        start = ++line;
      }
    } else if (char === '"' && !cell && state === "open") state = "quoted";
    else if (state === "closed" || char === '"') fail(`CSV 第 ${line} 行`, "引号或分隔符错误");
    else cell += char;
  }
  if (state === "quoted") fail(`CSV 第 ${start} 行`, "引号未闭合");
}

function normalize(row: Row, fallback: string, where: string): Row {
  const platform = (str(row.platform) || fallback || "web").toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,29}$/.test(platform)) fail(where, "平台代码不正确");
  const url = permalink(str(row.url), where);
  const text = str(row.text);
  const title = str(row.title) || [...text].slice(0, 75).join("");
  const type = str(row.type) || "post";
  const comment = /^(comment|reply|评论|回复)$/i.test(type);
  if (!comment && !/^(post|主帖|帖子|文章|网页|原帖)$/i.test(type)) fail(where, "材料类型应为 post 或 comment");
  if (
    (row.externalId !== undefined && !identifier(row.externalId)) ||
    (row.threadId !== undefined && !identifier(row.threadId))
  )
    fail(where, "原生 ID 或原帖 ID 无效，长编号请用字符串");
  const externalId = identifier(row.externalId) || (platform === "web" ? url : "");
  const threadId = identifier(row.threadId) || (comment ? "" : externalId);
  if (!externalId || !threadId) fail(where, "缺少原生 ID 或原帖编号，长编号请用字符串");
  if (!text || !title) fail(where, "缺少原文或摘要");
  const out: Row = {
    platform,
    externalId,
    threadId,
    type: comment ? "comment" : "post",
    url,
    title,
    text,
    publishedAt: timestamp(row.publishedAt, where),
  };
  if (row.updatedAt != null) out.updatedAt = timestamp(row.updatedAt, where);
  for (const k of ["authorKey", "group", "reason"]) {
    if (row[k] == null) continue;
    if (typeof row[k] !== "string") fail(where, "分组、代号或备注需要使用文字");
    if (str(row[k])) out[k] = str(row[k]);
  }
  for (const k of ["resolved", "cost"]) {
    if (row[k] === undefined) continue;
    if (typeof row[k] !== "boolean") fail(where, "状态应为布尔值");
    out[k] = row[k];
  }
  if (row.confirmed !== undefined && row.confirmed !== false) fail(where, "导入不能直接确认需求或成交");
  if (row.level !== undefined) {
    if (typeof row.level !== "number" || ![0, 1, 2, 3].includes(row.level)) fail(where, "导入不能直接确认需求或成交");
    out.level = row.level;
  }
  if (row.kind !== undefined) {
    if (!["pain", "counter", "supply", "noise", "related"].includes(str(row.kind))) fail(where, "反馈性质不正确");
    out.kind = str(row.kind);
  }
  for (const [k, limit] of Object.entries({
    title: 220,
    text: 2400,
    url: 2000,
    externalId: 320,
    threadId: 320,
    authorKey: 180,
    group: 80,
    reason: 500,
  }))
    if (typeof out[k] === "string" && (out[k].length > limit || out[k].includes("\0")))
      fail(where, `${k} 太长或含空字符，最多 ${limit} 字符`);
  return out;
}

function xPost(item: Row, where: string): Row {
  const post = object(item.tweet) ? item.tweet : item;
  const id = identifier(post.id_str ?? post.id);
  const text = str(post.full_text) || str(post.text);
  if (!/^[1-9]\d{0,24}$/.test(id) || !text) fail(where, "X 帖子需要精确 ID 和正文，长 ID 必须是字符串");
  const reply =
    !!(
      post.in_reply_to_status_id_str ||
      post.in_reply_to_status_id ||
      post.in_reply_to_user_id ||
      post.in_reply_to_user_id_str
    ) ||
    (Array.isArray(post.referenced_tweets) && post.referenced_tweets.some((r) => object(r) && r.type === "replied_to"));
  const conversation = post.conversation_id_str ?? post.conversation_id;
  const threadId = conversation == null && !reply ? id : identifier(conversation);
  if (!/^[1-9]\d{0,24}$/.test(threadId)) fail(where, "X 回复需保留 conversation_id，不能用回复 ID 代替原帖");
  return {
    platform: "x",
    externalId: id,
    threadId,
    type: reply || threadId !== id ? "comment" : "post",
    url: "https://x.com/i/status/" + id,
    text,
    publishedAt: post.created_at,
  };
}

export function parseImport(input: string, platform: string): { items: Row[]; skipped: number; format: string } {
  if (bytes(input) > sizeLimit) fail("文件", "请拆分到每批 1 MB 以内");
  const text = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!text.trim()) fail("导入", "请先选择文件或粘贴数据");
  let total = 0,
    skipped = 0,
    format = "CSV";
  const items: Row[] = [];
  function count(where: string) {
    if (++total > 100) fail(where, "单批最多 100 条，请拆分后再导入");
  }
  function append(row: Row, where: string) {
    count(where);
    items.push(normalize(row, platform, where));
  }
  function reddit(list: unknown, where: string, root = "", depth = 0) {
    if (depth > 30) fail(where, "回复层级过深，请拆分");
    if (!object(list) || list.kind !== "Listing" || !object(list.data) || !Array.isArray(list.data.children))
      return fail(where, "无效的 Reddit Listing");
    list.data.children.forEach((child: unknown, i: number) => {
      const loc = where + " / 第 " + (i + 1) + " 条";
      if (!object(child) || !object(child.data)) return fail(loc, "缺少 Reddit 对象");
      const d = child.data;
      if (child.kind === "more") {
        count(loc);
        skipped++;
        return;
      }
      if (child.kind !== "t1" && child.kind !== "t3") fail(loc, "仅支持帖子和评论");
      const comment = child.kind === "t1",
        id = identifier(d.id);
      const raw = comment ? str(d.body) : str(d.selftext);
      const path = str(d.permalink).split(/[?#]/)[0];
      const linkPost = /\/comments\/([a-z0-9]+)(?:\/|$)/i.exec(path)?.[1];
      const parent = /^t3_/.test(str(d.parent_id)) ? str(d.parent_id) : "";
      const thread = comment ? str(d.link_id) || root || parent || (linkPost ? "t3_" + linkPost : "") : "t3_" + id;
      if (d.removed_by_category || /^\[(deleted|removed)\]$/i.test(raw)) {
        count(loc);
        skipped++;
      } else {
        if (!/^[a-z0-9]+$/i.test(id)) fail(loc, "缺少合法 Reddit 原生 ID");
        if (
          !/^t3_[a-z0-9]+$/i.test(thread) ||
          (root && root !== thread) ||
          (parent && parent !== thread) ||
          (linkPost && "t3_" + linkPost !== thread)
        )
          fail(loc, "缺少或冲突的 Reddit 原帖编号 link_id");
        const safePath = /^\/(?:r\/\w+\/)?comments\/[a-z0-9]+(?:\/[\w%-]+)?(?:\/[a-z0-9]+)?\/?$/i.test(path);
        const href =
          safePath && (!comment || path.replace(/\/$/, "").endsWith("/" + id))
            ? path
            : "/comments/" + thread.slice(3) + "/" + (comment ? "_/" + id + "/" : "");
        append(
          {
            platform: "reddit",
            externalId: child.kind + "_" + id,
            threadId: thread,
            type: comment ? "comment" : "post",
            title: comment ? "" : str(d.title),
            text: raw || (!comment ? str(d.title) : ""),
            publishedAt: d.created_utc,
            url: "https://www.reddit.com" + href,
          },
          loc,
        );
      }
      if (d.replies) reddit(d.replies, loc, thread, depth + 1);
    });
  }
  function youtube(thread: Row, where: string) {
    const top = object(thread.snippet) ? thread.snippet : null;
    const first = top?.topLevelComment;
    if (!object(first) || !object(first.snippet)) return fail(where, "缺少 YouTube 主评论");
    const video = str(top?.videoId) || str(first.snippet.videoId);
    if (!/^[a-zA-Z0-9_-]{11}$/.test(video)) fail(where, "缺少有效视频 ID");
    const head = str(first.id);
    function comment(entry: unknown, loc: string, isReply: boolean) {
      if (!object(entry) || !object(entry.snippet)) return fail(loc, "缺少评论内容");
      const id = str(entry.id),
        s = entry.snippet;
      if (
        id.length > 256 ||
        Object.hasOwn(Object.prototype, id) ||
        !/^[\w-]+(?:\.[\w-]+)*$/.test(id) ||
        (isReply && s.parentId !== head) ||
        (s.videoId && s.videoId !== video)
      )
        fail(loc, "评论编号、父评论或视频不匹配");
      const body = str(s.textOriginal) || str(s.textDisplay);
      append(
        {
          platform: "youtube",
          externalId: id,
          threadId: head,
          type: "comment",
          title: "YouTube · " + video,
          text: body,
          url: "https://www.youtube.com/watch?v=" + video + "&lc=" + id,
          publishedAt: s.publishedAt,
          updatedAt: s.updatedAt,
        },
        loc,
      );
    }
    comment(first, where, false);
    const replies = thread.replies == null ? [] : object(thread.replies) ? thread.replies.comments : null;
    if (!Array.isArray(replies)) return fail(where, "回复列表格式错误");
    replies.forEach((r, i) => comment(r, where + " / 回复 " + (i + 1), true));
    const expected = top?.totalReplyCount;
    if (
      expected !== undefined &&
      (typeof expected !== "number" || !Number.isSafeInteger(expected) || expected < replies.length)
    )
      fail(where, "回复总数与片段不一致");
    if (typeof expected === "number" && expected > replies.length) {
      skipped += expected - replies.length;
      format = "YouTube 评论（回复未导全）";
    }
  }
  if (!/^\s*[\[{]/.test(text)) csv(text, append);
  else {
    let parsed: unknown;
    let hasAccount = false;
    try {
      parsed = JSON.parse(text, (k, v) => {
        if (account.test(k)) hasAccount = true;
        return v;
      });
    } catch (e) {
      const line = /line (\d+)/i.exec((e as Error).message)?.[1];
      fail("JSON" + (line ? " 第 " + line + " 行" : ""), "语法错误，请检查引号、逗号和括号");
    }
    const obj = object(parsed) ? parsed : null;
    const rows = Array.isArray(parsed)
      ? parsed
      : Array.isArray(obj?.items)
        ? obj.items
        : Array.isArray(obj?.data)
          ? obj.data
          : Array.isArray(obj?.posts)
            ? obj.posts
            : obj?.kind === "Listing"
              ? [obj]
              : null;
    if (!rows || hasAccount) return fail("JSON", "请只提供帖子或评论列表，不要上传整个账号导出");
    const first = rows[0];
    const native = object(first) && ("externalId" in first || ("url" in first && "platform" in first));
    format =
      !native && object(first) && first.kind === "Listing"
        ? "Reddit Listing"
        : !native && object(first) && object(first.snippet) && "topLevelComment" in first.snippet
          ? "YouTube 评论"
          : !native &&
              object(first) &&
              (object(first.tweet) ||
                platform === "x" ||
                Array.isArray(obj?.posts) ||
                ("id_str" in first && "full_text" in first) ||
                ("conversation_id" in first && "text" in first) ||
                (Array.isArray(obj?.data) && ("text" in first || "full_text" in first)))
            ? "X 帖子"
            : "雷达 JSON";
    rows.forEach((row, i) => {
      const where = "JSON 第 " + (i + 1) + " 条";
      if (!object(row)) return fail(where, "只接受单条帖子或评论，不能包含账号信息");
      if (format === "Reddit Listing") reddit(row, where);
      else if (format.startsWith("YouTube")) youtube(row, where);
      else if (format === "X 帖子") append(xPost(row, where), where);
      else append(row, where);
    });
  }
  if (!items.length) fail("导入", skipped ? "记录均已删除或不可读取" : "没有可导入的帖子或评论");
  if (bytes(JSON.stringify({ items })) > sizeLimit) fail("导入", "规范化后超过 1 MB，请拆分导入");
  return { items, skipped, format };
}
