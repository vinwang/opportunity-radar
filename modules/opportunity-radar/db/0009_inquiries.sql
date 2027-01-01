-- 私有雷达自主调查，调查短摘不写入原始需求或已核付款。
create table radar.inquiries (
  id integer generated always as identity primary key,
  product_key text not null,
  fingerprint text not null,
  revisions jsonb not null,
  state text not null check(state in ('queued','running','done','partial','failed','stopped')),
  report jsonb not null,
  requested_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);
comment on table radar.inquiries is '围绕产品方向的本机调查队列，每轮独立，记录取样与反证，不计入需求人数';
comment on column radar.inquiries.id is '调查轮次编号，用于并发及中断保护';
comment on column radar.inquiries.product_key is '关联产品假设的稳定标识，不是机会卡编号';
comment on column radar.inquiries.fingerprint is '产品原文与反证修订指纹；发生变化后不再展示旧报告';
comment on column radar.inquiries.revisions is '本轮依据的原文编号及修订版本；撤回时清除关联结果';
comment on column radar.inquiries.state is 'queued 待查、running 调查中、done 完整、partial 不完整、failed 失败、stopped 停止';
comment on column radar.inquiries.report is '公开检索词、步骤、短摘、来源建议、证据与商业假设，不含私人笔记或授权凭据';
comment on column radar.inquiries.requested_at is '本轮排队时间（UTC），用于滚动日上限';
comment on column radar.inquiries.updated_at is '最近保存进度的时间（UTC）';
create unique index inquiries_active on radar.inquiries(product_key) where state in ('queued','running');

create table radar.inquiry_calls (
  id integer generated always as identity primary key,
  inquiry_id integer references radar.inquiries(id) on delete set null,
  route text not null check(route in ('hn','github','repositories')),
  created_at timestamptz not null default clock_timestamp()
);
comment on table radar.inquiry_calls is '自主调查免费接口请求预留；与采集订阅和试跑分开统计，终止或断网不返还当次额度';
comment on column radar.inquiry_calls.id is '请求预留流水编号';
comment on column radar.inquiry_calls.inquiry_id is '关联自主调查轮次；调查撤回后为空，不重置预算';
comment on column radar.inquiry_calls.route is '匿名公开搜索入口：hn 评论、github 工单、repositories 仓库';
comment on column radar.inquiry_calls.created_at is '请求额度预留时间（UTC），滚动二十四小时合计';
