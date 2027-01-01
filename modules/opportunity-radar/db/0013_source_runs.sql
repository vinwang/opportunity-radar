-- 只记录升级后实际领取的采集批次；旧的 complete 活动不反推失败或总批次。
create table radar.source_runs (
  id bigint generated always as identity primary key,
  source_id integer not null references radar.sources(id),
  started_at timestamptz not null,
  finished_at timestamptz,
  outcome text check(outcome in ('complete','partial','error','blocked','limited','interrupted')),
  check((finished_at is null) = (outcome is null)),
  check(finished_at is null or finished_at >= started_at)
);
