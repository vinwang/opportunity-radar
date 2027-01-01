-- NULL 表示旧订阅关联时间未知；不得把升级日期回填为来源首次发现时间。
alter table radar.origins add column first_seen_at timestamptz;
