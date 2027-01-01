# 平台信源清单与首批取样方法

[项目首页](../README.md) · [判断规则](design.md) · [验证计划](plan.md)

**2026-12-28 更新**：20 种可配置的来源类型，试跑 34 条订阅，覆盖其中 15 种。来源类型、网站数量和实际订阅数都不同。下方 15 个候选平台是最初的研究目录，不是连通清单。[本机配置](local.md) · [实际覆盖](acceptance.md)

## 2026-12-30 · 常规调度

已开启 GitHub、Hacker News、跨社区实务问答 3 条广域订阅，每 6 小时轮询。另 26 条精准追踪、5 条竞品监控保留为手动；组级预设分别是每天、每周。只操作确认页列出的来源，不因新增来源而扩大授权。按来源类型和仅供给标记分组；去重收录是当前可见的原文数量，并非可付费客户数。

## 自主调查不是新增订阅

2026-12-30 起，广域发现之后可以用任务词补查。只访问 [HN 公开评论](https://hn.algolia.com/api)、[GitHub 公开工单及仓库搜索](https://docs.github.com/en/rest/search/search)。每次只取一页，最多 20 条；评论、工单看近 365 天发布，仓库看近 365 天推送。每个方向最多四次搜索，可能提前结束。未命中不能推断市场不存在。

检索材料只来自适合公开处理的 HN、GitHub、跨社区问答、RSS、WordPress、App Store 与 Firefox 反馈；排除手工、撤回、已解决、供给锁定和敏感内容。陌生对象可本地成组，自动外查仅用通用词。Reddit、YouTube、X 等的授权边界不变。调查结果不会记成新的采集订阅、试跑净新或已核付款。

## 到底搜了什么

| 入口 | 范围与抽样方式 | 首批 |
| --- | --- | ---: |
| 广域探索 → [Hacker News](https://hn.algolia.com/api) | 近 7 天公开评论，以行为表达搜索，不限定事先选好的产品或行业 | 25 条 |
| 广域探索 → [GitHub](https://docs.github.com/en/rest/search/search#search-issues-and-pull-requests) | 近 7 天有更新的跨仓库公开工单；核对正文、搜索范围和原生编号。排除 PR，增加机器面板过滤 | 21 条 |
| [Stack Exchange 实务问答](https://api.stackexchange.com/docs) | 每轮取目录一页（100 个站点以内），在已审核的 29 个社区中轮选至多 2 个有资格的站，每站最多看 30 个最新问题。首批为 graphicdesign、webapps | 14 条 |
| 按行业扫描 | 添加页展开「按行业扫描」，自选财务、电商、内容、客服、专业服务或自定义词，预填 HN 关键词 | 可选，不自动增加订阅 |
| 精准追踪 | 产品 → 证据 → 设置精准追踪，可编辑 HN 关键词。应用、频道、仓库、工单、特定社区也能独立订阅 | 预览不入库 |

两条行为搜索每轮各查三种表达，每种最多取一页 25 条。轮换顺序：① 手工重复、表格绕行、愿意付费；② 寻找替代、耗时、雇人；③ 价格压力、工具迁移、寻找工具。以短摘复核表达，跨入口按平台原生 ID 去重。每轮额外轮查一条本轮没见到的已知记录，不保证能立即发现所有修订。Stack Exchange 是近期问答窗口，不是全历史或全部答案。

实务社区范围见 [network-explore.ts](../../modules/opportunity-radar/backend/network-explore.ts)。不会追着帖子里的外链任意扩展到新网站。被拒绝就停；限流服从更晚的冷却时间。GitHub 仓库暂不可见时保护对应资料，HN 连续空响应不等于已确认删除。单个订阅故障不能解释为市场没有需求。

**未授权平台不冒充原生采集**：YouTube 频道发布不等于视频评论；HN 引用 X、Reddit 或 YouTube 只算 HN 讨论。直接评论和评价使用允许的独立免费权限、订阅或授权导入。未登录个人账号，未买配额，未绕过授权。

## 追加的免费社区订阅

2026-12-28 13:13（北京时间）将以下公开 RSS 接入正在运行的试跑。9 个社区，n8n 分两个栏目。与原有订阅同一截止时间，每 6 小时左右更新一次，未开通付费或登录抓取。

| 来源（点击看原订阅） | 首批去重入库 |
| --- | ---: |
| [n8n · 工作流求助](https://community.n8n.io/c/help-me-build-my-workflow/36.rss) | 25 |
| [Shopify · 店铺经营](https://community.shopify.com/latest.rss) | 30 |
| [Audacity · 音频编辑](https://forum.audacityteam.org/latest.rss) | 30 |
| [LibreOffice · 文档与表格](https://ask.libreoffice.org/latest.rss) | 30 |
| [Make · 自动化疑难](https://community.make.com/c/questions/66.rss) | 25 |
| [Obsidian · 笔记工作流](https://forum.obsidian.md/latest.rss) | 30 |
| [Frappe · 中小企业管理](https://discuss.frappe.io/latest.rss) | 30 |
| [Ardour · 录音与混音](https://discourse.ardour.org/latest.rss) | 30 |
| [Bubble · 无代码应用](https://forum.bubble.io/latest.rss) | 30 |
| [n8n · 功能建议](https://community.n8n.io/c/feature-requests/5.rss) | 25 |

共 285 条，包括求助、功能请求、讨论和少量介绍。条目数不等于买家数；不同帖子也可能在描述同一次平台故障。RSS 只覆盖近期窗口，不能据此估计全市场规模。

## 1. 从一条工作流开始

第一轮推荐调查：**批量交付字幕时，谁在反复检查术语和时间轴？现有软件为什么不够用？** 选择它是因为能找到明确的原始请求和免费反例，适合测试判断能力，不是已经选定要做字幕产品。

| 顺序 | 具体入口与动作 | 要留下的证据 |
| --- | --- | --- |
| 1 · 已知样例 | [Subtitle Edit #9813](https://github.com/SubtitleEdit/subtitleedit/issues/9813) 与 [#15290](https://github.com/SubtitleEdit/subtitleedit/issues/15290)。回到最新回复、版本记录和关闭原因。 | 区别“用户提出过”“已经有解决方案”“当前版本仍缺什么”。旧工单仅作练习，不能算本周新增。 |
| 2 · 主样本 | [Subtitle Edit Issues](https://github.com/SubtitleEdit/subtitleedit/issues) 和 [Whisper Discussions](https://github.com/openai/whisper/discussions)。先搜下方词组，沿着工单找到真实使用者回复。 | 记录客户类型、一次处理多少文件、错在哪里、当前如何修正；不要把维护者回复计作第二个买家。 |
| 3 · 跨平台核对 | [YouTube 搜索：批量字幕校对](https://www.youtube.com/results?search_query=batch+subtitle+correction+premiere+pro)；对照 [Ask HN](https://news.ycombinator.com/ask) 中转录、字幕或本地工具的具体工作流。 | 逐条看教程评论和回复。优先记录“照做后还剩什么问题”。搜不到就记空，不拿视频标题当需求。 |
| 4 · 找反例 | 对照 [Weydub](https://weydub.com/tools/batch-subtitle-quality-checker/)、[Subtitle Edit](https://github.com/SubtitleEdit/subtitleedit)、[同类买断工具](https://payhip.com/b/yjVxH)。 | 哪些错误已能免费检查？什么需要人逐条核实？记录套餐、币种、核对日期。挂牌价不能证明销量。 |

若 YouTube 访问或授权受限，用 Hacker News 作为第二渠道；若没有相关样本就报告不足，不把无关内容补进来。**首批工程顺序建议 GitHub → Hacker News → YouTube；Reddit 和 X 的研究价值高，但自动化需另过许可与费用检查。**

## 2. 15 个候选平台

P0 为核心需求来源，P1 在首轮信号明确后按缺口增加。优先级不代表自动化权限。按“谁遇到麻烦”和“市场已经提供什么”分开记账。

| 编号 | 平台 / 文档入口 | 优先级 | 采什么、从哪里开始 | 建议接法与边界 |
| --- | --- | --- | --- | --- |
| S01 | [GitHub](https://docs.github.com/en/rest/issues/comments) | P0 | Issues、评论、已关闭但仍有人追问的请求；Discussions 单列 | REST 增量拉取 Issue 与评论，排除混入的 PR；[Discussions](https://docs.github.com/en/graphql/guides/using-the-graphql-api-for-discussions) 另核 GraphQL 权限。看解决版本和关闭原因。 |
| S02 | [Hacker News](https://github.com/HackerNews/API) | P0 | Ask HN、工具对比、迁移经历、评论树 | 官方 API 从 askstories 等列表取条目，再取子评论；处理删除、失效和限量翻页。Show HN 作者自荐另标。 |
| S03 | [YouTube](https://developers.google.com/youtube/v3/docs/commentThreads/list) | P0 | 批量剪辑、财务对账、店铺运营教程下的失败反馈 | 频道 Atom 可跟踪发布；获准后按视频或频道 ID 取评论线程；需要补全回复用 [comments.list](https://developers.google.com/youtube/v3/docs/comments/list)。禁评、配额不足、分页未完单列；遵守刷新与删除要求。 |
| S04 | [Reddit](https://redditinc.com/policies/user-agreement) | P0 | 下节的社区帖子、回复、真实支出与反驳 | 自动化须获准且用途相符，商用另核[数据 API 条款](https://redditinc.com/policies/data-api-terms)。未获准仅在允许范围人工核对，不用网页抓取替代。 |
| S05 | [X](https://docs.x.com/x-api/posts/search/introduction) | P0 | 竞品涨价后的迁移、使用故障、付费意愿和回复 | 官方或获许可的服务；先确认查询窗口、回复可见性、成本和数据用途。AIHOT 的 SocialData 配置示例排除了回复，不能原样用。 |
| S06 | [Indie Hackers](https://www.indiehackers.com/) | P1 | 创业者实际使用的工具、放弃原因、渠道成本 | 先人工看复盘，允许时订阅；卖家自报收入与买家支付分开。 |
| S07 | [Product Hunt](https://api.producthunt.com/v2/docs) | P1 | 新品、替代方案、用户提问、团队回应 | 已接入官方 Atom，只作供给；不把发布者标作买家，商用另核。 |
| S08 | [Chrome Web Store](https://chromewebstore.google.com/) | P1 | 同类扩展的低星评价、版本回退、付费墙 | [开发者评论接口](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/fetchReviews) 需要 OAuth 权限；仅导入已获准资料。 |
| S09 | [G2](https://www.g2.com/) | P1 | 小团队抱怨的套餐门槛、导出限制、实施费用 | [G2 条款](https://legal.g2.com/terms-of-use)对自动读取和存储有许可要求；无授权不采集。 |
| S10 | [Capterra](https://www.capterra.com/) | P1 | 传统行业软件的差评与迁移阻力 | 同 S09；核对跨站分发的相同评论，避免重复计数。 |
| S11 | [App Store](https://developer.apple.com/documentation/appstoreconnectapi/customer-reviews) | P1 | 买断改订阅、跨端缺失、升级后的高频故障 | 已适配允许读取的区域公开评价订阅，非 App Store Connect 私有 API。按地区和应用筛选，不承诺全量。 |
| S12 | [Google Play](https://developers.google.com/android-publisher/reply-to-reviews) | P1 | 同类应用的退款原因、免费替代、导出需求 | 开发者评论接口有应用授权边界，不假定可拉第三方全部评价。 |
| S13 | [AlternativeTo](https://alternativeto.net/) | P1 | 平替、停更替代、离线工具、定价差异 | 作为竞品候选索引，回官网核实能力与价格；推荐票不算订单。 |
| S14 | [V2EX](https://www.v2ex.com/help/api) | P1 | 问与答、程序员、分享创造中的中文对照需求 | 核实 API 或 RSS 范围；中文市场独立统计，不外推为海外购买意愿。 |
| S15 | [LINUX DO](https://linux.do/) | P1 | AI 工具链的实际成本、替换和故障案例 | 仅看获准内容、订阅或接口。登录限制、封禁和人机验证处停止。 |

**新增评价入口**：[Firefox 评价](https://addons-server.readthedocs.io/en/latest/topics/api/ratings.html)读取有正文的公开扩展评价，排除开发者回复；[WordPress 插件评价](https://wordpress.org/support/plugin/woocommerce/reviews/feed/)按支持论坛主题链接去重。

**辅助来源**：各产品的官方定价页、更新日志、支持论坛和帮助中心，用于核实“涨价、停服、已有修复”。搜索引擎只定位原文。Bluesky 公开作者流已提供。Telegram 即使公开可见也不等于能批量索引，遵守[内容许可](https://telegram.org/tos/content-licensing)，仅导入有权处理的资料。不得采集私聊或受限社群。

## 3. Reddit 候选社区目录（37 个）

按行业选择，不做全站扫描。每轮只启用与当前研究问题有关的少数社区；先确认社区可达、规则、讨论质量和用户身份。社区名称不保证当前存在或适合自动化。

| 组别 | 候选社区 | 优先识别的问题 |
| --- | --- | --- |
| 创业与软件经营 · 4 | r/SaaS、r/microsaas、r/SideProject、r/indiehackers | 获客、续费、退款、售后；谨防互推 |
| AI 与自动化 · 6 | r/ClaudeCode、r/LocalLLaMA、r/ChatGPT、r/automation、r/n8n、r/selfhosted | 失败重试、成本失控、迁移、离线运行 |
| 找软件与替代品 · 7 | r/SomebodyMakeThis、r/AppIdeas、r/software、r/opensource、r/productivity、r/webapps、r/InternetIsBeautiful | 正在找替代品的人与纯创意分开 |
| 视频与创作 · 8 | r/editors、r/VideoEditing、r/premiere、r/davinciresolve、r/NewTubers、r/PartneredYoutube、r/podcasting、r/photography | 交付返工、字幕、素材、格式、音轨 |
| 电商与小生意 · 7 | r/EtsySellers、r/shopify、r/ecommerce、r/FulfillmentByAmazon、r/smallbusiness、r/Entrepreneur、r/Freelance | 多平台同步、订单、对账、定制报价 |
| 传统行业 · 5 | r/Accounting、r/realtors、r/propertymanagement、r/Teachers、r/Construction | 表格重复录入、批量文档、核验和交接 |

## 4. 可复用的查询词

以下是检索词组，不是各平台通用的查询语法。每次用一个工作对象配一条痛点词，再配一次反向搜索；保留原语言，不把单个关键词当结论。

| 目标 | 英文词组或例子 |
| --- | --- |
| 找工具 | `I wish there was a tool`、`Is there an app that`、`Why is there no way to` |
| 找重复劳动 | `I'm tired of manually`、`I spend hours every week`、`How do you automate`、`I built a spreadsheet to` |
| 找付费与迁移 | `I'd happily pay for`、`we currently pay`、`hired an assistant`、`cancelled my subscription` |
| 找替代 | `Is there a cheaper alternative`、`Looking for an alternative to`、`one time purchase instead of subscription`、`I hate using` |
| 找反证 | `built in`、`fixed in`、`free workaround`、`not worth automating`、`only twice a year` |
| 识别推广 | `I built`、`launching`、`affiliate link`、`lifetime deal`：先降权，单独看真实用户回复，勿误杀自制表格解决问题的用户。 |

下一轮可分别换成 `subtitle glossary`、`delivery specs`、`agent retry loop`、`client cost allocation`、`Etsy order reconciliation`。每次只换一个研究问题，便于比较结果。

## 5. 信源启用单

每个具体仓库、频道、社区、订阅或查询各一条记录。**平台不是信源，列入目录也不等于创建采集任务。**

| 必填项 | 示例（未启用） |
| --- | --- |
| 编号 / 平台 / 范围 | GH-SUB-01 / GitHub / SubtitleEdit/subtitleedit 的 Issue 和评论，不含 PR |
| 研究问题 / 目标买家 | 批量交片前术语核查 / 多集字幕交付团队 |
| 入口 / 近况 | [Issues](https://github.com/SubtitleEdit/subtitleedit/issues)；初始人工取样，覆盖时间和条数如实记录 |
| 许可 / 数据保留 | 核对用途、可存字段、保留期限、删除机制和能否交给第三方模型；未核对前只留允许的链接与手工观察 |
| 增量 / 去重 | 更新时间、分页位置；平台＋仓库＋对象类型＋原生 ID；保留回复父项 |
| 请求 / 费用 | 运行频率、请求与费用上限、授权人、停用条件；默认关闭，未批准不调用 |
| 运行状态 | 未启用 / 正常 / 部分失败 / 额度暂停 / 权限暂停；记录最后成功时间、缺口和复查人 |

**扩源条件**：新源必须带来新的买家、独立反证或新的支付线索。连续两轮主要是转载、广告或已有内容，就降频或暂停；如果是权限或网络失败，明确标为覆盖不足，不以“没有需求”结案。

## 广域整流与精准验证（第四阶段）

原有三条广域机制仍照原配置运行：HN 和 GitHub 的英文行为词轮换、已审核实务社区的有限轮转。**它们不是全网，也不是没有筛词的抽样。** 英文/技术社区偏重、单轮页数有限，足以解释一部分分布偏差，尚不能证明市场分布。

信源管理的「先发现，再验证」把**广域原始线索、指定方向的精准追踪、竞品/资讯背景**分开。添加页提供三种既有广域预设及无需行业或关键词的整流 RSS 候选（店铺经营、普通办公、中小企业、园艺、木工、旅行、烹饪等）。候选目录不是可达或许可清单，本次没有访问这些候选。填入目标后仍须核实免费读取、本机研究及保留许可，走原预览与添加流程；默认仅手动。重复订阅仍按原 kind/target/query 判定，显示已有用途而非重新归类。已有获准、有效、无关键词、非供给 RSS 可在该信源点「设为整流发现」再明确确认；原编号、权限、频率、状态、历史不变，不触发采集（进行中先等批次完成）。用户明确选择「整流发现」仅作为无关键词、非供给 RSS 的用途元数据；旧数据库全部默认 false，不迁移旧订阅的归类、权限、采集周期或证据。现有广域定时组仅对本次确认的具体 IDs 生效。

原文入口「整流发现」看当前获准整流订阅关联的**全部已收录原始条目**，不要求预先选行业、产品或行为词。它不等于网站全量历史：沿用公开 RSS/Atom 单窗口、最多 250 列表元素、原许可/请求限制和同站原生身份去重，对不可读、局部覆盖、封禁、已撤回、未知日期分别处理。实际覆盖只按已配置、定时、当前可用完整记录计数，结合原 7/30 天信源质量复盘；没有许可或观察记录不能解释为零需求。原分类规则、未核标签与人工复核保持不变。一般新闻、发布、榜单、政策资讯等热度背景用「仅跟踪供给」源，不允许伪装整流买家信号。此阶段未接第三方热榜聚合/API/付费搜索，不复制其他项目代码。

## 发现中心的市场背景（第五阶段）

导航进入「发现中心」：广域原文仍直接读取当前允许的广域关联（含单例、未知分组、噪声）；市场背景与买家证据是两条不同的数据路径。用户另选「市场背景（供给锁定）」时仅接受明确获准的 RSS/JSON，默认手动。新增背景条目保存在独立表，按 source/native ID 保留来源观察，原需求的同 native ID/URL、历史、核实、关联和等级不受影响。背景同步保留现有请求预留、源批次、冷却/许可检查，但不会因此提交 AI 初筛、自动研究、自动调查或机会提醒；已获准的独立旧队列不变。背景不进入需求净新、质量分母、付款或机会评分。原已配置来源用途不自动修改。

官方候选目录覆盖不同语言/地域及领域（均未在本次实际访问订阅，不宣称可达、自动读用许可或地区覆盖）：

| 背景入口 | 官方说明／订阅选项 | 口径 |
| --- | --- | --- |
| 中国国家统计局 | [说明](https://www.stats.gov.cn/wzgl/rss/) · [最新发布](https://www.stats.gov.cn/sj/zxfb/rss.xml) | 中文，宏观/产业/消费 |
| 美国 BLS | [官方 RSS 目录](https://www.bls.gov/help/hlp_rss.htm) · [最新发布](https://www.bls.gov/feed/bls_latest.rss) | 劳工、价格 |
| 欧盟 Eurostat | [接口说明](https://ec.europa.eu/eurostat/web/user-guides/data-browser/api-data-access/api-detailed-guidelines/catalogue-api/rss) · [英文更新](https://ec.europa.eu/eurostat/api/dissemination/catalogue/rss/en/statistics-update.rss) | 企业与经济数据 |
| 台湾 NDC、日本 METI | [NDC 目录](https://www.ndc.gov.tw/rss.aspx) · [METI 目录](https://www.meti.go.jp/rss/) | 自行从官方目录复制实际订阅地址 |
| GOV.UK、EU TED | [英国资讯](https://www.gov.uk/search/news-and-communications?order=updated-newest) · [欧盟采购公告 RSS](https://ted.europa.eu/en/simap/rss-feed) | 政策、招标背景；招标不是付款 |
| Google Trends | [官方 RSS 导出说明](https://support.google.com/trends/answer/3076011) | 用户自选地区并复制地址，注意力不是需求 |

可自行填写获准的公开 RSS 或有使用许可的 JSON 热榜（如自有公开 HTTPS 列表），使用既有适配器、映射、同源验证和条目/大小上限；不预填不明聚合服务、密钥或付费接口。目录仅候选，需用户核实许可、填写、明确预览及确认后才能采集。目录链接不代表直接 RSS 地址。背景按当前可见窗口先规范 URL，再较具体的同规范化标题合并显示，保留最多八个原链接与来源/观察数；合并候选并非已证实同一事件。未知日期、首轮回灌与当前完整批次单列，不把转载/排名/报道当独立买家或支付记录。
