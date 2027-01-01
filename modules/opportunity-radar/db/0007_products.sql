-- 仅供本机私有雷达。保留已有卡、评分、信源和试跑截止时间。
alter table radar.sources drop constraint sources_kind_check;
alter table radar.sources add constraint sources_kind_check check(kind in
 ('manual','github','hn','youtube','v2ex','linuxdo','bluesky','producthunt','rss','json','html',
  'ytfeed','redditfeed','reddit','x','hnlinks','appstore','firefox','wordpress','explore'));
comment on column radar.sources.kind is '采集方式；explore 为跨行业行为信号轮换搜索，manual 为手工，其余为各专用或通用采集器';
comment on column radar.sources.target is '采集目标，广域探索为 hn 或 github；不存密钥或会话信息';
alter table radar.cards add column product_key text unique;
comment on column radar.cards.product_key is '个人产品假设的稳定键，关联偏好和研究；历史与手工机会卡可以为空，不改写原始判断';

create table radar.product_settings (
 product_key text primary key,
 domain text not null,
 reason text check (reason in ('like','dismiss','build','reach','competition','maintenance','value','incumbent')),
 ratings jsonb not null default '{}',
 risks text[] not null default '{}',
 version integer not null default 1 check(version>0),
 updated_at timestamptz not null default now()
);
comment on table radar.product_settings is '个人商业机会的反馈与评估；每个产品只保留当前判断，不改写原始证据和旧卡的八维评分';
comment on column radar.product_settings.product_key is '产品稳定标识，关联同一假设及已保存的机会卡';
comment on column radar.product_settings.domain is '系统归组的行业方向，用于个性化排序；未知领域不推断所属行业';
comment on column radar.product_settings.reason is '最近反馈：like 感兴趣，dismiss 不感兴趣，build 开发，reach 获客，competition 竞争，maintenance 维护，value 价值，incumbent 成熟替代；空为无偏好';
comment on column radar.product_settings.ratings is '九维评估中的人工支持度：0 无、0.5 部分、1 充分，缺失是未知，不给未核实的付款加分';
comment on column radar.product_settings.risks is '用户明确否决的风险代码列表：人工、定制、团队、高费用、获客、提示可替代、数据受限；空数组表示未否决';
comment on column radar.product_settings.version is '并发编辑版本，每次保存递增，避免覆盖其他页面的修改';
comment on column radar.product_settings.updated_at is '本机用户最后保存判断的 UTC 时间';

create table radar.product_research (
 product_key text primary key,
 evidence_revisions jsonb not null,
 state text not null check(state in ('queued','running','ready','failed')),
 model text not null,
 result jsonb,
 note text not null default '',
 requested_at timestamptz not null default now(),
 finished_at timestamptz,
 check((state='ready')=(result is not null))
);
comment on table radar.product_research is '本地模型辅助分析队列与最近一次结果；每个产品只保留一条，不改变付款等级和人工判断';
comment on column radar.product_research.product_key is '当前产品假设的稳定标识，与机会卡和个人反馈关联';
comment on column radar.product_research.evidence_revisions is '送入本地模型的证据编号与修订版本映射；证据过期后旧分析不可用';
comment on column radar.product_research.state is 'queued 等待、running 推理中、ready 引用通过、failed 不可采用';
comment on column radar.product_research.model is '本地模型名称和分析协议版本，禁止外部付费推理';
comment on column radar.product_research.result is '已验证结构和引用的本机假设，不是市场事实；失败或待处理为空';
comment on column radar.product_research.note is '面向用户的状态或失败说明，不记录原始输入、模型响应及敏感配置';
comment on column radar.product_research.requested_at is '最近一次请求研究的 UTC 时间';
comment on column radar.product_research.finished_at is '最近一次完成或失败的 UTC 时间；未结束为空';
