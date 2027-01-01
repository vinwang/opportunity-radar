import { beijingDate } from "@aihot/contracts/time";
import { stripTags, truncate } from "@aihot/backend/lib/text";
import { identityKeyForUrl } from "@aihot/backend/lib/url";
import type { Evidence } from "../types.ts";
import { noteLoss } from "../signals.ts";
import { publicHost } from "./collect-dns.ts";
import { validLink } from "./schema.ts";

export type Alternative = {
  name: string;
  url: string;
  capability: string;
  price: string | null;
  checkedAt: string;
  question: string;
  evidenceId?: number;
};

// 官网核对日固定，不把每次打开工作台当成重新查价。价格只表示挂牌或套餐，不代表有人付款。
const checkedAt = "2026-12-28";
function offer(name: string, url: string, capability: string, price: string | null, question: string): Alternative {
  return { name, url, capability, price, checkedAt, question };
}

const catalog = [
  {
    terms: [/\bmarkdown tables?\b|markdown 表格/],
    offers: [
      offer(
        "TableConvert",
        "https://tableconvert.com/markdown-to-csv",
        "可粘贴 Markdown 表格，预览并导出 CSV。",
        "有免费在线转换页",
        "如果能取得表格原文，现成转换器是否已解决？不要把私有对话上传到第三方。",
      ),
      offer(
        "TablesGenerator",
        "https://www.tablesgenerator.com/markdown_tables",
        "支持粘贴表格、导入表格代码和预览 Markdown 输出。",
        null,
        "真正费时的是转换格式，还是在整段回复里完整选中一张表？",
      ),
    ],
  },
  {
    terms: [/\bduplicate files?\b|重复文件/],
    offers: [
      offer(
        "dupeGuru",
        "https://dupeguru.voltaicideas.net/",
        "按文件名或内容查找电脑中的重复文件，支持模糊文件名匹配。",
        null,
        "本地可读副本是否已足够？云盘占位文件和在线原件能否安全区分？",
      ),
      offer(
        "rclone · 重复项列表",
        "https://rclone.org/commands/rclone_dedupe/",
        "提供按哈希识别内容重复及只列出、不改动的 list 模式。其他模式可能会修改文件。",
        null,
        "先确认目标存储是否支持所需哈希和只读授权。现成列表是否已经足以作判断？",
      ),
    ],
  },
  {
    terms: [/\b(?:tracking|logging|management) (?:spreadsheets?|workbooks?)\b|跟踪表格|管理台账/],
    offers: [
      offer(
        "Calc · 表格筛选",
        "https://help.libreoffice.org/latest/en-US/text/scalc/guide/filters.html",
        "支持自动筛选和多条件筛选，可只显示符合规则的记录。",
        "免费开源办公套件中的内置功能",
        "哪些操作是现有筛选条件无法完成的？",
      ),
      offer(
        "Calc · 数据有效性",
        "https://help.libreoffice.org/latest/en-US/text/scalc/guide/validity.html",
        "可设置录入规则。粘贴或已有数据不会在输入时触发规则，另有标记无效数据的检查。",
        "免费开源办公套件中的内置功能",
        "交付前跑一次内置检查是否就够？",
      ),
    ],
  },
  {
    terms: [
      /工作流|自动化|邮件|定时任务|\b(?:webhooks?|workflows?|automations?|emails?|cron|n8n)\b/,
      /重发|重复发送|漏发|漏执行|漏通知|送达|静默失败|工作流监测|工作流监控|\b(?:monitoring|failure detection|duplicat\w* (?:deliveries|emails?|messages?|orders?|notifications?|runs?|webhooks?)|(?:sent|delivered|sends?|ran) (?:\w+ ){0,4}twice|missed (?:notifications?|deliveries|runs?)|(?:fail\w* silently|silently fail\w*)|undelivered|(?:workflows?|webhooks?|emails?|messages?) delivery|delivery (?:reports?|status|receipts?|failures?)|deliverability|no ping|nothing delivered)\b/,
    ],
    offers: [
      offer(
        "n8n · 错误工作流",
        "https://docs.n8n.io/build/flow-logic/handle-errors-gracefully",
        "可在执行失败时触发通知，也可用 Stop And Error 主动把指定条件判作失败。",
        null,
        "能否用现有节点判断漏发，还是必须独立核对外部系统的结果？",
      ),
      offer(
        "Resend · 邮件事件",
        "https://resend.com/docs/webhooks/event-types",
        "区分发送请求成功、收件服务器已接收、延迟及退信；服务器接收不等于用户已读。",
        null,
        "把事件与业务单号对照，能否查出同一订单的重复发送和从未发起的邮件？",
      ),
      offer(
        "Healthchecks.io",
        "https://healthchecks.io/pricing/",
        "按定时任务数量和保留的日志条数划分监测套餐。",
        "Hobbyist 免费监测 20 个任务；Business 月付 $20，100 个任务（币种以结算页为准）",
        "定时任务按时运行但实际处理了零条时，仅用心跳告警能否发现？",
      ),
      offer(
        "Make · 未完成的执行",
        "https://help.make.com/incomplete-executions",
        "启用后保存出错的运行，支持自动重试部分错误或人工处理。",
        null,
        "重试前已发生的发送动作，能否可靠识别并避免重复？",
      ),
    ],
  },
  {
    terms: [
      /\bcsvs?\b|表格导入/,
      // 只负责导出的插件不是导入方案。
      /^(?!.*(?:\bexport\w*\b|导出))|\bimport\w*\b|导入/,
      /防损|前导零|列类型|列格式|类型|料号|字段映射|\b(?:columns?|leading zero\w*|types?|mapping|schema|conversion)\b/,
    ],
    offers: [
      offer(
        "LibreOffice Calc · 文本导入",
        "https://help.libreoffice.org/latest/en-US/text/shared/00/00000208.html",
        "导入时可在预览里指定文本列，保留编号开头的零。",
        "免费开源办公套件中的内置功能",
        "面对多家供应商不同列顺序的文件，是否仍要每天逐列手选？",
      ),
      offer(
        "Microsoft Power Query",
        "https://learn.microsoft.com/en-us/power-query/data-types",
        "对 CSV 等非结构化来源默认检测类型，可调整检测设置或手动设定列类型。",
        null,
        "已有查询模板能否在换表头、空列或异常值出现时继续可靠导入？",
      ),
      offer(
        "CSVbox",
        "https://csvbox.io/pricing/",
        "提供列映射、字段类型校验、上传预览和导入 API。",
        "Sandbox 免费；Startup 年付折合 16 美元/月，每月 1,000 次导入",
        "客户能否直接使用已有嵌入式导入器，还是必须离线处理文件？",
      ),
    ],
  },
  {
    terms: [
      new RegExp(
        noteLoss.source +
          String.raw`|\b(?:notion|obsidian|notes?) (?:page history|version history|backups?|recovery)\b|\b(?:backup|restore|recover) (?:my |your )?(?:notion|obsidian)\b|笔记(?:版本历史|备份|恢复)`,
        "i",
      ),
    ],
    offers: [
      offer(
        "Notion · 页面历史",
        "https://www.notion.com/pricing",
        "支持恢复到页面的历史版本；免费版保留 7 天，Plus 版 30 天。",
        "Free 为 0 美元/席/月",
        "在现有保留期内，用户能否找到缺失的页面并自行恢复？",
      ),
      offer(
        "Obsidian Sync",
        "https://obsidian.md/pricing",
        "提供跨设备同步及版本历史。",
        "本体免费；Sync 每用户月付 5 美元，年付折合 4 美元/月",
        "版本历史能否解决本次误删，还是需要不依赖同步服务的备份？",
      ),
    ],
  },
  {
    terms: [
      /\bphp\b/,
      /插件|建站|wordpress|wp[- ]?cli|\bplugins?\b/,
      /更新|升级|兼容|版本|\b(?:compatib\w*|version|updat\w*|upgrad\w*)\b/,
    ],
    offers: [
      offer(
        "WordPress · 最低 PHP 版本检查",
        "https://developer.wordpress.org/reference/functions/is_php_version_compatible/",
        "内置函数比较当前 PHP 与最低要求；要求为空时也会返回兼容。",
        null,
        "插件未声明要求或有多个托管环境时，版本比较是否足够？",
      ),
      offer(
        "WP Engine · PHP Compatibility Checker",
        "https://wordpress.org/plugins/php-compatibility-checker/",
        "可静态分析插件和主题，无法识别运行时问题。官方已声明不再维护，仅作历史对照。",
        "免费，已停止维护",
        "客户最需要的是版本提示，还是能在升级前重现实站故障的测试？",
      ),
    ],
  },
  {
    terms: [
      /导出|\bexport\w*\b/,
      /收费|价格|付费|会员|\b(?:premium|paywall|pro|pay|paid|pricing)\b/,
      /视频|剪辑|素材|音频|导出前核对收费项|\b(?:video|editing|clips?|fonts?|audio|capcut)\b/,
    ],
    offers: [
      offer(
        "Shotcut",
        "https://www.shotcut.org/",
        "提供跨平台、原生时间线编辑，支持多种音视频格式。",
        "免费开源",
        "能否迁移现有素材和剪辑工程？换编辑器的代价是否大于重做收费片段？",
      ),
      offer(
        "DaVinci Resolve",
        "https://www.blackmagicdesign.com/products/davinciresolve",
        "免费版覆盖多数 8 位视频格式，最高 UHD 3840×2160、60fps。",
        "有免费版；Studio 官网标价 $295（地区和币种以结算页为准）",
        "换用免费版能否满足交付要求，还是必须在原编辑器里定位收费项？",
      ),
    ],
  },
  {
    terms: [/字幕|\b(?:subtitles?|captions?|srt)\b/, /字形|字体|字号|渲染|\b(?:fonts?|glyphs?|render\w*)\b/],
    offers: [
      offer(
        "Aegisub · 字体收集器",
        "https://aegisub.org/docs/latest/fonts_collector/",
        "检查当前脚本所需字体及字形，并收集系统中已安装的字体。",
        null,
        "字体齐全时，不同渲染器是否仍会出现换行或字号偏差？",
      ),
      offer(
        "Kdenlive · 字幕样式",
        "https://docs.kdenlive.org/en/effects_and_filters/subtitles.html",
        "可维护字幕文件内和全局的字幕样式，导入 ASS、SRT 等格式。",
        "免费开源编辑器中的内置功能",
        "套用统一样式后，是否还有导出结果必须靠人眼逐帧比对？",
      ),
    ],
  },
  {
    terms: [
      /字幕|时码|\b(?:subtitles?|captions?|srt)\b/,
      /时码|时间轴|对时|对齐|\b(?:sync\w*|align\w*|timing|timecodes?)\b/,
    ],
    offers: [
      offer(
        "ffsubsync",
        "https://github.com/smacke/ffsubsync",
        "可自动同步字幕；批量处理时可选择低质量对齐不改原文件。",
        null,
        "是否还要重开已成功的文件，逐句核验不可靠的时间段？",
      ),
      offer(
        "Kdenlive · 字幕轨",
        "https://docs.kdenlive.org/en/effects_and_filters/subtitles.html",
        "通过时间线或字幕窗口编辑；可管理多份字幕，一次加载一份。",
        "免费开源编辑器中的内置功能",
        "现有时间线复核能否满足跨集交接，还是需要集中列出待查时段？",
      ),
    ],
  },
  {
    terms: [/术语一致|词表|术语表|\b(?:glossar\w*|terminology consistency|consistent terms)\b/],
    offers: [
      offer(
        "Weblate · 词汇表检查",
        "https://docs.weblate.org/en/latest/user/checks.html",
        "开启词汇表校验后，可提示译文与指定术语不一致的字符串。",
        null,
        "客户词表和整季字幕能否直接进入已有校验流程并按集导出问题？",
      ),
      offer(
        "DeepL Glossary",
        "https://www.deepl.com/en/features/glossary",
        "为专业术语、品牌和产品名称指定翻译规则，按语法调整词形。",
        null,
        "交付时只需统一翻译，还是要对已经翻好的多个文件做独立终检？",
      ),
    ],
  },
  {
    terms: [
      /订单|电商|店铺|\b(?:orders?|ecommerce|shopify|payouts?|etsy)\b/,
      /对账|结算|\b(?:reconcil\w*|settlements?)\b/,
    ],
    offers: [
      offer(
        "A2X",
        "https://www.a2xaccounting.com/pricing",
        "可把 Shopify 结算数据接入 QuickBooks Online、Xero 或 NetSuite。",
        "Shopify 方案 29 美元/月起，按渠道和订单量分档",
        "目标店铺的退款、平台费和多币种场景是否已能自动核平？",
      ),
      offer(
        "Bookkeep",
        "https://www.bookkeep.com/pricing",
        "提供销售和入账分录映射，按营业额和渠道数量区分方案。",
        "提供 14 天试用；月付或年付",
        "现有会计连接器还留下哪些需要逐单检查的差异？",
      ),
    ],
  },
  {
    terms: [
      /发票|银行流水|\b(?:invoices?|bank transactions?|bank statements?)\b/,
      /核对|对账|匹配|\b(?:reconcil\w*|match\w*)\b/,
    ],
    offers: [
      offer(
        "Calc · COUNTIFS",
        "https://help.libreoffice.org/latest/en-US/text/scalc/01/func_countifs.html",
        "按多个条件同时统计行数，可用于筛选无匹配或重复候选。不能单凭金额相同确定归属。",
        "免费开源办公套件中的内置函数",
        "用同一份表格模板比一次，是否还需要重复逐行检查？",
      ),
      offer(
        "Dext · 英国企业版",
        "https://dext.com/uk/business/pricing",
        "提供收据、发票录入及银行对账单提取额度。英国页面不能证明其他地区或每种手机号都能注册。",
        "英国官网年付 £290，折合 £24.17/月，未含增值税；每月 250 份文档、5 位用户",
        "目标地区能否正常使用？现有软件能否完成交接？",
      ),
      offer(
        "BILL · 应付账款",
        "https://www.bill.com/product/accounts-payable",
        "可对照采购订单、发票和收货记录，不等同于从个人邮箱找齐凭证。",
        null,
        "用户需要的是公司审批系统，还是只核对自己的两份导出表？",
      ),
      offer(
        "Odoo Accounting",
        "https://www.odoo.com/documentation/19.0/applications/finance/accounting/bank/reconciliation.html",
        "可将银行交易与发票、供应商账单和付款匹配，并自定义对账规则。",
        null,
        "现有匹配规则覆盖了多少？剩下的问题是否只需配置一次？",
      ),
      offer(
        "Zoho Books",
        "https://www.zoho.com/us/books/help/banking/matching-transactions.html",
        "可通过参考号等条件寻找与银行流水对应的已有交易。",
        null,
        "部分付款、合并收款与异常差额能否用现有操作直接核对？",
      ),
    ],
  },
  {
    terms: [/商品图|产品图|\bproduct (?:image|photo)s?\b/, /尺寸|裁剪|裁切|\b(?:resiz\w*|crop\w*)\b/],
    offers: [
      offer(
        "Photoroom · 图片尺寸调整",
        "https://www.photoroom.com/tools/image-resizer",
        "可将一张商品图调整成多种尺寸，并扩展背景以保留主体。",
        null,
        "多平台尺寸模板能否满足实际渠道要求，是否还需手工复查？",
      ),
      offer(
        "sharp · resize",
        "https://sharp.pixelplumbing.com/api-resize/",
        "可通过编程选择裁切填满或等比缩放加边，指定宽度和高度。",
        null,
        "已有批处理脚本是否足够，客户缺的是裁剪还是渠道验收？",
      ),
    ],
  },
  {
    terms: [/令牌|\b(?:tokens?|llm)\b/, /费用|成本|计费|\b(?:costs?|billing|spend)\b/],
    offers: [
      offer(
        "Langfuse",
        "https://langfuse.com/docs/observability/features/token-and-cost-tracking",
        "可跟踪模型调用用量和成本，按用例和模型比较支出。",
        null,
        "已有报表能否直接把支出分摊到客户和交付项目？",
      ),
      offer(
        "LiteLLM",
        "https://docs.litellm.ai/docs/proxy/cost_tracking",
        "可按密钥、用户或团队跟踪大模型费用。",
        null,
        "多家模型账单及异常重试是否仍需人工对账？",
      ),
    ],
  },
];

