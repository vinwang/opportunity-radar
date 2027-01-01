create table radar.ai_config(
  id integer primary key check(id=1),
  provider text not null check(provider in ('local','openai')),
  model text not null,
  daily_limit integer not null,
  approved boolean not null default false,
  version integer not null default 1,
  check ((provider='local' and daily_limit=0 and not approved) or
    (provider='openai' and model ~ '^gpt-[a-z0-9][a-z0-9.-]{0,59}$' and daily_limit between 1 and 100 and approved))
);
comment on table radar.ai_config is '本机雷达模型选择和用户明确授权，仅存非密钥配置，默认本机免费';
comment on column radar.ai_config.id is '单用户唯一设置编号，固定为一';
comment on column radar.ai_config.provider is '处理模式：local 本机离线；openai 通过独立密钥访问云端模型';
comment on column radar.ai_config.model is '当前模型标识，不包含地址或令牌';
comment on column radar.ai_config.daily_limit is '滚动二十四小时云模型请求次数上限，零为关闭，不是金额';
comment on column radar.ai_config.approved is '是否已由用户明确同意向 OpenAI 发送允许的短摘并承担接口费用';
comment on column radar.ai_config.version is '配置乐观锁版本，每次变更加一，防止旧页覆盖';
insert into radar.ai_config(id,provider,model,daily_limit) values(1,'local','Qwen3-1.7B',0);
