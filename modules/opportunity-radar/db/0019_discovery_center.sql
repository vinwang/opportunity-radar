-- 市场背景保持独立身份，绝不通过供给锁覆盖原有人工核实的需求。
alter table radar.sources add column market_context boolean not null default false
  check (not market_context or (kind in ('rss','json') and supply_only and not broad_intake));
comment on column radar.sources.market_context is '用户明确设为新闻、政策、热榜等市场背景；独立于需求证据，默认关闭';

create table radar.market_context_items (
  id integer generated always as identity primary key,
  source_id integer not null references radar.sources(id),
  external_id text not null,
  canonical_key text not null,
  title_key text,
  title text not null,
  excerpt text not null,
  url text not null,
  published_at timestamptz,
  discovered_at timestamptz not null default now(),
  seen_at timestamptz not null default now(),
  historical boolean not null,
  withdrawn boolean not null default false,
  unique(source_id,external_id)
);
comment on table radar.market_context_items is '市场背景原始短摘与单源观察，非买家证据、付款、产品候选或模型输入';
comment on column radar.market_context_items.id is '背景条目编号，独立于证据编号';
comment on column radar.market_context_items.source_id is '经确认的背景订阅编号';
comment on column radar.market_context_items.external_id is '来源内的原生条目标识';
comment on column radar.market_context_items.canonical_key is '无凭据规范原文地址散列，用于背景候选合并';
comment on column radar.market_context_items.title_key is '足够具体标题规范化后的散列，仅作为同标题背景候选合并';
comment on column radar.market_context_items.title is '原始标题，不作为需求确认';
comment on column radar.market_context_items.excerpt is '有权保存的来源短摘，不保存作者身份';
comment on column radar.market_context_items.url is '无凭据公开原文地址';
comment on column radar.market_context_items.published_at is '来源所报原文发布时间，未知为空';
comment on column radar.market_context_items.discovered_at is '本来源首次收录时间，非原文时间';
comment on column radar.market_context_items.seen_at is '本来源最近一次读取时间';
comment on column radar.market_context_items.historical is '首轮回灌、旧帖或发布日期不明';
comment on column radar.market_context_items.withdrawn is '来源明确撤回或删除后隐藏短摘';
create index market_context_recency on radar.market_context_items(discovered_at desc,id desc) where not withdrawn;
create index market_context_canonical on radar.market_context_items(canonical_key) where not withdrawn;

create table radar.discovery_directions (
  id integer generated always as identity primary key,
  title text not null check(length(title) between 1 and 130),
  query text not null default '' check(length(query)<=160),
  state text not null default 'watch' check(state in ('watch','archived')),
  version integer not null default 1 check(version>0),
  basis_evidence_ids integer[] not null default '{}',
  basis_invalidated boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table radar.discovery_directions is '使用者待验证的假设清单，不建立机会卡、不发调查、非经过验证的产品';
comment on column radar.discovery_directions.id is '待验证方向编号';
comment on column radar.discovery_directions.title is '使用者编辑的待核任务假设';
comment on column radar.discovery_directions.query is '使用者编辑的检索词草稿，保存不执行检索';
comment on column radar.discovery_directions.state is '观察或归档，归档可恢复';
comment on column radar.discovery_directions.version is '手工修改的乐观并发版本';
comment on column radar.discovery_directions.basis_evidence_ids is '当前文本的原文来源依据；解除关联不清除旧依据，避免失权文本复现';
comment on column radar.discovery_directions.basis_invalidated is '解除原依据后暂遮标题和检索草稿，需使用者明确重新填写';
comment on column radar.discovery_directions.created_at is '实际选择该方向的时间';
comment on column radar.discovery_directions.updated_at is '最近一次手工修改或关联的时间';

create table radar.discovery_direction_links (
  direction_id integer not null references radar.discovery_directions(id) on delete cascade,
  evidence_id integer not null references radar.evidence(id) on delete cascade,
  primary key(direction_id,evidence_id)
);
comment on table radar.discovery_direction_links is '使用者选择核查的一组原文及反例，关联不等于确认';
comment on column radar.discovery_direction_links.direction_id is '待验证方向编号';
comment on column radar.discovery_direction_links.evidence_id is '现有原文编号，权限变化后不显示原文';
create index discovery_links_by_evidence on radar.discovery_direction_links(evidence_id);

-- 保留既有通知函数和迁移；新增表仅更新 compact 与完整工作区版本。
create function radar.notice_discovery_change() returns trigger language plpgsql as $$
begin
  if exists(select 1 from radar_changed) then perform pg_notify('radar_workspace_change','pool'); end if;
  return null;
end
$$;
comment on function radar.notice_discovery_change() is '发现中心数据提交通知，无正文与持久队列';
do $$
declare t text;
begin
  foreach t in array array['market_context_items','discovery_directions','discovery_direction_links']
  loop
    execute format('create trigger workspace_insert after insert on radar.%I referencing new table as radar_changed for each statement execute function radar.notice_discovery_change()',t);
    execute format('create trigger workspace_update after update on radar.%I referencing new table as radar_changed for each statement execute function radar.notice_discovery_change()',t);
    execute format('create trigger workspace_delete after delete on radar.%I referencing old table as radar_changed for each statement execute function radar.notice_discovery_change()',t);
  end loop;
end
$$;
