-- 只新增用户显式选择的整站订阅用途；已有来源和频率保持原样。
alter table radar.sources add column broad_intake boolean not null default false
  check (not broad_intake or (kind='rss' and query='' and not supply_only));
comment on column radar.sources.broad_intake is '用户选择的无关键词公开整流发现；不代表需求已核实';
