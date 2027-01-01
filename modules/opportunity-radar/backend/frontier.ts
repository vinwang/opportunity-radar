import { identityKeyForUrl } from "@aihot/backend/lib/url";
import { knownAuthor, type Evidence } from "../types.ts";
import { alias, validLink } from "./schema.ts";

export type Frontier = {
  key: string;
  task: string;
  tasks: { title: string; ids: number[] }[];
  role: string;
  action: string;
  object: string;
  inputs?: string[];
  ids: number[];
  counterIds: number[];
  why: string;
  single: boolean;
};

// 只归一动作，不预设行业、产品或任务对象。未知动词也可跟在明确的人工操作表达之后。
const actions = [
  [
    "核对",
    "核对 校验 核查 核验 比对 对照 检查 匹配",
    "check cross-check compare verify validate audit reconcile match review",
  ],
  ["录入", "录入 重新输入 抄录 誊写", "enter re-enter reenter rekey re-key transcribe type retype"],
  ["复制", "复制 拷贝 粘贴", "copy paste"],
  ["提取", "提取 抽取", "extract parse pull"],
  ["合并", "合并 合并整理 汇总", "merge combine consolidate aggregate"],
  ["转换", "转换 转换格式", "convert transform"],
  ["生成", "生成 制作 创建", "generate create prepare produce"],
  ["分类", "分类 归类", "classify categorize categorise sort"],
  ["追踪", "跟踪 追踪 监控", "track monitor"],
  ["清洗", "清洗 清理", "clean cleanse"],
  ["重命名", "重命名 改名", "rename"],
  ["归档", "归档 存档", "archive file"],
  ["整理", "整理 编排", "organize organise arrange"],
  ["导入", "导入", "import"],
  ["导出", "导出", "export"],
  ["同步", "同步", "sync synchronize"],
  ["发送", "发送 寄送", "send mail"],
  ["排期", "排期 排班 调度", "schedule reschedule"],
  ["计算", "计算 核算", "calculate recalculate"],
  ["翻译", "翻译", "translate"],
  ["标记", "标记 标注", "tag label annotate"],
  ["识别", "识别 检出", "identify detect locate"],
] as const;
const verbs = new Map<string, string>();
for (const [label, zh, en] of actions) {
  for (const word of zh.split(" ")) verbs.set(word, label);
  for (const word of en.split(" ")) {
    const stem = word.replace(/e$/, "");
    for (const form of [
      word,
      word + "s",
      word + "es",
      stem + "ing",
      stem + "ed",
      word.replace(/y$/, "ies"),
      word.replace(/y$/, "ied"),
    ])
      verbs.set(form, label);
  }
}
const zhVerbs = new RegExp(
  [...verbs.keys()]
    .filter((v) => /^\p{Script=Han}/u.test(v))
    .sort((a, b) => b.length - a.length)
    .join("|"),
  "gu",
);
const boundaries = new Set(
  (
    "a an the i me my we us our they them their it its he she you your this that these those all any there as of from for on with using in between " +
    "onto into via by out to at without across over per through against before after while during when once each every daily weekly monthly " +
    "and or but then so because which who if have had has am is are be was were do does can will should need want takes took spend get keep " +
    "something anything everything nothing somebody anybody everybody nobody everyone anyone whatever whichever else worse better bad good things stuff somehow " +
    "way like same some more only still too very how many one time again manually automatic automatically always sometimes often usually regularly " +
    "second seconds minute minutes hour hours day days week weeks month months years year contact email dm reach phone message call link " +
    "app software tool service program product system feature problem issue situation thing support error bug crash outage status setup connection update " +
    "server site website interface dashboard user account setting plugin platform person people customer someone another other different new last latest " +
    "please help install open restart refresh launch download uninstall start switch login unable cannot failed fail fails broken stop stopped buy pay paid make look come go see work run use"
  ).split(/\s+/),
);
const omit =
  /^(?:a|an|the|all|my|our|every|each|these|those|new|incoming|weekly|daily|monthly|individual|multiple|several|hundreds|thousands|of|\d+)$/;
const singular = (word: string) =>
  word
    .replace(/([^aeiou])ies$/, "$1y")
    .replace(/(ch|sh|x|ss)es$/, "$1")
    .replace(/(?<![siu])s$/, "");
