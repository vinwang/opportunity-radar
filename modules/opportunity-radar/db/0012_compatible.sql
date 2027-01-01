-- 旧的云端授权只对应官方地址；已有实例不迁移到第三方。
alter table radar.ai_config
  add column base_url text not null default 'https://api.openai.com/v1',
  drop constraint ai_config_check,
  add constraint ai_config_compatible_check check (
    length(base_url) between 9 and 512 and base_url ~ '^https://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~-]+)*$'
    and ((provider='local' and daily_limit=0 and not approved) or
      (provider='openai' and model ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'
        and model !~* '^sk-' and daily_limit between 1 and 100 and approved))
  );
comment on column radar.ai_config.base_url is '用户批准的 OpenAI 兼容服务基址，不含凭据和请求参数；本机模式不调用';
comment on column radar.ai_config.provider is '处理模式：local 本机离线；openai 使用经授权的 Chat Completions 兼容服务';
comment on column radar.ai_config.approved is '是否同意向指定服务发送允许的短摘并承担调用费用';
comment on table radar.receipts is '兼容接口逻辑回执；在途、拒绝与计费未知时暂停后续外呼';
comment on column radar.receipts.model is '请求时选定的兼容模型编号，网关地址见 request';
comment on column radar.receipts.request is '非敏感请求摘要，baseUrl 是目标基址；旧记录默认 OpenAI 官方，不存密钥或原文';
comment on column radar.receipts.blocked is '拒绝、在途或未知回执未经人工核对时暂停后续兼容接口调用';
comment on column radar.receipt_attempts.model is '本次使用的兼容模型编号';
comment on column radar.product_research.model is '本机模型版本或已授权的兼容服务及其模型编号';
comment on column radar.demand_reviews.model is '本机或获准兼容服务的模型、提示词和候选短语规则版本';
