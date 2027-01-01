-- 仅补充已经存在的质量记录结构的中文说明；不修改历史行或原有迁移。
comment on table radar.source_runs is '信源实际领取的采集批次与终态日志，升级前未记录的历史结果保持未知';
comment on column radar.source_runs.id is '实际领取批次的唯一流水号';
comment on column radar.source_runs.source_id is '本批次所属信源编号';
comment on column radar.source_runs.started_at is '领取批次的 UTC 时刻';
comment on column radar.source_runs.finished_at is '本次实际结束或恢复中断的 UTC 时刻；在途为空';
comment on column radar.source_runs.outcome is '本批次结局：完整、部分、失败、受阻、限额、中断；在途为空';
comment on column radar.origins.first_seen_at is '当前来源与证据关联的首次建立时间（UTC）；旧关联未知为空，不改变全局首收录';
