-- 本地需求初筛不修改证据或原有评分。对象只存短语下标，不另存原文。
create table radar.demand_reviews (
  evidence_id integer primary key references radar.evidence(id) on delete cascade,
  revision integer not null,
  model text not null,
  state text not null check(state in ('queued','running','ready','failed')),
  vote jsonb,
  check ((state='ready') = (vote is not null))
);
comment on table radar.demand_reviews is '本机 AI 需求初筛队列及结果，每条原文只保留一个版本，不作为已核证据';
comment on column radar.demand_reviews.evidence_id is '公开原文编号，撤回时移除结果';
comment on column radar.demand_reviews.revision is '初筛输入的原文修订号，不匹配时结果不可用';
comment on column radar.demand_reviews.model is '本机模型、提示词及候选短语规则的联合版本';
comment on column radar.demand_reviews.state is 'queued 排队、running 分析中、ready 可用、failed 中断待重试';
comment on column radar.demand_reviews.vote is '模型对困难、动作的分类和原文候选短语下标（从零起），不含原文、作者或金额';
