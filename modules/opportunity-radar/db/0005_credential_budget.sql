-- 专用凭据预览与后台任务共用日限额；本表不存凭据、查询词或响应。
create table radar.credential_budget (
  platform text primary key check (platform in ('reddit','youtube')),
  day date not null,
  used integer not null check (used >= 1)
);
comment on table radar.credential_budget is '私有雷达每个平台的免费请求保护，预览、应用授权和后台读取共用计数，跨日重置';
comment on column radar.credential_budget.platform is '独立应用来源：reddit 或 youtube，不保存访问令牌';
comment on column radar.credential_budget.day is '本机每日请求额度的北京时间自然日，非供应商账单周期';
comment on column radar.credential_budget.used is '当日请求预留次数，含未获响应的请求，不是金额或上游剩余配额';

alter table radar.sources add column trial_ends_at timestamptz;
comment on column radar.sources.trial_ends_at is '48 小时限时采集的停止时刻（UTC）；为空时使用常规频率。试跑到期保持手动，不补跑';
