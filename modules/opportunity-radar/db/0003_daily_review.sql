-- 仅记录用户主动填写的复盘，不按打开次数或后台运行时长推断。
create table radar.daily_review (
  day date primary key,
  minutes integer not null check (minutes between 1 and 1440),
  finding text not null,
  action text not null check(action in ('verify','observe','pause')),
  version integer not null default 1,
  updated_at timestamptz not null default now()
);
comment on table radar.daily_review is '雷达实际使用效果：用户自报，不等于采集覆盖或客户付款';
comment on column radar.daily_review.day is '本次复盘所属的北京时间自然日，一日一条，不补造历史';
comment on column radar.daily_review.minutes is '实际查看和判断时间（分钟），不含机器采集或等待时间';
comment on column radar.daily_review.finding is '本日改变决定的证据或下一步，纯私有记录';
comment on column radar.daily_review.action is 'verify 继续验证一个问题、observe 继续观察、pause 暂停投入';
comment on column radar.daily_review.version is '复盘修订序号，避免其他页面覆盖同日记录';
comment on column radar.daily_review.updated_at is '记录最后保存的 UTC 时刻';
