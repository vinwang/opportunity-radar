-- 仅供独立本地库使用，不放进原站的迁移扫描目录。
create schema radar;
comment on schema radar is 'Opportunity Radar 个人研究，独立于新闻数据';

create table radar.sources (
  quarantined boolean not null default false,
  id integer generated always as identity primary key,
  name text not null,
  kind text not null check (kind in ('manual','github','hn','youtube')),
  target text not null,
  query text not null default '',
  enabled boolean not null default false,
  interval_hours integer not null default 0 check(interval_hours in (0,6,12,24,48,168)),
  cursor jsonb not null default '{}',
  checkpoint boolean not null default false,
  state text not null default 'idle' check(state in ('idle','queued','running','ok','partial','limited','blocked','error')),
  last_attempt timestamptz,
  last_success timestamptz,
  next_at timestamptz,
  blocked_until timestamptz,
  message text not null default '',
  last_new integer not null default 0,
  last_changed integer not null default 0,
  unique(kind,target,query)
);
comment on table radar.sources is '信源目标、增量断点和后台任务状态；手工源永不联网';
comment on column radar.sources.quarantined is '访问权限异常时隔离资料，完整复核后解除';
comment on column radar.sources.id is '信源编号';
comment on column radar.sources.name is '显示名称';
comment on column radar.sources.kind is '采集器；manual 为非联网的手工记录';
comment on column radar.sources.target is '仓库、视频编号或检索主题，不保存密钥';
comment on column radar.sources.query is '普通查询词，不记录认证信息';
comment on column radar.sources.enabled is '允许联网采集，手动停用后不能派发';
comment on column radar.sources.interval_hours is '轮询间隔小时；0 仅按需采集';
comment on column radar.sources.cursor is '最后已入库页面的采集游标';
comment on column radar.sources.checkpoint is '为真表示本轮还有页面未完成，不能视作完整覆盖';
comment on column radar.sources.state is '待命、等待、执行、成功、部分完成、限流、拒绝或失败';
comment on column radar.sources.last_attempt is '上次开始采集的时间（UTC）';
comment on column radar.sources.last_success is '上次完整批次的结束时间（UTC）';
comment on column radar.sources.next_at is '最早计划再采集时间（UTC），空表示不自动执行';
comment on column radar.sources.blocked_until is '限流到期时间（UTC）';
comment on column radar.sources.message is '最近状态的中文说明，不含原始异常或密钥';
comment on column radar.sources.last_new is '上次任务新证据数，含回灌';
comment on column radar.sources.last_changed is '上次任务更新或撤回数';

create table radar.cards (
  id integer generated always as identity primary key,
  title text not null,
  buyer text not null,
  problem text not null,
  alternative text not null,
  gap text not null,
  channel text not null,
  next_step text not null,
  stop_rule text not null,
  decision text not null check(decision in ('watch','ready','testing','paused','dropped')),
  rationale text not null,
  review_on date,
  ratings jsonb not null,
  updated_at timestamptz(3) not null default now()
);
comment on table radar.cards is '可编辑的商业假设及验证决策，不对外发布';
comment on column radar.cards.id is '机会卡编号';
comment on column radar.cards.title is '一句话描述验证对象';
comment on column radar.cards.buyer is '可能的预算决定人或目标客户';
comment on column radar.cards.problem is '具体工作任务与障碍';
comment on column radar.cards.alternative is '当前做法及竞争产品';
comment on column radar.cards.gap is '现有方案的已知局限';
comment on column radar.cards.channel is '可合法触达买家的渠道';
comment on column radar.cards.next_step is '下一项最小验证动作';
comment on column radar.cards.stop_rule is '停止投入的判据';
comment on column radar.cards.decision is '观察、准备验证、验证中、暂停或放弃';
comment on column radar.cards.rationale is '决策原因；个人记录，禁止公开';
comment on column radar.cards.review_on is '下次复查日期，按北京时间';
comment on column radar.cards.ratings is '八个维度的证据支持度：0、0.5、1，缺失表示未知';
comment on column radar.cards.updated_at is '最近一次决策或关联变化（UTC），用作版本检查';

