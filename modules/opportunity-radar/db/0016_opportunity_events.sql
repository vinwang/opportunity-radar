-- 实际人工动作、当前事实的非提醒去重基线、到期确认回执分开；不补造历史事件时间。
create table radar.opportunity_events (
  event_key text primary key check(event_key ~ '^[a-f0-9]{64}$'),
  card_id integer not null references radar.cards(id),
  evidence_id integer references radar.evidence(id),
  kind text not null check(kind in ('demand','intent','spend','pilot','counter','due')),
  baseline boolean not null default false,
  occurred_at timestamptz,
  due_on date,
  acknowledged_at timestamptz,
  check((kind='due' and not baseline and due_on is not null and evidence_id is null and occurred_at is null and acknowledged_at is not null)
    or (kind<>'due' and due_on is null and evidence_id is not null and
      ((baseline and occurred_at is null and acknowledged_at is null) or (not baseline and occurred_at is not null))))
);
comment on table radar.opportunity_events is '私有已保存机会的重要变化、无历史时间的去重基线与已读回执，不复制正文、身份或备注';
comment on column radar.opportunity_events.event_key is '卡片及业务语义的稳定摘要，同一变化只留一条';
comment on column radar.opportunity_events.card_id is '事件所属的已保存机会编号';
comment on column radar.opportunity_events.evidence_id is '实际变化引用的原证据编号，计划到期为空';
comment on column radar.opportunity_events.kind is '新核实需求标识、愿付、已有支出、试点付款、反证或到期复查';
comment on column radar.opportunity_events.baseline is '既有事实的匿名去重标记，不是事件或已读，不显示或确认';
comment on column radar.opportunity_events.occurred_at is '实际人工核实或关联动作记录时间（UTC）；基线或计划到期均留空';
comment on column radar.opportunity_events.due_on is '到期复查计划日期（北京时间），证据变化事件为空';
comment on column radar.opportunity_events.acknowledged_at is '使用者明确确认提醒的 UTC 时间，未确认为空';