const normalize = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const excerpt = (s: string) =>
  stripTags(s)
    .replace(/https?:\/\/\S+|\S*@\S+/gi, "…")
    .replace(/[\p{Cc}\p{Cf}<>]/gu, "")
    .trim();
const body = (e: Evidence) => excerpt((e.type === "post" ? e.title + " " : "") + e.text);

function category(text: string) {
  return catalog.find((group) => group.terms.every((re) => re.test(text)));
}

export function alternativesFor(
  task: string,
  examples: Evidence[],
  library: Evidence[],
  now = new Date(),
  subject = "",
): Alternative[] {
  const key = normalize(task);
  if (
    !key ||
    /^(?:其他|未分类|未知|通用|unknown|other|feature request|help|software|free tool|new product)$/.test(key) ||
    !Number.isFinite(now.getTime())
  )
    return [];
  let group = category(key);
  // 任务名可能是中文，原帖是英文。没有明确命中时至少两处不同讨论支持同一个场景才引用内置对照。
  if (!group) {
    const votes = new Map<(typeof catalog)[number], Set<string>>();
    for (const e of examples) {
      if (e.withdrawn || e.resolved || e.supplyLocked || !["pain", "related"].includes(e.kind) || !e.threadId) continue;
      if ((e.group && normalize(e.group) !== key) || !validLink(e.url) || !(Date.parse(e.seenAt) <= now.getTime()))
        continue;
      const hit = category(normalize(body(e)));
      if (!hit) continue;
      const threads = votes.get(hit) ?? new Set();
      threads.add(e.platform + ":" + e.threadId);
      votes.set(hit, threads);
    }
    const candidates = [...votes].filter(([, threads]) => threads.size > 1);
    if (candidates.length === 1) group = candidates[0][0];
  }

  const official = group && checkedAt <= beijingDate(now) ? group.offers.map((a) => ({ ...a })) : [];
  if (checkedAt <= beijingDate(now) && /\balbum tracking spreadsheet\b/.test(key))
    official.push(
      offer(
        "Libib · 馆藏管理",
        "https://www.libib.com/",
        "支持音乐等多种藏品的编目、导入导出和多设备同步。",
        null,
        "先确认 album 是否指音乐专辑。如果是，现成的编目与同步是否够用？仍需离线吗？",
      ),
    );
  // 无预设行业也能检索；只匹配明确分组、同一具体场景，或完整任务短语，单个泛词不算。
  const phrase = /[\p{Script=Han}]{4}/u.test(key) || new Set(key.match(/[a-z0-9]{3,}/g)).size >= 2;
  // 英文任务名可能带中文动词；保留完整对象，不退化成单词匹配。
  const noun = normalize(subject);
  const objectPhrase = new Set(noun.match(/[a-z0-9]{3,}/g)).size >= 2 && key.endsWith(" " + noun);
  const matches: Evidence[] = [];
  for (const e of library) {
    if (e.withdrawn || e.kind === "noise" || !(e.resolved || e.kind === "counter" || e.kind === "supply")) continue;
    if (!(Date.parse(e.seenAt) <= now.getTime()) || (e.publishedAt && Date.parse(e.publishedAt) > now.getTime()))
      continue;
    const text = normalize(body(e));
    if (!text) continue;
    const samePhrase =
      phrase && (key.includes(" ") ? (" " + text + " ").includes(" " + key + " ") : text.includes(key));
    const padded = " " + text + " ";
    const sameObject = objectPhrase && (padded.includes(" " + noun + " ") || padded.includes(" " + noun + "s "));
    const relevant = e.group
      ? normalize(e.group) === key
      : samePhrase || sameObject || (group && category(text) === group);
    if (relevant && validLink(e.url) && publicHost(new URL(e.url).hostname)) matches.push(e);
  }
  matches.sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || Date.parse(b.seenAt) - Date.parse(a.seenAt));
  const rows = new Map(official.map((a) => [identityKeyForUrl(a.url), a]));
  for (const e of matches) {
    const id = identityKeyForUrl(e.url, { keepFragment: true });
    if (!id || rows.has(id)) continue;
    const supply = e.kind === "supply" && !e.resolved;
    rows.set(id, {
      name:
        (supply ? "供给线索 · " : "反例线索 · ") +
        truncate((e.type === "post" && excerpt(e.title)) || new URL(e.url).hostname, 60),
      url: e.url,
      checkedAt: beijingDate(e.seenAt),
      evidenceId: e.id,
      capability: "来源短摘：" + truncate(excerpt(e.text) || excerpt(e.title), 110),
      price: null,
      question: supply
        ? "发布方的描述能否复现？请到官网核对实际功能、价格和限制。"
        : "这个办法或修复在目标客户的当前版本、规模和流程下是否仍有效？",
    });
    if (rows.size >= 5) break;
  }
  return [...rows.values()];
}