create table radar.evidence (
  prior_note text not null default '',
  upstream_author text,
  source_resolved boolean not null default false,
  manual_block boolean not null default false,
  id integer generated always as identity primary key,
  platform text not null,
  external_id text not null,
  thread_id text not null,
  type text not null check (type in ('post','comment')),
  url text not null,
  title text not null,
  body text not null,
  author_key text,
  published_at timestamptz,
  discovered_at timestamptz not null default now(),
  updated_at timestamptz,
  seen_at timestamptz not null default now(),
  historical boolean not null,
  withdrawn boolean not null default false,
  resolved boolean not null default false,
  revision integer not null default 1,
  kind text not null check(kind in ('pain','supply','counter','related','noise')),
  level integer not null check(level between 0 and 4),
  cost boolean not null default false,
  reason text not null,
  confirmed boolean not null default false,
  proof_for integer references radar.cards(id),
  group_label text,
  manual boolean not null default false,
  unique(platform,external_id),check (not confirmed or level < 2 or proof_for is not null)
);
comment on table radar.evidence is '原始需求和反证，按平台原生对象去重；时间以 UTC 存储';
comment on column radar.evidence.prior_note is '先前的人工笔记与判断，材料修订时仅供复查，撤回即清除';
comment on column radar.evidence.upstream_author is '最近一次公开来源的去重伪名，与人工修订身份分开';
comment on column radar.evidence.source_resolved is '来源的原始修复状态，与人工判断分开';
comment on column radar.evidence.manual_block is '用户主动撤回时禁止通过同步悄悄恢复';
comment on column radar.evidence.id is '内部证据编号';
comment on column radar.evidence.platform is '平台代码，区分不同网站的相同数字编号';
comment on column radar.evidence.external_id is '平台内原生对象唯一标识，评论单独标识';
comment on column radar.evidence.thread_id is '原始讨论串编号，评论与主帖共享';
comment on column radar.evidence.type is '原帖 post 或评论 comment';
comment on column radar.evidence.url is '核查原文的公开链接，保留评论锚点';
comment on column radar.evidence.title is '标题或任务线索';
comment on column radar.evidence.body is '最小必要短摘或人工笔记，撤回时清空';
comment on column radar.evidence.author_key is '同平台去重伪名，未知者不计独立人数';
comment on column radar.evidence.published_at is '原文发布时间（UTC），未知留空';
comment on column radar.evidence.discovered_at is '首次录入时间（UTC）';
comment on column radar.evidence.updated_at is '来源修订时间（UTC）';
comment on column radar.evidence.seen_at is '最近一次抓取或入库时间（UTC）';
comment on column radar.evidence.historical is '回灌标记，排除于今日新增';
comment on column radar.evidence.withdrawn is '撤回后不展示或计入推荐';
comment on column radar.evidence.resolved is '有明确修复或已解决标志，非未满足需求';
comment on column radar.evidence.revision is '乐观锁，内容或人工判断变化时递增';
comment on column radar.evidence.kind is '亲历需求、市场供给、反证、相邻线索或噪声';
comment on column radar.evidence.level is 'E0 关注至 E4 本方案实际成交，未经确认仅为线索';
comment on column radar.evidence.cost is '是否有明确人力或金钱损失';
comment on column radar.evidence.reason is '规则或人工分类原因';
comment on column radar.evidence.confirmed is '当前修订是否经过使用者确认';
comment on column radar.evidence.proof_for is 'E2 及以上支付证据只归属于指定机会';
comment on column radar.evidence.group_label is '相似任务分组，允许人工修正，空表示尚未归类';
comment on column radar.evidence.manual is '是否手工导入，外部分类不作真实成交';

create table radar.links (
  card_id integer references radar.cards(id),
  evidence_id integer references radar.evidence(id),
  primary key (card_id,evidence_id)
);
comment on table radar.links is '机会与证据的多对多关系，关联不等于确认';
comment on column radar.links.card_id is '机会编号';
comment on column radar.links.evidence_id is '关联证据编号';

create table radar.origins (
  source_id integer references radar.sources(id),
  evidence_id integer references radar.evidence(id),
  primary key (source_id,evidence_id)
);
comment on table radar.origins is '信源与证据的多对多关系，允许同一反馈被多个订阅发现';
comment on column radar.origins.source_id is '信源编号';
comment on column radar.origins.evidence_id is '去重后的证据编号';

create table radar.decisions (
  id integer generated always as identity primary key,
  card_id integer not null references radar.cards(id),
  decision text not null,
  note text not null,
  score numeric not null,
  unknown integer not null,
  level integer not null,
  snapshot jsonb not null,
  created_at timestamptz not null default now()
);
comment on table radar.decisions is '人工研究日志，保存决策时的评分口径，不保存来源正文';
comment on column radar.decisions.id is '记录编号';
comment on column radar.decisions.card_id is '关联机会卡';
comment on column radar.decisions.decision is '本次决定的状态，与机会卡取值一致';
comment on column radar.decisions.note is '人工理由或访谈结论，不含个人隐私';
comment on column radar.decisions.score is '已证实分数，满分 100';
comment on column radar.decisions.unknown is '缺少依据的权重之和，满分 100';
comment on column radar.decisions.level is '当时最高的已确认等级 E0 到 E4';
comment on column radar.decisions.snapshot is '规则版本、各项支持度、依据编号及其修订号';
comment on column radar.decisions.created_at is '记录时间（UTC）';

create table radar.requests (
  id integer generated always as identity primary key,
  source_id integer not null references radar.sources(id),
  created_at timestamptz not null default now(),
  outcome text not null default 'reserved'
);
comment on table radar.requests is '联网请求计数；只用于额度和运行健康，不保存密钥或响应';
comment on column radar.requests.id is '调度请求编号';
comment on column radar.requests.source_id is '所属信源';
comment on column radar.requests.created_at is '派发前登记的时间（UTC）';
comment on column radar.requests.outcome is '预留 reserved、成功 ok、失败类型或中断 interrupted';

create index origins_by_item on radar.origins (evidence_id);
create index links_by_item on radar.links (evidence_id);
create index requests_by_time on radar.requests (created_at);
insert into radar.sources (name,kind,target,message) values ('手工与授权导入','manual','local','仅保存在本机');
