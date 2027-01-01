-- 与新闻站隔离，专用数据库只给回执连接设置 radar 搜索路径。
create table radar.receipts (
  id integer generated always as identity primary key,
  logical_key text not null unique,
  service text not null check(service='openai'),
  model text not null,
  purpose text not null,
  subject text,
  status text not null check(status in ('pending','received','completed','failed','unknown')),
  request jsonb not null,
  attempts integer not null,
  response jsonb,
  request_id text,
  usage jsonb,
  cost numeric,
  currency text,
  cost_basis text,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  received_at timestamptz,
  completed_at timestamptz,
  reviewed_at timestamptz,
  blocked boolean generated always as (reviewed_at is null and status in ('pending','unknown','failed')) stored
);
comment on table radar.receipts is 'GPT 逻辑请求回执，发送前持久化；待核或未知时暂停后续外呼';
comment on column radar.receipts.id is '逻辑请求编号';
comment on column radar.receipts.logical_key is '任务、模型与输入指纹组成的去重键，不包含原文';
comment on column radar.receipts.service is '服务名称，仅 openai';
comment on column radar.receipts.model is '调用时用户选定的 GPT 模型';
comment on column radar.receipts.purpose is '分析阶段：demand 初筛、research 复核、search 选词';
comment on column radar.receipts.subject is '回执框架可选关联标记，雷达不存作者或文本';
comment on column radar.receipts.status is 'pending 在途、received 已收到、completed 已完成、failed 明确拒绝、unknown 待查账';
comment on column radar.receipts.request is '请求摘要，不存密钥、原文或个人信息';
comment on column radar.receipts.attempts is '已预留的请求尝试次数';
comment on column radar.receipts.response is '经校验的结构化判定，或输出不可用标记，不存远端原文';
comment on column radar.receipts.request_id is '提供方请求编号，未采集为空';
comment on column radar.receipts.usage is '提供方报告的令牌用量，未知为空';
comment on column radar.receipts.cost is '账单金额，单位见币种，空值表示未知而非免费';
comment on column radar.receipts.currency is '账单币种代码';
comment on column radar.receipts.cost_basis is '金额依据：actual 实际、estimated 估算';
comment on column radar.receipts.error is '脱敏后的失败类型';
comment on column radar.receipts.created_at is '首次预留时间（UTC）';
comment on column radar.receipts.updated_at is '最近状态变更时间（UTC）';
comment on column radar.receipts.received_at is '收到结果时间（UTC）';
comment on column radar.receipts.completed_at is '回执处理完成时间（UTC）';
comment on column radar.receipts.reviewed_at is '本机用户核对时间（UTC）；不恢复原逻辑请求的重发权限';
comment on column radar.receipts.blocked is '拒绝、在途或未知回执未经人工核对时暂停后续 GPT 调用';

create table radar.receipt_attempts (
  id integer generated always as identity primary key,
  receipt_id integer not null references radar.receipts(id),
  attempt integer not null,
  service text not null check(service='openai'),
  model text not null,
  status text not null check(status in ('pending','received','failed','unknown')),
  origin text not null default 'live' check(origin='live'),
  request_id text,
  usage jsonb,
  cost numeric,
  currency text,
  cost_basis text,
  error text,
  latency_ms integer,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  unique(receipt_id,attempt)
);
create index gpt_attempt_time on radar.receipt_attempts(started_at);
comment on table radar.receipt_attempts is 'GPT 外呼次数预算流水，按滚动二十四小时计费请求预留次数';
comment on column radar.receipt_attempts.id is '单次请求流水编号';
comment on column radar.receipt_attempts.receipt_id is '关联逻辑请求回执编号';
comment on column radar.receipt_attempts.attempt is '该逻辑请求的尝试序号，从一开始';
comment on column radar.receipt_attempts.service is '调用服务，仅 openai';
comment on column radar.receipt_attempts.model is '本次使用的 GPT 模型';
comment on column radar.receipt_attempts.status is 'pending 待结果、received 已接收、failed 明确拒绝、unknown 需核账';
comment on column radar.receipt_attempts.origin is '预算计数来源，live 表示真实调用预留';
comment on column radar.receipt_attempts.request_id is '提供方请求编号，未知为空';
comment on column radar.receipt_attempts.usage is '本次调用令牌用量';
comment on column radar.receipt_attempts.cost is '本次金额，单位见币种，空值为未知';
comment on column radar.receipt_attempts.currency is '账单币种代码';
comment on column radar.receipt_attempts.cost_basis is '金额依据：actual 实际、estimated 估算';
comment on column radar.receipt_attempts.error is '脱敏后的失败类型';
comment on column radar.receipt_attempts.latency_ms is '调用耗时（毫秒）';
comment on column radar.receipt_attempts.started_at is '请求预留时间（UTC）';
comment on column radar.receipt_attempts.finished_at is '响应或中断时间（UTC）';

create table radar.settings (
  key text primary key,
  value jsonb not null,
  updated_by text not null,
  updated_at timestamptz not null default now()
);
comment on table radar.settings is '回执引擎使用的 GPT 服务拒绝冷却状态，不存连接凭据';
comment on column radar.settings.key is '按服务和模型区分的冷却键';
comment on column radar.settings.value is '拒绝时间和冷却截止时间（UTC）';
comment on column radar.settings.updated_by is '状态写入组件标识';
comment on column radar.settings.updated_at is '最近更新时间（UTC）';

create view radar.budgets as
  select 'openai'::text as service, daily_limit as per_minute, daily_limit as per_hour, daily_limit as per_day
  from radar.ai_config where id=1;
comment on view radar.budgets is '复用回执引擎的次数上限；启用和授权在派发前另行复核';
comment on column radar.budgets.service is '受限服务名称';
comment on column radar.budgets.per_minute is '滚动一分钟最大预留次数，不超过日限额';
comment on column radar.budgets.per_hour is '滚动一小时最大预留次数，不超过日限额';
comment on column radar.budgets.per_day is '滚动二十四小时最大预留次数';
