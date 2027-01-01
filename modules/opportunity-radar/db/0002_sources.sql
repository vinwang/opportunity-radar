-- 只在私有数据库的启动事务中执行。保留既有来源、证据及断点。
alter table radar.sources drop constraint sources_kind_check;
alter table radar.sources add constraint sources_kind_check check(kind in
 ('manual','github','hn','youtube','v2ex','linuxdo','bluesky','producthunt','rss','json','html'));
alter table radar.sources add column allow_public_dns boolean not null default false;
alter table radar.sources add column supply_only boolean not null default false;
alter table radar.sources add column approved_at timestamptz;
alter table radar.sources add column archived boolean not null default false;
comment on column radar.sources.archived is '归档后不再调度，保留既有证据、订阅配置和去重记录，可恢复';
alter table radar.evidence add column supply_locked boolean not null default false;
comment on column radar.evidence.supply_locked is '采集时判定为供给专用信息，禁止当作购买或亲历痛点确认';
comment on column radar.sources.kind is '专用采集器或授权导入：GitHub、HN、YouTube、V2EX、Linux DO、Bluesky、Product Hunt、RSS、JSON、HTML；manual 不联网';
comment on column radar.sources.allow_public_dns is '用户是否允许自填源在测试网段解析异常时向公共 DNS 仅查询主机名';
comment on column radar.sources.supply_only is '仅监测供给变动；不把厂商自述、定价和公告判作用户付款';
comment on column radar.sources.approved_at is '确认有权自动读取自定义链接的北京时间对应 UTC 时刻，非网页源可空';

create table radar.monitor_changes (
  id integer generated always as identity primary key,
  evidence_id integer not null references radar.evidence(id),
  revision integer not null,
  previous text not null,
  current_excerpt text not null,
  changed_at timestamptz not null default now(),
  unique(evidence_id,revision)
);
comment on table radar.monitor_changes is '私有竞品观察：同一条供给证据的前后短摘，供人工核实，非成交证据';
comment on column radar.monitor_changes.id is '变动记录编号';
comment on column radar.monitor_changes.evidence_id is '关联雷达证据；源撤回时同步清理';
comment on column radar.monitor_changes.revision is '变动生效后的证据版本号';
comment on column radar.monitor_changes.previous is '上一版可复核短摘';
comment on column radar.monitor_changes.current_excerpt is '新版本可复核短摘；不保存完整网页';
comment on column radar.monitor_changes.changed_at is '本机发现变动的 UTC 时刻，不是上游发生时间';

create table radar.cooldowns (
  scope text primary key,
  until_at timestamptz not null
);
comment on table radar.cooldowns is '上游要求的共享冷却期，预览和实际采集共同遵守';
comment on column radar.cooldowns.scope is '内置平台或自填地址的公开域名，跨同域的 RSS、JSON 和 HTML 生效';
comment on column radar.cooldowns.until_at is '允许再次请求的最早 UTC 时间，取上游告知的最晚时间';
create table radar.activity (
  id integer generated always as identity primary key,
  event text not null check (event in ('complete','review','edit')),
  source_id integer references radar.sources(id),
  evidence_id integer references radar.evidence(id),
  occurred_at timestamptz not null default now()
);
comment on table radar.activity is '私有工作台活动，仅保存采集完成、复核、正文更新事实，不含账号及正文';
comment on column radar.activity.id is '活动流水号';
comment on column radar.activity.event is 'complete 完成一轮信源，review 人工确认，edit 来源修改';
comment on column radar.activity.source_id is '完成读取的信源编号，非采集事件可空';
comment on column radar.activity.evidence_id is '人工确认或变更的证据编号，采集事件可空';
comment on column radar.activity.occurred_at is '事件发生 UTC 时刻，按北京时间自然日复盘';
create index activity_by_time on radar.activity (occurred_at);
insert into radar.activity(event,source_id,occurred_at)
 select 'complete',id,last_success from radar.sources where last_success is not null;
