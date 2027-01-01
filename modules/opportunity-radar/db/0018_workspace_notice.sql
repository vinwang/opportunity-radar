-- 无持久队列/共享行锁，通知仅在事务提交后抵达私人 API。
create function radar.notice_workspace_change() returns trigger language plpgsql as $$
declare lane text;
begin
  -- 空批次的轮询 UPDATE 不应制造刷新。
  if exists(select 1 from radar_changed) then
    lane := case when tg_table_name in ('evidence','origins','demand_reviews','monitor_changes','activity') then 'evidence'
      when tg_table_name in ('sources','cards','links','requests','source_runs') then 'pool'
      else 'full' end;
    if tg_table_name='sources' then
      if tg_op<>'UPDATE' then lane:='evidence';
      elsif exists(select 1 from radar_changed n join radar_before o using(id)
        where row(n.name,n.kind,n.archived,n.broad_intake,n.quarantined,n.approved_at,n.state='blocked',n.trial_ends_at)
          is distinct from row(o.name,o.kind,o.archived,o.broad_intake,o.quarantined,o.approved_at,o.state='blocked',o.trial_ends_at))
      then lane:='evidence'; end if;
    end if;
    perform pg_notify('radar_workspace_change',lane);
  end if;
  return null;
end
$$;
comment on function radar.notice_workspace_change() is '工作区业务数据变动后的无内容提交通知';
do $$
declare t text;
begin
  foreach t in array array['sources','evidence','origins','cards','links','decisions',
    'requests','activity','monitor_changes','daily_review','credential_budget','product_settings',
    'product_research','inquiries','inquiry_calls','demand_reviews','ai_config','receipts',
    'receipt_attempts','settings','source_runs','opportunity_events','cooldowns']
  loop
    execute format('create trigger workspace_insert after insert on radar.%I referencing new table as radar_changed for each statement execute function radar.notice_workspace_change()',t);
    execute format('create trigger workspace_update after update on radar.%I referencing old table as radar_before new table as radar_changed for each statement execute function radar.notice_workspace_change()',t);
    execute format('create trigger workspace_delete after delete on radar.%I referencing old table as radar_changed for each statement execute function radar.notice_workspace_change()',t);
  end loop;
end
$$;
-- 轻量在途检测不扫描历史已完成初筛。
create index if not exists demand_reviews_active on radar.demand_reviews(state) where state in ('queued','running');
-- 按照工作台实际稳定顺序读取；撤回的资料不在索引中。
create index if not exists evidence_page_order on radar.evidence(discovered_at desc,published_at desc nulls last,id desc) where not withdrawn;
