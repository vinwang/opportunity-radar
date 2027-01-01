-- 多个订阅可能在不同轮次发现同一条内容。旧记录不按当前订阅身份猜测首次来源。
alter table radar.evidence add column first_source_id integer references radar.sources(id);
comment on column radar.evidence.first_source_id is '首次收录该证据的订阅或手工来源编号，后续新增关联不改写；历史资料为空，不据此补算复采新增';