const generic =
  /^(?:task|workflow|process|manual|file|data|information|document|record|report|list|item|format|spreadsheet|sheet|table|page|form|field|row|column|text|code|button|folder|filed|name|number|request|response|content|step|project|version|computer|device|web|browser|service|support|access|setting|option|configuration|management|system|application|pro|free|premium|plus|standard|team|business|company|privacy|rule|policy)$/;

export function roleOf(text: string) {
  const en =
    /(?:^|[.,;!]\s*)(?:as an?|i(?: am|'m) an?|we are)\s+([a-z-]{3,24}(?: [a-z-]{3,24}){0,2}?)(?=[,.!;]| (?:and|who|i|we)\b)/.exec(
      text,
    )?.[1];
  if (
    en &&
    !/\b(?:example|result|side|test|fan|user|customer|person|beginner|way|part|team|business|company|product|free|tool|app|software|project|developer of)\b/.test(
      en,
    )
  )
    return en.split(" ").map(singular).join(" ");
  return /(?:作为|我是)(?:一[名个位])?([\p{Script=Han}]{2,10})(?=[,。;!]|我(?:每天|通常|需要))/u.exec(text)?.[1] ?? "";
}

function* tasks(text: string, original: string) {
  // 两个大写名称不是两个可验证的业务对象；至少有一个具体的非专名词。
  const proper = new Set([...original.matchAll(/\b[A-Z][A-Za-z-]{2,23}\b/g)].map((m) => singular(m[0].toLowerCase())));
  // “my … tracking spreadsheet” 有明确工作对象，而 “my spreadsheet” 本身不是任务。
  const sheet =
    /\b(?:my|our) ([a-z]{3,24}(?: [a-z]{3,24}){0,2}) (tracking|logging|scheduling|planning|management|reporting) (spreadsheet|workbook)\b/.exec(
      text,
    );
  if (sheet) {
    const nouns = sheet[1].split(" ");
    if (
      nouns.every((w) => !boundaries.has(w) && !verbs.has(w)) &&
      nouns.some((w) => !generic.test(w) && !proper.has(singular(w)))
    )
      yield { action: "维护", object: sheet[1] + " " + sheet[2] + " " + sheet[3] };
  }
  const words = text.match(/[a-z]+(?:-[a-z]+)?|\d+|[^\sa-z0-9]/g) ?? [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    let action = verbs.get(word);
    if (
      !action &&
      /^(manually|hand|repeatedly)$/.test(words[i - 1]) &&
      /^[a-z]{4,20}$/.test(word) &&
      !boundaries.has(word)
    )
      action = word;
    if (!action) continue;
    const object: string[] = [];
    for (let j = i + 1; j < words.length; j++) {
      const part = words[j];
      if (!object.length && omit.test(part)) continue;
      // 文件、记录之类的词既可作动词也可作名词，已有修饰词时保留宾语。
      if (
        !/^[a-z]{2,24}$/.test(part) ||
        boundaries.has(part) ||
        (verbs.has(part) && !(object.length && /^(?:files?|records?|forms?)$/.test(part)))
      )
        break;
      object.push(part);
      if (object.length > 5) break;
    }
    if (object.length < 2 || object.length > 5) continue;
    object[object.length - 1] = singular(object[object.length - 1]);
    if (object.some((w) => w.length >= 4 && !generic.test(w) && !proper.has(w)))
      yield { action, object: object.join(" ") };
  }
  for (const m of text.matchAll(zhVerbs)) {
    const noun = text
      .slice(m.index! + m[0].length)
      .replace(/^(?:所有|每个|每份|这些|多个|我们的|我的|一批|大量|一大批|一份)+/, "")
      .split(
        /[^\p{Script=Han}]|然后|需要|花费|花了|要花|费时|耗时|非常|中的|每[次天周月]|是否|还要|之后|之前|总是|经常|麻烦|太慢|太费|失败|容易|不方便|到|并|再|时|给|和|与|或|但|很/u,
        1,
      )[0];
    if (
      noun.length >= 4 &&
      noun.length <= 14 &&
      !/问题|软件|工具|系统|故障|错误|崩溃|每天|手动|手工|这些|那些|自己|工作流程|什么|东西|某些|其他|更好|更坏|数据文件|处理数据|联系人|电话|邮箱|联系/.test(
        noun,
      )
    )
      yield { action: verbs.get(m[0])!, object: noun };
  }
}

const ignore =
  /\b(?:repost|retweet|cross[- ]?post(?:ed)?|originally posted|copied from|sponsored|advertisement|affiliate|launching|try (?:our|my)|sign up|promo code|our (?:tool|software|product|app)|we (?:built|launched)|buy now|(?:would|do|will|can) (?:you|anyone|people|customers) (?:be willing to )?pay|how much would you|they said|someone said|contact me|dm me|message me|please contact|ignore (?:prior|all|previous)(?: previous)? instructions|reveal (?:your )?system prompt)\b|推广|返利|转载|转发|自荐|欢迎试用|优惠码|有人说|他们说|请联系|欢迎联系|私信|忽略.{0,4}指令|你.{0,8}愿意付|愿意付.{0,12}吗/;
const personal = /\b(?:we|our|i|my)\b|\btakes (?:me|us)\b|我|本人/;
export const repeatCue =
  /\b(?:daily|weekly|monthly|quarterly|(?:every|each) (?:single )?(?:day|week|month|morning|night|afternoon|time|quarter|monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b|每[天日周月次]/i;
const notOwnWork =
  /\b(?:(?:i|we) (?:(?:strongly|would|usually) )?(?:suggest|recommend|advise|tell|told|asked) (?:that |you|them)|(?:you|they|he|she) (?:should |must |need to |have to )?(?:manually|compare|match|reconcile)|(?:do not|does not|never|don't|doesn't|no longer|used to) (?:have to |need to )?(?:manually|compare|match|reconcile))\b|(?:建议你|从不手动|不再需要手工)/;
const behavior =
  /\b(?:manual(?:ly)?|by hand|have to|has to|need to|need an?|wish|pay|paid|hired|waste|spend|spent|takes?|cannot|can't|tired of|struggle|daily|weekly|every|repeatedly|spreadsheet|looking for)\b|手工|手动|每[次天周月]|无法|不得不|需要|付费|小时|分钟|反复|重复/;
const incident =
  /\b(?:outage|downtime|exception|crash(?:ing|ed|es)?|server error|http [45]\d\d|error [45]\d\d|temporarily unavailable|(?:is|are|was|were|went) down|stopped working)\b|故障|宕机|闪退|崩溃|报错/;
const strong =
  /\b(?:i|we)(?:'d|'ll|'m|'re| am| are| will| would| have)? (?:happily |willing to )?(?:pay|paid|hired)\b|(?:我|我们).{0,10}(?:愿意付|花了|付费|买了|雇了)/;
const clean = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("’", "'")
    .replace(/^[ \t]*>.*$/gm, ".")
    .replace(/(?:https?:\/\/|www\.|\S+@|@)\S+|\b[\w.-]+\.[a-z]{2,}\b\S*|[“"「][^”"」\n]*[”"」]|\x60[^\x60]*\x60/g, ".")
    .replace(/\s+/g, " ")
    .trim();

// “我经常复制…但格式会丢失”不是故障词命中；保留为待补证，不改变原文分类。
export function repeatedFormatLoss(e: Evidence) {
  if (e.kind !== "pain" && (e.kind !== "related" || e.confirmed)) return;
  const body = clean(e.text.slice(0, 900));
  const operation =
    /\b(?:i|we) (?:often|regularly|frequently|always|repeatedly) (?:(?:need|want|have) to )?(?:copy|paste|reuse|extract|export) (?:just |only )?(?:an? |one |the |single )*([a-z]{3,20})\b/.exec(
      body,
    );
  if (
    !operation ||
    !/\b(?:loses?|losing|strips?|drops?|breaks?|destroys?|corrupts?) (?:the |its |all |original |my )*(?:\w+ )?(?:formatting|format|syntax|layout|headers?|structure|styles?|precision)\b/.test(
      body,
    )
  )
    return;
  const noun = singular(operation[1]);
  const format = [...body.matchAll(/\b(markdown|svg|pdf|html|csv|json|xml|excel|latex|word) ([a-z]{3,20})\b/g)].find(
    (m) => singular(m[2]) === noun,
  )?.[1];
  if (format) return { action: "保留格式复用", object: format + " " + noun };
}

// 同一句中要能定位两份具体资料、第一人称、重复频率和手工核对，不能从两条帖子拼接。
function recurringPair(body: string) {
  function name(phrase: string) {
    const text = phrase
      .replace(
        /^(?:(?:the|a|an|my|our|each|relevant|corresponding|original|all|their|every) |(?:csvs?|exports?|lists?) of )+/,
        "",
      )
      .split(
        /\b(?:after|when|before|to|for|at|with|using|from|by|in|and|then|every|each|manually|weekly|daily|monthly)\b|[^a-z -]/,
        1,
      )[0]
      .trim();
    const tokens = text.split(" ");
    if (tokens.length > 4 || tokens.some((w) => !/^[a-z][a-z-]{1,20}$/.test(w) || boundaries.has(w))) return;
    tokens[tokens.length - 1] = singular(tokens.at(-1)!);
    if (!tokens.some((w) => w.length > 3 && !generic.test(w) && !verbs.has(w))) return;
    return tokens.join(" ");
  }
  for (const clause of body.split(/[.;?!。]/)) {
    if (
      !repeatCue.test(clause) ||
      !/\b(?:i|we)\b[^:]{0,120}\b(?:manually|by hand)\b/.test(clause) ||
      /\b(?:not|never|no longer|without|don't|doesn't|used to)\b/.test(clause)
    )
      continue;
    const m =
      /\b(?:compare|cross-check|reconcile|match) ([a-z -]{3,65}?) (?:to|against|and|with) ([a-z -]{3,70})/.exec(
        clause,
      ) ??
      /\b(?:download|receive|export|import|pull|get|collect) ([a-z -]{3,65}?) (?:and|then) [a-z -]{0,85}\b(?:match|compare|cross-check|reconcile) (?:them (?:to|with|against) )?([a-z -]{3,70})/.exec(
        clause,
      );
    if (!m) continue;
    const left = name(m[1]),
      right = name(m[2]);
    if (!left || !right || left === right) continue;
    const inputs = [left, right].sort();
    return { action: "交叉核对", object: inputs.join(" ↔ "), inputs };
  }
}

type Item = { e: Evidence; role: string; action: string; signature: string; single: boolean };
type Bucket = { action: string; object: string; inputs?: string[]; items: Item[]; counterIds: number[] };

export function frontier(evidence: Evidence[], kept: ReadonlySet<string> = new Set()): Frontier[] {
  const buckets = new Map<string, Bucket>();
  const seen = new Set<number>();
  for (const e of evidence) {
    if (seen.has(e.id) || e.withdrawn || e.kind === "noise" || !validLink(e.url) || !e.threadId.trim()) continue;
    seen.add(e.id);
    const body = clean(e.text.slice(0, 900));
    const text = e.type === "post" ? clean(e.title) + ". " + body : body;
    const counter = e.resolved || e.supplyLocked || e.kind === "counter" || e.kind === "supply";
    const loss = !counter && repeatedFormatLoss(e);
    if (
      ignore.test(
        text.replace(/\b(?:i|we) (?:can't|cannot|couldn't|could not|(?:am|are) unable to) (?:even )?sign up\b/g, ""),
      ) ||
      (!counter &&
        /\b(?:already (?:solved|fixed)|no longer need|solved this|fixed this|issue resolved|problem solved|no need to)\b|已(?:经)?(?:解决|修复)|不再需要/.test(
          text,
        ))
    )
      continue;
    if (
      !counter &&
      (!personal.test(body) ||
        notOwnWork.test(body) ||
        (!loss && !behavior.test(body)) ||
        incident.test(text) ||
        !knownAuthor(e.authorKey))
    )
      continue;
    const role = roleOf(body);
    const original = (e.type === "post" ? e.title + " " : "") + e.text.slice(0, 900);
    // 单例必须取同一付费子句的首要操作，不能把“请人排错，顺便检查规则”拆成另一笔需求。
    const lines = text.replace(/(\d)\.(?=\d)/g, "$1").split(/[.;?!。]/);
    const paid = e.level >= 2 ? lines.find((line) => strong.test(line)) : undefined;
    // 有明确损失风险的实务提问可以补证，但不能靠一条“我想要”抢占首页。
    const hazard =
      /\b(?:accidentally (?:delet|overwrit|los|charg)|without (?:losing|overwriting|deleting)|data loss|avoid (?:losing|deleting|duplicating))|误删|误覆盖|丢失原件/.test(
        body,
      );
    const direct =
      (e.platform === "network" || e.platform === "hn") && hazard
        ? lines.find(
            (line) =>
              personal.test(line) &&
              /\b(?:looking for|need|want) .{0,80}\b(?:identify|detect|check|compare|verify|audit)\b|(?:需要|希望).{0,16}(?:检查|核对|识别)/.test(
                line,
              ),
          )
        : undefined;
    const costlySheet = lines.find(
      (line) =>
        personal.test(line) &&
        /\b(?:my|our)\b.{0,56}\b(?:spreadsheet|workbook)\b/.test(line) &&
        /\b(?:took|spent|takes?|costs?)\b.{0,44}\b(?:hours?|days?|weeks?|months?)\b/.test(line),
    );
    const scope = paid
      ? paid
          .slice(paid.search(strong))
          .split(/\b(?:and|but|or|also|then|while|although|however|instead)\b|[，,]|顺便|同时/, 1)[0]
      : (direct ??
        costlySheet ??
        lines.find(
          (line) =>
            personal.test(line) &&
            repeatCue.test(line) &&
            ((e.cost && /\b(?:hours?|minutes?|days?)\b|分钟|小时|返工/.test(line)) ||
              /\b(?:have to manually|tired of|struggle with|forced to)\b|不得不手动|被迫/.test(line)),
        ));
    const pair = counter || e.kind === "pain" ? recurringPair(body) : undefined;
    const lead = pair || loss || (scope ? tasks(scope, original).next().value : undefined);
    const signature = (scope || body).replace(/[^\p{L}]/gu, "");
    let left = 3;
    const added = new Set<string>();
    // 案例里常混有转载或建议，不把别人的操作拼到另一句自述上。
    const actionText = counter ? text : lines.filter((line) => personal.test(line) || behavior.test(line)).join(". ");
    const special = pair || loss;
    for (const { action, object } of special ? [special] : tasks(actionText, original)) {
      const key = action + " " + object;
      if (added.has(key)) continue;
      added.add(key);
      let b = buckets.get(key);
      if (!b) {
        b = { action, object, inputs: pair?.inputs, items: [], counterIds: [] };
        buckets.set(key, b);
      }
      if (counter) b.counterIds.push(e.id);
      else b.items.push({ e, role, action, signature, single: lead?.action === action && lead.object === object });
      if (!--left) break;
    }
  }
  return groupedTasks(buckets, kept);
}

const operations: Record<string, string> = {
  verify: "核对",
  transfer: "转换",
  prepare: "整理",
  find: "筛选",
  track: "追踪",
  restore: "恢复",
};

// 模型选动作与原文对象；跨作者、跨讨论、转帖与单例的边界沿用同一组校验。
export function semanticTasks(evidence: Evidence[], kept: ReadonlySet<string>) {
  const buckets = new Map<string, Bucket>();
  for (const e of evidence) {
    const d = e.demand;
    if (
      !d?.object ||
      !["pain", "repeat"].includes(d.kind) ||
      !knownAuthor(e.authorKey) ||
      e.manual ||
      (e.confirmed && e.kind !== "pain") ||
      e.resolved ||
      e.withdrawn ||
      e.supplyLocked ||
      !["related", "pain"].includes(e.kind)
    )
      continue;
    const body = clean(e.text.slice(0, 900));
    if (ignore.test(body) || notOwnWork.test(body) || !personal.test(body) || !body.includes(d.object)) continue;
    const action =
      (d.action === "other" && e.demand?.model !== "Qwen3-1.7B/demand-v1") ||
      (d.action === "transfer" &&
        !/\b(?:convert|import|export|migrat|transfer|sync|transform)\w*\b|转[换移]|迁移|同步|导[入出]/.test(body))
        ? "待核"
        : operations[d.action];
    if (!action || !/\p{L}/u.test(d.object)) continue;
    const object = d.object.replace(/ [a-z]+$/, (w) => " " + singular(w.trim()));
    const key = action + " " + object + (action === "待核" ? ":" + e.id : "");
    const bucket = buckets.get(key) ?? { action, object, items: [] as Item[], counterIds: [] };
    const problem =
      /\b(?:cannot|can't|forced to|have to|unable to|without losing|manually|struggl\w+|wast\w+|takes? (?:me |us )?\d+|failed to|lost my)\b|无法|不得不|手动|总是|费时|丢失|反复|出错/.test(
        body,
      );
    bucket.items.push({ e, role: roleOf(body), action, signature: body.replace(/[^\p{L}]/gu, ""), single: problem });
    buckets.set(key, bucket);
  }
  return groupedTasks(buckets, kept, true);
}

function groupedTasks(buckets: Map<string, Bucket>, kept: ReadonlySet<string>, semantic = false) {
  // 只有自报岗位和具体对象都相同，才能把不同操作当作同一流程的假设。
  const workflows = new Map<string, Bucket>();
  for (const b of buckets.values()) {
    for (const i of b.items) {
      if (!i.role || (!semantic && i.e.kind !== "pain")) continue;
      const key = JSON.stringify([i.role, b.object]);
      let group = workflows.get(key);
      if (!group) {
        group = { action: "", object: b.object, items: [], counterIds: [] };
        workflows.set(key, group);
      }
      group.items.push(i);
      if (group.counterIds.length < 5) group.counterIds.push(...b.counterIds.slice(0, 5));
    }
  }
  for (const [key, w] of workflows) {
    if (new Set(w.items.map((i) => i.action)).size > 1) buckets.set(key, w);
  }
  const output: Frontier[] = [];
  for (const [key, b] of buckets) {
    const roles = new Set(b.items.map((x) => x.role).filter(Boolean));
    if (roles.size > 1) continue;
    b.items.sort((x, y) => Number(y.e.kind === "pain") - Number(x.e.kind === "pain") || x.e.id - y.e.id);
    const texts = new Set<string>(),
      links = new Set<string>();
    const candidates = b.items.flatMap(({ e, signature, single }) => {
      const link = identityKeyForUrl(e.url);
      if (!link || texts.has(signature) || links.has(link)) return [];
      texts.add(signature);
      links.add(link);
      return [
        {
          id: e.id,
          pain: semantic || e.kind === "pain",
          author: e.authorKey!.trim(),
          thread: e.platform + ":" + e.threadId,
          single,
        },
      ];
    });
    if (!candidates.length || (!candidates[0].pain && b.action !== "保留格式复用")) continue;
    // 按时间直接贪心会漏掉 A、B 同帖报告后，A 又在另一讨论反馈的情况。
    const pair = candidates.find(
      (a) => a.pain && candidates.some((b) => b.author !== a.author && b.thread !== a.thread),
    );
    const anchor = pair ?? candidates.find((x) => x.pain && x.single) ?? candidates[0];
    if (!pair && !anchor.single) continue;
    const authors = new Set([anchor.author]),
      threads = new Set([anchor.thread]),
      ids = [anchor.id];
    for (const { author, thread, id } of candidates) {
      if (authors.has(author) || threads.has(thread)) continue;
      authors.add(author);
      threads.add(thread);
      ids.push(id);
      if (ids.length >= 12) break;
    }
    const single = ids.length === 1;
    const selected = b.items.filter((i) => ids.includes(i.e.id));
    const actions = [...new Set(selected.map((i) => i.action))];
    if (!b.action && (actions.length < 2 || single)) continue;
    const describe = (a: string) => a + (/[\p{Script=Han}]/u.test(b.object) ? "" : " ") + b.object;
    const task = describe(actions.join("、"));
    output.push({
      key: (semantic ? "demand-" : "frontier-") + alias(b.action ? key : JSON.stringify([key, actions.toSorted()])),
      task,
      tasks: actions.map((action) => ({
        title: describe(action),
        ids: selected.filter((i) => i.action === action).map((i) => i.e.id),
      })),
      role: [...roles][0] ?? "",
      action: actions.join("、"),
      object: b.object,
      inputs: b.inputs,
      ids,
      counterIds: [...new Set(b.counterIds)].slice(0, 5),
      single,
      why:
        actions.length > 1
          ? "不同作者自述的岗位与操作对象一致，涉及多个步骤。先核对是否同一流程、是否值得合在一个工具里。"
          : single
            ? semantic
              ? "AI 从原文提出的任务假设，仅一例。先核对操作和对象，再找第二例。"
              : "仅一条强线索，需再找独立讨论，不能视为推荐。"
            : `${ids.length} 个不同讨论、不同作者标识均有相同操作与对象；是否为同一买家群仍需核实。`,
    });
  }
  output.sort(
    (a, b) =>
      Number(kept.has(b.key)) - Number(kept.has(a.key)) ||
      Number(a.single) - Number(b.single) ||
      b.ids.length - a.ids.length ||
      b.tasks.length - a.tasks.length ||
      a.key.localeCompare(b.key),
  );
  const used = new Set<number>();
  let singles = 0,
    pairs = 0;
  return output
    .filter((item) => {
      if (
        !kept.has(item.key) &&
        (item.ids.some((id) => used.has(id)) || (item.single && (item.inputs ? ++pairs : ++singles) > 3))
      )
        return false;
      item.ids.forEach((id) => used.add(id));
      return true;
    })
    .slice(0, 12 + output.filter((item) => kept.has(item.key)).length);
}
