-- 只更新本机个人库的来源类型。旧订阅、游标和人工记录不变。
alter table radar.sources drop constraint sources_kind_check;
alter table radar.sources add constraint sources_kind_check check (kind in
  ('manual','github','hn','youtube','v2ex','linuxdo','bluesky','producthunt','rss','json','html',
   'ytfeed','redditfeed','reddit','x','hnlinks','appstore','firefox','wordpress'));
comment on column radar.sources.kind is '采集方式：manual 本机录入，ytfeed 频道发布，youtube 评论，redditfeed 许可订阅，reddit 授权接口，x 授权数据流，hnlinks 外部引用讨论，appstore、firefox、wordpress 应用评价；其余为公开平台或自填订阅';
comment on column radar.sources.approved_at is '使用者确认有权自动读取、本机保存和研究该来源的 UTC 时间；无需单独确认的公开来源可空';
comment on column radar.sources.target is '仓库、频道、视频、社区、评价对象、公开地址或专用目录中的文件名；不保存口令';
alter table radar.evidence add column mentioned_urls text[] not null default '{}';
comment on column radar.evidence.mentioned_urls is '评论里明确引用的公开原文地址；保留平台出处供追溯，不视作原平台反馈或新增买家';
