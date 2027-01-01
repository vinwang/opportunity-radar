alter table radar.sources drop constraint sources_kind_check;
alter table radar.sources add constraint sources_kind_check check(kind in
 ('manual','github','hn','youtube','v2ex','linuxdo','bluesky','producthunt','rss','json','html',
  'ytfeed','redditfeed','reddit','x','hnlinks','appstore','firefox','wordpress','explore','network'));
comment on column radar.sources.kind is '采集方式：network 轮转实务问答社区，explore 跨行业行为检索，manual 本机输入，其余为允许使用的专用接口和订阅';
comment on column radar.sources.target is '采集对象；network 固定为 discover，explore 限 hn 或 github，其他为公开标识或获准的文件名，不含密钥';
