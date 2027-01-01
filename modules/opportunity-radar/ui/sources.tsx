import { useEffect, useRef, useState } from "react";
import { existingSource, sourceFromLink, targetFromLink } from "../source-input.ts";
import { trialStats } from "../trial.ts";
import { canSchedule, isScheduled, scheduleHours, sourceGroup, discoveryPresets,contextPresets } from "../schedule.ts";
import "./sources.css";
import { connectorKinds, permissionNotice, type Source, type OnlineKind } from "../types.ts";
import { api, Icon, local, Modal, platforms, stateLabel, Segment, Empty, type Workspace } from "./shared.tsx";

const intervals = [0, 6, 12, 24, 48, 168];
const frequency = (v: number) =>
  v === 0 ? "仅手动" : v === 168 ? "每周" : v === 24 ? "每天" : v === 48 ? "每两天" : `每 ${v} 小时`;
const info: Record<
  OnlineKind,
  { label: string; target: string; query?: string; hint: string; name: string; badge: string }
> = {
  network: {
    label: "选站方式",
    target: "discover",
    name: "广域探索 · 实务问答",
    hint: "从 Stack Exchange 公开站点目录轮流选择不同实务社区。首个请求选站，后续才会收到问题。",
    badge: "SE",
  },
  explore: {
    label: "搜索范围",
    target: "hn",
    name: "广域探索 · Hacker News",
    hint: "不用填写行业或产品。按批次轮换手工操作、表格、雇人、愿付和寻找替代等表达，筛出近 7 天的跨领域线索。",
    badge: "广",
  },
  github: {
    label: "GitHub 仓库或工单链接",
    target: "SubtitleEdit/subtitleedit#18011",
    name: "批量字幕对时",
    hint: "粘贴仓库或 Issue 链接，也可以填 owner/repo 或 owner/repo#编号。",
    badge: "GH",
  },
  hn: {
    label: "想找哪方面的讨论？",
    target: "subtitle editor",
    name: "字幕编辑器讨论",
    hint: "输入一个英文关键词或短语，在 Hacker News 公开评论里查找。",
    badge: "Y",
  },
  v2ex: {
    label: "节点名或话题编号",
    target: "programmer",
    name: "V2EX 程序员",
    hint: "如 qna 或 programmer。只看某条话题的回复可填 topic:话题编号。",
    badge: "V2",
  },
  linuxdo: {
    label: "公共分类",
    target: "latest",
    name: "LINUX DO 最新讨论",
    hint: "填 latest 或 develop/4。仅尝试公开 RSS，若拒绝访问，改用获准导入。",
    badge: "LD",
  },
  bluesky: {
    label: "公开账号",
    target: "bsky.app",
    name: "Bluesky 团队动态",
    hint: "输入公开账号的完整域名，不含 @。可用第二个词缩小范围。",
    badge: "BS",
  },
  producthunt: {
    label: "官方发布流",
    target: "latest",
    name: "Product Hunt 新品",
    hint: "官方 Atom 目录。只跟踪新品和竞争供给，不计为购买。",
    badge: "P",
  },
  youtube: {
    label: "视频或频道",
    target: "yHJz42abr7c",
    name: "YouTube 教程评论",
    hint: "视频链接或 11 位 ID 可逐页取评论。UC 频道 ID 读取最近 100 个讨论，必要时补齐回复。",
    badge: "YT",
  },
  ytfeed: {
    label: "频道 ID 或 /channel/ 链接",
    target: "UC_x5XG1OV2P6uZZ5FSM9Ttw",
    name: "Google 开发者频道",
    hint: "无需密钥。跟踪频道最新视频与简介，不含评论。频道 ID 通常以 UC 开头，不是 @昵称。",
    badge: "▶",
  },
  redditfeed: {
    label: "社区列表或帖子链接",
    target: "r/SaaS/comments",
    name: "SaaS 社区最新评论",
    hint: "Reddit 官方 Atom 订阅。仅限明确允许自动读取的范围；如被拒绝，立即停止。",
    badge: "r/",
  },
  reddit: {
    label: "社区列表或帖子链接",
    target: "r/selfhosted/new",
    name: "自托管工具新帖",
    hint: "使用专用的获批应用。读一页帖子或评论，单帖读可见回复树，折叠部分会明确提示。",
    badge: "r/",
  },
  x: {
    label: "本机文件名或获准的公开 JSON 地址",
    target: "feedback.json",
    name: "X 讨论与回复",
    hint: "定期读取你有权使用的 X 数据页，不调用 X 计费接口。没有数据页时，可以先从引用 X 的讨论入手。",
    badge: "X",
  },
  hnlinks: {
    label: "评论中引用的平台",
    name: "引用 X 的讨论",
    target: "x",
    hint: "筛选最近 100 条匹配的 Hacker News 评论，保留可回查的原帖链接。评论归属 HN，不算作被引用平台的回复。",
    badge: "↗",
  },
  appstore: {
    label: "App Store 应用链接",
    target: "us:361309726",
    name: "Pages · 美区评价",
    query: "<=3:",
    hint: "从商店复制应用分享链接，或填地区和应用编号，例如 us:361309726。默认看一至三星。",
    badge: "A",
  },
  firefox: {
    label: "扩展标识或详情链接",
    target: "darkreader",
    name: "Dark Reader 扩展评价",
    query: "<=3:",
    hint: "Firefox 官方评价接口，最多两页文字评论，不含开发者回复。",
    badge: "Fx",
  },
  wordpress: {
    label: "插件标识或插件链接",
    target: "wordpress-seo",
    name: "Yoast SEO 插件评价",
    query: "<=3:",
    hint: "WordPress.org 公开评价订阅，读取当前窗口。点击评价可回到原讨论。",
    badge: "W",
  },
  rss: {
    label: "RSS 或 Atom 地址",
    target: "https://stackoverflow.com/feeds/tag?tagnames=ffmpeg&sort=newest",
    name: "FFmpeg 使用问题",
    hint: "仅支持可直接读取的 HTTPS 公开订阅，包含原文链接。每次取最新一页。",
    badge: "RSS",
  },
  json: {
    label: "JSON 列表地址",
    target: "https://dev.to/api/articles?tag=opensource&per_page=10",
    name: "DEV 开源工具",
    hint: "默认读顶层数组。字段名映射支持点分路径，items 可指向嵌套数组。",
    query: '{"id":"id","title":"title","url":"url","text":"description","date":"published_at","author":"user.user_id"}',
    badge: "{ }",
  },
  html: {
    label: "允许自动读取的网页",
    target: "https://books.toscrape.com/",
    name: "网页价格解析练习",
    hint: "用 Scrapling 解析公开静态 HTML。只取同源链接，不运行网页脚本。示例来自练习站，仅用于预览。",
    query: '{"item":"article.product_pod","title":"h3 a","url":"h3 a","price":".price_color"}',
    badge: "</>",
  },
};
const favorite: OnlineKind[] = ["explore", "network", "hn", "appstore", "github", "firefox", "wordpress", "ytfeed"];
const prompts: Partial<Record<OnlineKind, string>> = {
  explore: "跨行业找重复劳动与付费信号",
  hn: "输入关键词，找用户讨论",
  network: "自动发现不同实务问答站",
  appstore: "粘贴应用链接，看低星评价",
  github: "粘贴仓库或工单链接",
  firefox: "跟踪扩展评价",
  wordpress: "跟踪插件评价",
  ytfeed: "看频道新视频，不含评论",
  hnlinks: "看引用 X、Reddit 或 YouTube 的讨论",
  bluesky: "跟踪指定公开账号",
  v2ex: "跟踪节点或话题回复",
};
const platformsToFollow: Record<string, string> = { x: "X", reddit: "Reddit", youtube: "YouTube" };
const sourceLabels: Partial<Record<OnlineKind, string>> = {
  x: "X 授权数据流",
  youtube: "YouTube 评论",
  reddit: "Reddit API",
};
const label = (kind: OnlineKind) => sourceLabels[kind] ?? platforms[kind];
function accessText(k: OnlineKind, w: Workspace) {
  switch (k) {
    case "appstore":
      return "分地区 · 文字评价";
    case "firefox":
      return "扩展评价 · 可筛星级";
    case "wordpress":
      return "插件评价 · 可筛星级";
    case "ytfeed":
      return "免密钥 · 视频发布";
    case "hnlinks":
      return "HN 引用 · 免密钥";
    case "redditfeed":
      return "Atom · 需读取许可";
    case "reddit":
      return w.d.redditConfigured ? "应用已配置" : "需获批应用";
    case "youtube":
      return w.d.youtubeConfigured ? "视频或频道 · 已配置" : "需自配免费密钥";
    case "x":
      return "本机文件或公开 JSON";
    case "linuxdo":
      return "公开 RSS · 可能受限";
    case "html":
      return w.d.webParser ? "Scrapling · 已就绪" : "需要本机解析器";
    case "producthunt":
      return "仅供给 · 官方目录";
    case "rss":
    case "json":
      return "需确认读取权限";
    default:
      return "无需个人登录";
  }
}

const external = [
  "youtube",
  "reddit",
  "x",
  "appstore",
  "googleplay",
  "chrome",
  "g2",
  "capterra",
  "indiehackers",
  "alternativeto",
  "telegram",
];
const why: Record<string, string> = {
  youtube: "授权评论 JSON",
  reddit: "平台许可",
  x: "官方授权",
  appstore: "应用所有者导出",
  googleplay: "应用所有者导出",
  chrome: "开发者权限",
  g2: "书面许可",
  capterra: "书面许可",
  indiehackers: "获准的公开资料",
  alternativeto: "获准的产品资料",
  telegram: "自有或授权内容",
};
type Preview = {
  total: number;
  more: boolean;
  note?: string;
  items: {
    title: string;
    url: string;
    text: string;
    date: string | null;
    updated?: string | null;
    mentionedUrls?: string[];
  }[];
};

function DiscoveryDirectory({w,details=false}:{w:Workspace;details?:boolean}) {
  const broad=w.d.sources.filter(s=>!s.archived&&sourceGroup(s)==="broad");
  const whole=broad.filter(s=>s.broadIntake);
  return <section className="callout">
    <div className="line"><div className="grow"><h2>先发现，再验证</h2><p>广域 {broad.length} 个已配置、{broad.filter(isScheduled).length} 个定时、{broad.filter(s=>s.lastSuccess&&!s.quarantined&&!s.needsApproval&&s.state!=="blocked").length} 个有可用完整记录；其中无关键词整流 {whole.length} 个。未采集不代表没有需求。</p></div>
    {details?<button className="btn" onClick={()=>w.go("sources","catalog")}>添加广域入口</button>:null}</div>
    <div className="line"><button className="btn" onClick={()=>w.go("pool","intake")}>查看整流原始线索</button><button className="text" onClick={()=>w.go("pool","explore")}>查看全部广域原文</button></div>
    <p>整流不按产品、行业或关键词删除原始条目。来源当前窗口有限；新闻、发布、热度和供给不等于亲历需求或付款。核实后再精准追踪。</p>
    {!details&&<><h3>广域候选目录</h3><p className="muted">候选入口尚未在本次验证可达性及许可。先核对、预览再添加；不会自动开启。问答/社区候选跨工作及生活场景，不是必须逐个选行业的分类。</p>
      <div className="catalog">{discoveryPresets.map(p=>{
        const found=existingSource(w.d.sources,p.kind,p.target,"");
        return <button key={p.target} onClick={()=>found?w.go("sources","id:"+found.id):w.show({type:"source",platform:p.kind,target:p.target,broadIntake:p.whole})}>
          <div><b>{p.name}</b><small>{p.scope} · {found?found.archived?"已归档":sourceGroup(found)==="broad"?"已配置广域":"已有精准/供给订阅（保持原用途）":p.whole?"整流 · 未配置":"行为/社区取样 · 未配置"}</small></div>
          <span>{found?"查看":"预览配置"}</span>
        </button>;
      })}</div>
      <p className="muted">资讯类 RSS 可作为背景/供给监控单独添加，并选择「仅跟踪供给」；不要把榜单或新闻标题计为买家。未获准的平台仍使用原授权或手工导入路径。</p></>}
  </section>;
}

export function MarketContextDirectory({w}:{w:Workspace}){
  return <section className="panel catalog-panel">
    <h2>市场背景候选 · 独立供给锁</h2>
    <p>新闻、政策、产品更新和热点只说明背景或注意力，不是需求、买家或者订单。以下是官方说明/候选订阅，实际可读及许可待核；默认不启用。</p>
    <div className="catalog">{contextPresets.map(p=>{
      const existing=p.target?existingSource(w.d.sources,"rss",p.target,""):undefined;
      return <div className="context-preset" key={p.name}>
        <b>{p.name}</b><small>{p.scope}</small>
        <a href={p.docs} target="_blank" rel="noreferrer">官方 RSS 说明 <Icon name="link" size={14}/></a>
        <button className="btn" onClick={()=>existing?w.go("sources","id:"+existing.id):w.show({type:"source",platform:"rss",target:p.target,marketContext:true})}>
          {existing?existing.marketContext?"查看已配置":"已有订阅 · 查看原用途":p.target?"填写候选订阅":"复制官方地址后填写"}
        </button>
      </div>;
    })}</div>
    <div className="line">
      <button className="btn" onClick={()=>w.show({type:"source",platform:"rss",marketContext:true})}>自行填写获准 RSS</button>
      <button className="btn" onClick={()=>w.show({type:"source",platform:"json",marketContext:true})}>配置获准 JSON 热榜</button>
    </div>
    <small>JSON 仅限自有或明确获准的可公开 HTTPS 列表，沿原字段映射、安全校验和上限；不预设第三方聚合接口、付费搜索或凭据。</small>
  </section>;
}

export function SourceDirectory({ w }: { w: Workspace }) {
  const [search, setSearch] = useState("");
  const term = search.trim();
  const match = sourceFromLink(term);
  const searchingLink = /^[a-z]+:\/\//i.test(term);
  const kinds = term
    ? connectorKinds.filter((k) =>
        match
          ? match.kind === k
          : !searchingLink &&
            [label(k), k, platforms[k], prompts[k]].join(" ").toLowerCase().includes(term.toLowerCase()),
      )
    : favorite;
  const imports =
    term && !match && !searchingLink
      ? external.filter(
          (k) =>
            !connectorKinds.some((kind) => kind === k) &&
            (platforms[k] + " " + k).toLowerCase().includes(term.toLowerCase()),
        )
      : [];
  const choice = (k: OnlineKind) => (
    <button
      key={k}
      onClick={() => w.show({ type: "source", platform: k, target: match?.kind === k ? match.target : undefined })}
    >
      <span aria-hidden="true" className={"site-tag " + k}>
        {info[k].badge}
      </span>
      <div>
        <b>{label(k)}</b>
        <small>{match?.kind === k ? "已识别：" + match.target : (prompts[k] ?? accessText(k, w))}</small>
      </div>
      <span className="choose-kind">
        {(k === "reddit" && !w.d.redditConfigured) ||
        (k === "youtube" && !w.d.youtubeConfigured) ||
        (k === "html" && !w.d.webParser)
          ? "配置"
          : "选择"}
      </span>
    </button>
  );
  return (
    <section className="panel catalog-panel">
      {!term && <><DiscoveryDirectory w={w}/><MarketContextDirectory w={w}/></>}
      <label className="input-icon">
        <Icon name="search" />
        <input
          type="search"
          autoComplete="off"
          aria-label="搜索平台或粘贴链接"
          value={search}
          maxLength={2048}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="搜平台名，或粘贴应用、仓库、视频链接"
        />
      </label>
      <h2>{match ? "确认平台" : term ? "搜索结果" : "常用平台"}</h2>
      {kinds.length || imports.length ? (
        <div className="catalog">
          {kinds.map(choice)}
          {imports.map((k) => (
            <button key={k} onClick={() => w.show({ type: "import", platform: k })}>
              <div>
                <b>{platforms[k]}</b>
                <small>仅支持授权导入 · {why[k]}</small>
              </div>
              <Icon name="upload" size={16} />
            </button>
          ))}
        </div>
      ) : (
        <div className="no-source">
          <p>
            {searchingLink
              ? "没认出这个地址。请直接选择平台；普通订阅可以选 RSS。"
              : "没找到这个平台。可以清空搜索，查看全部选项。"}
          </p>
          {searchingLink && term.startsWith("https://") && (
            <button className="text" onClick={() => w.show({ type: "source", platform: "rss", target: term })}>
              按 RSS 地址填写
            </button>
          )}
          <button className="text" onClick={() => setSearch("")}>
            清空搜索
          </button>
        </div>
      )}
      {!term && (
        <>
          <details>
            <summary>按行业扫描 · 可选</summary>
            <p>
              不选行业也能用广域探索。想深入某一行，可以从下面的关键词开始，预览 Hacker News 公开评论后再决定是否跟踪。
            </p>
            <div className="catalog">
              {Object.entries({
                财务对账: "invoice reconciliation",
                电商运营: "inventory spreadsheet",
                创作交付: "video workflow",
                客户服务: "support ticket",
                专业服务: "client onboarding",
                自定义行业: "",
              }).map(([title, target]) => (
                <button key={title} onClick={() => w.show({ type: "source", platform: "hn", target })}>
                  <div>
                    <b>{title}</b>
                    <small>{target || "输入行业或任务的英文关键词"}</small>
                  </div>
                  <Icon name="right" size={16} />
                </button>
              ))}
            </div>
          </details>
          <details>
            <summary>更多平台和自定义订阅</summary>
            <div className="catalog">{connectorKinds.filter((k) => !favorite.includes(k)).map(choice)}</div>
          </details>
          <details>
            <summary>已有 CSV 或 JSON？直接导入</summary>
            <p>只导入已经获准的内容，不会创建自动订阅。</p>
            <div className="catalog">
              {external.map((k) => (
                <button key={k} onClick={() => w.show({ type: "import", platform: k })}>
                  <div>
                    <b>{platforms[k]}</b>
                    <small>{why[k]}</small>
                  </div>
                  <Icon name="upload" size={16} />
                </button>
              ))}
            </div>
          </details>
        </>
      )}
    </section>
  );
}

export function SourceAdd({
  w,
  initial,
  template,
  targetHint,
  broadHint,
  marketHint,
  directionGuard,
}: {
  w: Workspace;
  initial?: string;
  template?: number;
  targetHint?: string;
  broadHint?: boolean;
  marketHint?: boolean;
  directionGuard?:{id:number;version:number};
}) {
  const old = w.d.sources.find((s) => s.id === template);
  const selected = old?.kind ?? initial;
  const [kind, choose] = useState<OnlineKind>(connectorKinds.find((x) => x === selected) ?? "github");
  const seed = info[kind];
  const defaultTarget = (k: OnlineKind) =>
    ["network", "explore", "hnlinks", "producthunt", "linuxdo"].includes(k) ? info[k].target : "";
  const [hours, pickHours] = useState(0);
  const sheet = useRef<HTMLFormElement>(null);
  const [target, setTarget] = useState(old?.target ?? targetHint ?? defaultTarget(kind)),
    [name, setName] = useState(old ? (old.name + " · 副本").slice(0, 80) : "");
  const [query, filter] = useState(
      old?.query ?? (["appstore", "firefox", "wordpress"].includes(kind) ? (seed.query ?? "") : ""),
    ),
    [dns, setDns] = useState(false),
    [authorized, allow] = useState(false);
  const [supply, mode] = useState(old?.supplyOnly ?? (!!marketHint||kind === "html"));
  const [marketContext,setMarketContext]=useState(old?.marketContext??(!!marketHint&&["rss","json"].includes(kind)));
  const [broadIntake,setBroadIntake]=useState(old?.broadIntake??(kind==="rss"&&!!broadHint));
  const [busy, loading] = useState(false),
    [failure, fail] = useState(""),
    [result, display] = useState<Preview>();
  const [guardAlive,setGuardAlive]=useState(!directionGuard);
  const [guardError,setGuardError]=useState("");
  const guardValid=useRef(!directionGuard);
  useEffect(()=>{
    if(!directionGuard)return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined;
    async function check(){
      try{
        await api("discovery/directions/"+directionGuard!.id+"/prefill?version="+directionGuard!.version,undefined,controller.signal);
        if(!controller.signal.aborted){guardValid.current=true;setGuardAlive(true);timer=setTimeout(()=>void check(),10000);}
      }catch(e){
        if(!controller.signal.aborted){guardValid.current=false;setGuardAlive(false);setTarget("");setName("");filter("");display(undefined);setGuardError((e as Error).message);}
      }
    }
    void check();
    return()=>{controller.abort();clearTimeout(timer);};
  },[directionGuard?.id,directionGuard?.version]);

  const preset = info[kind],
    fixed = kind === "network" || kind === "explore" || (kind === "github" && target.includes("#"));
  const web = ["rss", "json", "html"].includes(kind),
    mapping = ["json", "html"].includes(kind);
  const permission = permissionNotice(kind);
  const lockedSupply = kind === "producthunt" || kind === "ytfeed";
  const discovery = kind === "explore" || kind === "network";
  const reviews = ["appstore", "firefox", "wordpress"].includes(kind);
  const reviewFilter = reviews ? /^<=([1-5]):/.exec(query) : null;
  const provider = kind === "redditfeed" ? "reddit" : kind === "ytfeed" ? "youtube" : kind;
  const localX = kind === "x" && !target.trim().startsWith("https://");
  const dnsChoice = web || kind === "reddit" || kind === "youtube" || (kind === "x" && !localX);
  const ready =
    kind === "youtube"
      ? w.d.youtubeConfigured
      : kind === "reddit"
        ? w.d.redditConfigured
        : kind === "html"
          ? w.d.webParser
          : true;
  const identity =
    kind === "explore"
      ? target === "hn"
        ? "Hacker News"
        : "GitHub"
      : web
        ? URL.parse(target)?.hostname
        : kind === "hnlinks"
          ? platformsToFollow[target]
          : target.trim();
  const autoName =
    target.trim() === preset.target && query.trim() === (preset.query ?? "")
      ? preset.name
      : (label(kind) + (identity ? " · " + identity : "")).slice(0, 80);
  const payload = {
    kind,
    name: name.trim() || autoName,
    target: target.trim(),
    query: fixed ? "" : query.trim(),
    supplyOnly: !discovery && (lockedSupply || supply),
    broadIntake:kind==="rss"&&broadIntake&&!marketContext&&!supply&&!query.trim(),
    marketContext:marketContext&&["rss","json"].includes(kind),
    directionGuard,
    authorized: !!permission && authorized,
    allowPublicDns: dnsChoice && dns,
  };
  const duplicate = target.trim() ? existingSource(w.d.sources, kind, payload.target, payload.query) : undefined;
  const canRead =
    guardAlive && ready && !!payload.target && (!permission || authorized) && (!mapping || kind !== "html" || !!payload.query);
  const clear = () => {
    pickHours(0);
    display(undefined);
    fail("");
  };
  const example = () => {
    clear();
    allow(false);
    setDns(false);
    setName("");
    setTarget(preset.target);
    filter(preset.query ?? "");
    mode(marketContext||mapping || kind === "producthunt");
    setBroadIntake(false);
  };
  const change = (next: OnlineKind, focus?: string) => {
    const sample = info[next];
    choose(next);
    setTarget(focus ?? defaultTarget(next));
    setName("");
    filter(["appstore", "firefox", "wordpress"].includes(next) ? (sample.query ?? "") : "");
    setDns(false);
    allow(false);
    mode(next === "html");
    setBroadIntake(false);setMarketContext(false);
    clear();
  };
  const alternative =
    provider in platformsToFollow ? (
      <button type="button" className="text" disabled={busy} onClick={() => change("hnlinks", provider)}>
        免密钥查看引用 {platformsToFollow[provider]} 的外部讨论 <Icon name="right" size={14} />
      </button>
    ) : null;
  async function checkGuardAfterFailure(){
    if(!directionGuard)return;
    try{await api("discovery/directions/"+directionGuard.id+"/prefill?version="+directionGuard.version);}
    catch(e){
      guardValid.current=false;setGuardAlive(false);setTarget("");setName("");filter("");display(undefined);setGuardError((e as Error).message);
    }
  }
  const preview = async () => {
    clear();
    loading(true);
    try {
      const preview=await api<Preview>("sources/preview",payload);
      if(guardValid.current)display(preview);
    } catch (e) {
      await checkGuardAfterFailure();
      fail((e as Error).message);
    } finally {
      loading(false);
    }
  };
  useEffect(() => {
    sheet.current?.closest("dialog")?.scrollTo({ top: 0 });
  }, [kind, result]);

  async function save(start: boolean) {
    if (!canRead || busy || duplicate || (start && (!result || w.d.workerOk === false))) return;
    loading(true);
    fail("");
    let id: number;
    try {
      ({ id } = await api<{ id: number }>("sources", { ...payload, intervalHours: start ? hours : 0 }));
    } catch (e) {
      await checkGuardAfterFailure();
      fail((e as Error).message + " 如已保存，请返回我的信源核对。");
      loading(false);
      return;
    }
    let message = "已添加「" + payload.name + "」，暂未采集，默认手动更新。";
    if (start) {
      try {
        await api("sources/" + id, { action: "sync",directionGuard });
        message = payload.marketContext?"已添加，正在采集。完成后可到发现中心查看背景。":"已添加，正在采集。完成后可到证据池查看。";
      } catch {
        message = "已添加，尚未确认采集状态。请查看这个信源，不必重复添加。";
      }
    }
    if (!sheet.current) {
      w.toast(message);
      return;
    }
    await w.done(message);
    w.go("sources", "id:" + id);
  }
  return (
    <Modal title={result ? "确认添加 · " + label(kind) : "添加 · " + label(kind)} close={() => w.show(null)}>
      <form
        ref={sheet}
        className="form source-form"
        key={kind}
        onSubmit={(e) => {
          e.preventDefault();
          if (canRead && !busy && !duplicate) void (result ? save(true) : preview());
        }}
      >
        {directionGuard&&<div className="callout"><p>这是待验证方向的可编辑 HN 草稿。只有你点击预览/添加后才检查与读取；不会自动发出请求。原依据变化则需重新打开草稿。</p>
          {guardError&&<p role="alert" className="error">{guardError}</p>}</div>}
        {!ready ? (
          <section className="callout">
            <b>
              {kind === "youtube"
                ? "视频和频道评论需要独立 API 密钥"
                : kind === "reddit"
                  ? w.d.redditIssue
                    ? "Reddit 应用文件需要检查"
                    : "Reddit API 需要获批应用"
                  : "本机尚未安装 Scrapling"}
            </b>
            {kind === "html" ? (
              <p>按本机手册安装静态解析依赖，再重启雷达。</p>
            ) : (
              <>
                <p>
                  {kind === "youtube"
                    ? "支持指定视频和频道的评论与回复。将获准的免费配额密钥存入专用目录的 youtube.key 后重启。频道发布订阅不需要密钥。"
                    : "将具有免费读取许可的应用配置存入专用目录的 reddit.json 后重启。已有官方订阅读取许可，也可选择 Atom。"}
                </p>
                <small>.data/opportunity-radar/runtime/ · 仅文件所有者可读写，不要粘贴到表单。</small>
                <div className="line source-actions">
                  <button
                    className="btn"
                    type="button"
                    onClick={() => change(kind === "youtube" ? "ytfeed" : "redditfeed")}
                  >
                    {kind === "youtube" ? "看频道发布" : "配置获准订阅"}
                  </button>
                  <button type="button" className="text" onClick={() => w.show({ type: "import", platform: kind })}>
                    导入已获准评论
                  </button>
                </div>
                {alternative}
              </>
            )}
          </section>
        ) : (
          <>
            {!result ? (
              <>
                <div className="line">
                  <small className="grow">
                    {preset.hint}
                    {discovery && " 开启定期更新后，发现新任务时每批最多自动补查 1 项，仅用通用词查询 HN 和 GitHub。"}
                  </small>
                  {kind !== "producthunt" && (
                    <button type="button" className="text" onClick={example} disabled={busy}>
                      使用示例
                    </button>
                  )}
                </div>
                <label>
                  {preset.label} *
                  {kind === "network" ? (
                    <input value="自动轮换公开社区" readOnly />
                  ) : kind === "hnlinks" || kind === "explore" ? (
                    <select
                      disabled={busy}
                      value={target}
                      onChange={(e) => {
                        const next = e.target.value;
                        if (name === "引用 " + platformsToFollow[target] + " 的讨论")
                          setName("引用 " + platformsToFollow[next] + " 的讨论");
                        setTarget(next);
                        clear();
                      }}
                    >
                      {Object.entries(
                        kind === "explore"
                          ? { hn: "Hacker News · 公开评论", github: "GitHub · 跨仓库公开工单" }
                          : platformsToFollow,
                      ).map(([key, p]) => (
                        <option value={key} key={key}>
                          {p}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      value={target}
                      required
                      disabled={busy}
                      maxLength={2048}
                      placeholder={preset.target}
                      onChange={(e) => {
                        const value = targetFromLink(kind, e.target.value);
                        if (value !== preset.target && name === preset.name) setName("");
                        setTarget(value);
                        allow(false);
                        setDns(false);
                        clear();
                      }}
                    />
                  )}
                  {(kind === "reddit" || kind === "redditfeed") && (
                    <small>
                      例：r/SaaS/new（新帖）、r/SaaS/hot、r/SaaS/comments（最新回复）、r/SaaS/comments/帖子ID。
                    </small>
                  )}
                  {kind === "x" && (
                    <small>
                      文件放在 .data/opportunity-radar/runtime/x-inbox/，或使用无凭据的 .json 链接。X v2 data
                      数组需包含字符串 id、conversation_id、text，每页最多 100 条、1 MB。
                    </small>
                  )}
                </label>

                {["rss","json"].includes(kind)&&<label className="check confirm">
                  <input type="checkbox" checked={marketContext} disabled={busy} onChange={e=>{setMarketContext(e.target.checked);if(e.target.checked){mode(true);setBroadIntake(false);}clear();}}/>
                  <span>市场背景（供给锁定）：政策、新闻、榜单、产品发布等单独保存，绝不计入需求证据、付款或自动研究。</span>
                </label>}
                {kind==="rss"&&!marketContext && <label className="check">
                  <input type="checkbox" checked={broadIntake} disabled={busy} onChange={e=>{setBroadIntake(e.target.checked);if(e.target.checked){filter("");mode(false);}clear();}}/>
                  <span>整流发现：不设关键词，浏览此公开订阅当前窗口的全部原始条目（不代表已核需求）。只限获准的非供给 RSS。</span>
                </label>}
                {alternative && ["x", "redditfeed"].includes(kind) && alternative}
                {reviews && (
                  <label>
                    评价星级
                    <select
                      disabled={busy}
                      value={reviewFilter?.[1] ?? ""}
                      onChange={(e) => {
                        const limit = e.target.value;
                        filter((limit ? "<=" + limit + ":" : "") + query.slice(reviewFilter?.[0].length ?? 0));
                        clear();
                      }}
                    >
                      <option value="">全部星级</option>
                      <option value="1">只看一星</option>
                      <option value="2">一至二星</option>
                      <option value="3">一至三星</option>
                      <option value="4">一至四星</option>
                      {reviewFilter?.[1] === "5" && <option value="5">一至五星</option>}
                    </select>
                  </label>
                )}

                {mapping && (
                  <label>
                    {kind === "html" ? "CSS 字段映射 *" : "JSON 字段映射（可选）"}
                    <textarea
                      className="code"
                      maxLength={1500}
                      rows={4}
                      disabled={busy}
                      required={kind === "html"}
                      placeholder={preset.query}
                      value={query}
                      onChange={(e) => {
                        filter(e.target.value);
                        clear();
                      }}
                    />
                    <small>
                      {kind === "html"
                        ? "item、title、url 必填；单品页用 url: @page。"
                        : "支持 items、id、title、url、text、date、thread。"}
                      支持 price、updated 和 keyword。原文地址必须同源。
                    </small>
                  </label>
                )}
                <details className="source-options">
                  <summary>更多设置 · 名称、筛选和读取方式</summary>
                  <div className="form">
                    <label>
                      信源名称（自动填写）
                      <input
                        placeholder={autoName}
                        value={name}
                        disabled={busy}
                        onChange={(e) => setName(e.target.value)}
                        maxLength={80}
                      />
                    </label>
                    {!mapping && !fixed && !broadIntake && (
                      <label>
                        {kind === "github" ? "工单关键词" : "本地再筛选"}（可选）
                        <input
                          placeholder={kind === "github" ? "batch" : "包含该词的条目"}
                          value={query.slice(reviewFilter?.[0].length ?? 0)}
                          maxLength={reviews ? 96 : 100}
                          disabled={busy}
                          onChange={(e) => {
                            filter((reviewFilter?.[0] ?? "") + e.target.value);
                            clear();
                          }}
                        />
                      </label>
                    )}
                    {!discovery && (
                      <label className="check">
                        <input
                          type="checkbox"
                          disabled={busy || lockedSupply || marketContext}
                          checked={supply || lockedSupply || marketContext}
                          onChange={(e) => {mode(e.target.checked);if(e.target.checked)setBroadIntake(false);clear();}}
                        />
                        仅跟踪供给与变化，不判断为买家
                      </label>
                    )}
                    {dnsChoice && (
                      <label className="check">
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={dns}
                          onChange={(e) => {
                            setDns(e.target.checked);
                            clear();
                          }}
                        />
                        <span>若系统仅返回测试网段，允许向 dns.google 查询公开域名，不发送路径和凭据</span>
                      </label>
                    )}
                  </div>
                </details>
                {permission && (
                  <label className="check confirm">
                    <input
                      type="checkbox"
                      checked={authorized}
                      required
                      disabled={busy}
                      onChange={(e) => {
                        allow(e.target.checked);
                        clear();
                      }}
                    />
                    <span>{permission}</span>
                  </label>
                )}

                {duplicate && (
                  <div className="callout" role="status">
                    <b>{duplicate.archived ? "这条信源已归档" : "这条信源已添加"}</b>
                    <p>
                      {duplicate.name} · 已收录 {duplicate.total} 条。可修改目标或筛选词来添加不同的内容。
                    </p>
                    <button type="button" className="text" onClick={() => w.go("sources", "id:" + duplicate.id)}>
                      {duplicate.archived ? "去恢复信源" : "查看已有信源"} <Icon name="right" size={14} />
                    </button>
                  </div>
                )}
                {!duplicate && (
                  <small>
                    {kind === "reddit" || kind === "youtube"
                      ? "预览占用免费请求额度，不保存内容。"
                      : "预览不会添加信源，也不会保存反馈。"}
                  </small>
                )}
              </>
            ) : (
              <>
                <div className="line">
                  <b className="grow">{payload.name}</b>
                  <button type="button" className="text" disabled={busy} onClick={clear}>
                    修改内容
                  </button>
                </div>
                <section className="source-preview" aria-live="polite" tabIndex={0}>
                  <b>
                    本页 {result.total} 条{result.total > 5 ? " · 预览前 5 条" : ""}
                    {result.more ? " · 还有后续请求" : ""}
                  </b>
                  {result.note && <p>{result.note}</p>}
                  {!result.total && kind !== "network" && <p className="muted">当前页无匹配项，可尝试放宽筛选条件。</p>}
                  {result.items.map((row, i) => (
                    <div key={i}>
                      <strong>{row.title}</strong>
                      <p>{row.text}</p>
                      <div className="preview-links">
                        <small>
                          {row.date ? local(row.date) : row.updated ? "更新 " + local(row.updated) : "日期待核"}
                        </small>
                        <a href={row.url} target="_blank" rel="noreferrer">
                          {kind === "appstore" ? "评价区" : "查看原文"} <Icon name="link" size={13} />
                        </a>
                        {row.mentionedUrls?.map((link) => (
                          <a key={link} href={link} target="_blank" rel="noreferrer">
                            引用 · {new URL(link).hostname.replace(/^www\./, "")}
                          </a>
                        ))}
                        {kind === "ytfeed" && w.d.youtubeConfigured && (
                          <button
                            type="button"
                            className="text"
                            onClick={() => change("youtube", new URL(row.url).searchParams.get("v") ?? undefined)}
                          >
                            看视频评论
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </section>

                <label>
                  添加后如何更新？
                  <select value={hours} disabled={busy} onChange={(e) => pickHours(Number(e.target.value))}>
                    {intervals.map((h) => (
                      <option key={h} value={h}>
                        {h ? frequency(h) + "自动更新" : "只采集一次，以后手动更新"}
                      </option>
                    ))}
                  </select>
                </label>
                <small>
                  {hours
                    ? "立即采集一次，以后" + frequency(hours) + "更新，直到你暂停。此信源不受已有试跑截止时间限制。"
                    : marketContext?"添加后采集一次，结果进入发现中心市场背景，不启动模型或加入机会库。":"添加后采集一次，结果进入证据池。不会自动加入机会库。"}
                </small>
              </>
            )}
            {failure && (
              <p role="alert" className="error">
                {failure}
              </p>
            )}
            {!duplicate && (
              <footer>
                <button type="button" className="text" disabled={busy || !canRead} onClick={() => void save(false)}>
                  只添加，暂不采集
                </button>
                <span className="spacer" />
                <button
                  className="btn primary"
                  type="submit"
                  disabled={busy || !canRead || (!!result && w.d.workerOk === false)}
                >
                  {busy
                    ? "处理中…"
                    : result
                      ? hours
                        ? "添加并启用更新"
                        : "添加并采集一次"
                      : localX
                        ? "预览文件"
                        : "预览内容"}
                </button>
              </footer>
            )}
            {w.d.workerOk === false && result && (
              <p role="alert" className="error">
                采集器离线，现在只能保存信源。
              </p>
            )}
          </>
        )}
      </form>
    </Modal>
  );
}

function Feed({ w, s, selected }: { w: Workspace; s: Source; selected: boolean }) {
  const row = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (selected && row.current) {
      row.current.open = true;
      row.current.scrollIntoView({ block: "center" });
      row.current.querySelector("summary")?.focus({ preventScroll: true });
    }
  }, [selected]);
  const [saving, busy] = useState(false),
    [error, fail] = useState("");
  const [reset, ask] = useState(false);
  const [purpose,setPurpose]=useState(false);
  const [consent, allow] = useState(false);
  const trial = !!s.trialEndsAt && Date.parse(s.trialEndsAt) > Date.parse(w.d.generatedAt);
  const active = s.state === "running" || s.state === "queued";
  const cooldown = !!s.blockedUntil && Date.parse(s.blockedUntil) > Date.now();
  const purposeEligible=s.kind==="rss"&&!s.query&&!s.supplyOnly&&!s.archived&&!s.quarantined&&!s.needsApproval&&s.state!=="blocked";
  async function confirmPurpose(){
    busy(true);fail("");
    try{
      await api("sources/"+s.id+"/purpose",{broadIntake:!s.broadIntake,expected:!!s.broadIntake});
      setPurpose(false);
      await w.done("已调整信源用途，原频率、历史和权限不变，未启动采集");
    }catch(e){fail((e as Error).message);}
    finally{busy(false);}
  }

  async function act(action: "sync" | "pause" | "configure" | "reset" | "archive" | "restore", hours?: number) {
    busy(true);
    fail("");
    try {
      await api("sources/" + s.id, {
        action,
        intervalHours: hours,
        authorized: action === "sync" && s.needsApproval && consent,
      });
      await w.done(
        {
          sync: "已加入本机采集队列",
          pause: "已暂停，保留进度",
          configure: "频率已更新",
          archive: "已归档，保留原有证据",
          restore: "已恢复，请手动启用",
          reset: "已重置进度，下次采集计为历史基线",
        }[action],
      );
      ask(false);
    } catch (err) {
      fail((err as Error).message);
    } finally {
      busy(false);
    }
  }
  return (
    <details ref={row} className="source-item">
      <summary>
        <span aria-hidden="true" className={"site-tag " + s.kind}>
          {s.kind === "manual" ? "M" : info[s.kind]?.badge}
        </span>
        <span className="grow">
          <b>{s.name}</b>
          <small>
            {s.kind === "manual" ? "本机" : label(s.kind)}
            {trial && s.enabled ? " · 试跑中" : isScheduled(s) ? " · " + frequency(s.intervalHours) : ""}
          </small>
        </span>
        <span className="source-total">{s.total} {s.marketContext?"条背景":"条"}</span>
        <span className={"chip " + s.state}>{stateLabel(s)}</span>
        <Icon name="right" size={16} />
      </summary>
      <div className="feed">
        <div className="feed-stats">
          {[
            [s.marketContext?"背景观察":"收录", s.total],
            ["新增 / 变更", s.lastNew + " / " + s.lastChanged],
            ["今日请求", s.requests + " / " + s.requestLimit],
            ["上次完整同步", local(s.lastSuccess)],
          ].map(([k, n]) => (
            <div key={k}>
              <small>{k}</small>
              <strong>{n}</strong>
            </div>
          ))}
        </div>
        <p className={s.quarantined || s.state === "error" ? "error" : "muted"}>
          {s.trialEndsAt && s.state === "ok" && s.message === "已完成"
            ? "同步正常"
            : s.message || "准备就绪，首次采集建立历史基线。"}
          {s.marketContext?" · 市场背景（不计需求）":s.supplyOnly ? " · 供给监测" : ""}
          {s.broadIntake ? " · 整流发现" : ""}
          {s.trialEndsAt ? " · 已完成 " + (s.trialRuns ?? 0) + " 轮" : ""}
          {cooldown ? " · 可重试时间 " + local(s.blockedUntil) : s.nextAt ? " · 下次 " + local(s.nextAt) : ""}
        </p>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {purposeEligible&&<section className="callout">
          <div className="line"><small className="grow">当前用途：{s.broadIntake?"整流发现（无关键词）":"精准追踪（无关键词 RSS）"}</small>
            <button type="button" className="text" disabled={saving||active} onClick={()=>setPurpose(!purpose)}>{s.broadIntake?"改回精准追踪":"设为整流发现"}</button></div>
          {purpose&&<><p>仅改变信源的归组与浏览用途，保留原编号、网址、许可、全部历史、启用状态与采集频率。不触发采集或重新核实旧条目。一般新闻、榜单和发布应保留供给/背景口径。</p>
            <div className="line"><button className="btn" disabled={saving} onClick={()=>setPurpose(false)}>取消</button><button className="btn primary" disabled={saving||active} onClick={()=>void confirmPurpose()}>确认调整用途</button></div></>}
        </section>}
        {s.needsApproval && !s.archived && (
          <label className="check confirm">
            <input type="checkbox" checked={consent} onChange={(e) => allow(e.target.checked)} />
            <span>{permissionNotice(s.kind)}</span>
          </label>
        )}
        <div className="line">
          {!s.archived && (
            <select
              value={trial ? "trial" : s.intervalHours}
              disabled={active || saving}
              aria-label={s.name + "采集频率"}
              onChange={(e) => void act("configure", Number(e.target.value))}
            >
              {trial && (
                <option value="trial" disabled>
                  试跑 · 每 6 小时
                </option>
              )}
              {intervals.map((h) => (
                <option key={h} value={h}>
                  {frequency(h)}
                </option>
              ))}
            </select>
          )}
          {(s.kind === "explore" || s.kind === "network") && (
            <small>改为定期更新后，新任务可触发匿名补查，每批最多 1 项。</small>
          )}
          {s.total > 0 && !s.quarantined && (
            <button className="text" onClick={() => s.marketContext?w.go("discovery","context:"+s.id):w.go("pool", "source:" + s.id)}>
              {s.marketContext?"查看背景":"查看反馈"}
            </button>
          )}
          <span className="spacer" />
          {s.archived ? (
            <button className="btn" onClick={() => void act("restore")} disabled={saving}>
              恢复信源
            </button>
          ) : (
            <>
              {s.enabled && (
                <button className="btn" onClick={() => void act("pause")} disabled={saving || s.state === "running"}>
                  暂停
                </button>
              )}
              <button
                className="btn primary"
                disabled={saving || active || cooldown || w.d.workerOk === false || (s.needsApproval && !consent)}
                onClick={() => void act("sync")}
              >
                <Icon name="refresh" size={15} />
                {active
                  ? "采集中"
                  : !s.enabled && s.intervalHours
                    ? "启用并采集"
                    : s.checkpoint
                      ? "继续采集"
                      : s.intervalHours
                        ? "立即更新"
                        : "采集一次"}
              </button>
            </>
          )}
        </div>
        {!s.archived && (
          <details>
            <summary>配置与恢复</summary>
            <small>
              目标：{s.target}　筛选：{s.query || "不限"}　公开 DNS：{s.allowPublicDns ? "已允许" : "按平台默认"}
            </small>
            <div className="line">
              <button className="text" onClick={() => w.show({ type: "source", template: s.id })}>
                复制配置
              </button>
              <button disabled={active || saving} className="text" onClick={() => void act("archive")}>
                归档并停止
              </button>
              <button disabled={active || saving} className="text" onClick={() => ask(!reset)}>
                重置进度
              </button>
            </div>
            {reset && (
              <div className="callout">
                <p>清空采集位置，保留已收录的证据。下次需手动从头读取，可能消耗更多公开接口配额。</p>
                <button className="text" disabled={saving} onClick={() => void act("reset")}>
                  确认重置
                </button>
              </div>
            )}
          </details>
        )}
      </div>
    </details>
  );
}

const groups = [
  { key: "broad", name: "广域发现", icon: "radar", purpose: "跨行业寻找新需求" },
  { key: "targeted", name: "精准追踪", icon: "search", purpose: "跟进指定产品和社区的反馈" },
  { key: "supply", name: "竞品监控", icon: "compare", purpose: "观察替代方案、更新与价格" },
] as const;
type Group = (typeof groups)[number];
const needsCheck = (s: Source) =>
  s.quarantined || s.needsApproval || ["blocked", "limited", "partial", "error"].includes(s.state);

function SourceGroup({ w, group, feeds, id }: { w: Workspace; group: Group; feeds: Source[]; id: number }) {
  const [open, expand] = useState(feeds.some((s) => s.id === id));
  const [review, setReview] = useState<{ action: "start" | "pause"; entries: Source[] } | null>(null);
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const scheduled = feeds.filter(isScheduled);
  const available = feeds.filter((s) => canSchedule(s) && !isScheduled(s));
  const issues = feeds.filter(needsCheck).length;
  const collecting = feeds.some((s) => s.state === "queued" || s.state === "running");
  const next = feeds.flatMap((s) => (s.enabled && s.nextAt ? [s.nextAt] : [])).sort()[0];
  const ids = new Set(feeds.map((s) => s.id));
  const backgroundTotal=feeds.filter(s=>s.marketContext).reduce((n,s)=>n+s.total,0);
  const total = w.d.evidence.filter(
    (e) => !e.withdrawn && (e.sourceIds ?? [e.sourceId]).some((n) => ids.has(n)),
  ).length;
  const interval = frequency(scheduleHours[group.key]);
  const starting = review?.action === "start";
  function close() {
    if (busy) return;
    setReview(null);
    fail("");
  }
  async function apply() {
    if (busy || !review || error) return;
    wait(true);
    try {
      const { count } = await api<{ count: number }>("schedule", {
        group: group.key,
        action: review.action,
        ids: review.entries.map((s) => s.id),
      });
      await w.done(count + " 个信源已" + (starting ? "开启定时采集" : "暂停"));
      setReview(null);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <section className="panel source-list feed-group">
      <button type="button" className="feed-group-head" aria-expanded={open} onClick={() => expand(!open)}>
        <span className="feed-symbol">
          <Icon name={group.icon} size={23} />
        </span>
        <span className="feed-group-title">
          <strong>{group.name}</strong>
          {issues > 0 && <span className="chip partial">{issues} 项待处理</span>}
          <small>{group.purpose}</small>
        </span>
        <span className="feed-group-stats">
          <span>
            <small>已定时 / 总数</small>
            <b className={scheduled.length ? "good" : ""}>
              {scheduled.length} / {feeds.length}
            </b>
          </span>
          <span>
            <small>证据去重收录</small>
            <b>{total} 条</b>{backgroundTotal>0&&<small>背景观察 {backgroundTotal} 条（来源合计）</small>}
          </span>
          <span>
            <small>下次采集</small>
            <b>{w.d.workerOk === false ? "后台离线" : next ? local(next) : collecting ? "本轮进行中" : "未安排"}</b>
          </span>
        </span>
        <Icon name="right" />
      </button>
      {open && (
        <>
          <div className="line group-actions">
            <small className="grow">
              {available.length
                ? "本组默认" + interval + "更新一次"
                : feeds.length
                  ? "点开信源可单独调整"
                  : "尚未添加信源"}
            </small>
            {scheduled.length > 0 && (
              <button className="text" onClick={() => setReview({ action: "pause", entries: scheduled })}>
                暂停定时 · {scheduled.length}
              </button>
            )}
            {available.length > 0 && (
              <button
                className="btn"
                disabled={w.d.workerOk === false}
                onClick={() => setReview({ action: "start", entries: available })}
              >
                开启定时 · {available.length}
              </button>
            )}
          </div>
          {feeds.map((s) => (
            <Feed key={s.id} s={s} w={w} selected={s.id === id} />
          ))}
        </>
      )}
      {review && (
        <Modal title={group.name + (starting ? " · 开启定时采集" : " · 暂停定时采集")} close={close}>
          <p>
            {starting
              ? "以下 " +
                review.entries.length +
                " 个信源将立即采集，以后" +
                interval +
                "更新一次，直到你暂停。遇到限流会等待冷却。其他信源不变。"
              : "以下 " +
                review.entries.length +
                " 个信源将停止定时更新。保留已收录的资料和进度，已发出的请求无法撤回。"}
          </p>
          {starting && (
            <p className="muted">
              采集会按信源配置向相应平台发送请求和检索词。
              {group.key === "broad" && "已有行为/问答探索发现新方向时，仍可能按原规则向 GitHub 和 Hacker News 补查通用任务词；整流 RSS 仅按原订阅读取。"}
              {review.entries.every(s=>s.marketContext)?"仅市场背景，采集不会启动需求初筛、模型研究或调查。":w.d.business?.ai?.provider === "openai" ? (
                <>
                  自动分析会将脱敏短摘发送至 <code>{w.d.business.ai.baseUrl}</code>，可能产生 API 费用。
                </>
              ) : (
                "AI 默认在本机免费分析。"
              )}
            </p>
          )}
          <ul className="schedule-feeds" aria-label="本次调整的信源" tabIndex={0}>
            {review.entries.map((s) => (
              <li key={s.id}>
                {s.name}
                <small>{starting ? platforms[s.kind] : frequency(s.intervalHours)}</small>
              </li>
            ))}
          </ul>
          {error && (
            <p className="error" role="alert">
              {error} 请关闭并刷新核对，不会自动重发。
            </p>
          )}
          <div className="line">
            <span className="spacer" />
            <button className="btn" disabled={busy} onClick={close}>
              {error ? "关闭" : "取消"}
            </button>
            {!error && (
              <button
                className="btn primary"
                disabled={busy || (starting && w.d.workerOk === false)}
                onClick={() => void apply()}
              >
                {busy ? "处理中…" : starting ? "确认开启" : "确认暂停"}
              </button>
            )}
          </div>
        </Modal>
      )}
    </section>
  );
}

function qualityRate(numerator: number, denominator: number, rate: number | null) {
  return rate == null ? `${numerator}/${denominator} · 未知` : `${numerator}/${denominator} · ${(rate * 100).toFixed(1)}%`;
}

function SourceQualityView({ w }: { w: Workspace }) {
  const [days, setDays] = useState<7 | 30>(7);
  const p = w.d.sourceQuality?.periods.find((x) => x.days === days);
  if (!p) return <Empty title="暂无信源质量记录">升级后才记录完整批次结局；历史失败情况未知。</Empty>;
  const feeds = new Map(w.d.sources.map((s) => [s.id, s]));
  return (
    <section className="panel quality-panel">
      <div className="line quality-title">
        <h2>信源质量 · 只读复盘</h2>
        <Segment active={String(days)} items={{ 7: "近 7 天", 30: "近 30 天" }} onChange={(v) => setDays(v === "30" ? 30 : 7)} />
      </div>
      <p className="tip">北京时间 {local(p.start)} 至 {local(p.end)}（含今天至当前时刻）。来源范围和建议不自动改变采集周期。市场背景另看发现中心，不参与需求质量评分。</p>
      <div className="line quality-summary">
        <div><b>{p.uniqueEvidence}</b><small>本期已知日期的关联证据（跨源按库内证据 ID 去重）</small></div>
        <div><b>{p.uniqueFirstCollected}</b><small>其中可归属首收录（含历史回灌）</small></div>
      </div>
      <p className="tip">批次率只用新日志中的已结束批次；旧成功活动仅有下限，历史失败和原定采集次数未知。请求是预留次数，不是已发请求或费用。证据按该订阅当前关联建立时间，旧关联日期未知；当前修订的人工确认不等于历史时点的评价。跨源重叠不能相加当作独立买家。</p>
      {p.sources.length ? (
        <div className="quality-table-wrap">
          <table className="quality-table">
            <thead><tr><th scope="col">信源</th><th scope="col">实际采集批次</th><th scope="col">请求预留</th><th scope="col">本期关联证据</th><th scope="col">人工核实与价值</th><th scope="col">复盘建议</th></tr></thead>
            <tbody>{p.sources.map((s) => {
              const f = feeds.get(s.sourceId);
              const e = s.evidence;
              if (!f) return null;
              return (
                <tr key={s.sourceId}>
                  <th scope="row">{f.name}<small>{f.archived ? "已归档" : f.quarantined ? "已隔离" : f.needsApproval ? "待授权" : stateLabel(f)}</small></th>
                  <td>
                    <strong>{qualityRate(s.complete, s.finishedRuns, s.completeRate)} 完整</strong>
                    <small>已记录 {s.loggedRuns} 批 · {s.recordedDays}/{days} 天有观察</small>
                    <small>部分 {s.partial} · 失败 {s.error} · 受阻 {s.blocked} · 限额 {s.limited} · 中断 {s.interrupted} · 在途 {s.running}</small>
                    <small>{s.fullWindowTracked ? "批次日志始于窗口前（不代表连续覆盖）" : "历史总批次未知"}{s.trackedFrom ? " · 起记 " + local(s.trackedFrom) : ""}</small>
                    <small>旧成功活动 {s.legacyComplete}（非总批次）</small>
                  </td>
                  <td>
                    <strong>{s.requestReservations} 次记录</strong>
                    <small>确认未发 {s.notSent} · 保留/中断 {s.uncertainRequests}</small>
                    <small>实发及费用未核</small>
                  </td>
                  <td>{e ? <>
                    <strong>{e.observed} 条去重关联</strong>
                    <small>首收录 {e.firstCollected}：净新 {e.fresh} · 回灌 {e.historical} · 原文时间待核 {e.firstTimeUnknown}</small>
                    <small>其他首收录重叠 {e.overlap} · 首收录归属未知 {e.unknownFirstSource}</small>
                    <small>旧关联时间未知 {e.undatedAssociations}（不纳入本期）</small>
                  </> : "权限不足 · 未纳入"}</td>
                  <td>{e ? <>
                    <strong>当前已确认（本期关联） {qualityRate(e.reviewed, e.observed, e.reviewRate)}</strong>
                    <small>已确认可区分痛点 {qualityRate(e.pain, e.reviewed, e.painRate)} · {e.authors} 个作者标识 / {e.threads} 个讨论</small>
                    <small>同一已保存卡片有不同标识/讨论的第二例候选 {e.secondCase}/{e.pain}{e.pain ? " 条" : " · 未知"}</small>
                    <small>愿付/询价 E2 {e.intent} · 自述已有支出 E3 {e.priorSpend} · 本方案试点付款 E4 {e.pilotPaid} · 已核反例 {e.counter}{e.reviewed ? "" : "（未人工确认）"}</small>
                  </> : "未知"}</td>
                  <td>{s.suggestion}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      ) : <Empty title="还没有可采集信源">手工导入不计作采集覆盖。</Empty>}
      <p className="tip">E2 只是付款意愿；E3 是同任务实际支出自述，E4 是本方案付款，经人工核实并绑定原机会才计入。第二例候选要求同卡片的不同作者标识、讨论、链接和正文；可来自既有已核证据，跨平台是不是同一个人仍未知。未核标签、成本和人工时间不推算。</p>
    </section>
  );
}

export function Sources({ w, initial }: { w: Workspace; initial: string }) {
  const trial = trialStats(w.d);
  const id = initial.startsWith("id:") ? Number(initial.slice(3)) : 0;
  const [mode, set] = useState(w.d.sources.find((s) => s.id === id)?.archived ? "archive" : "active");
  const [issuesOnly, toggle] = useState(false);
  const all = w.d.sources.filter((s) => s.kind !== "manual");
  const failed = all.filter((s) => !s.archived && needsCheck(s));
  const grouped = mode === "active" && (!issuesOnly || !failed.length);
  const feeds = all
    .filter(
      (s) =>
        Boolean(s.archived) === (mode === "archive") &&
        (mode !== "active" || !issuesOnly || !failed.length || needsCheck(s)),
    )
    .sort((a, b) => Number(!!needsCheck(b)) - Number(!!needsCheck(a)));
  return (
    <>
      <div className="line section-title">
        <Segment
          active={mode}
          items={{ active: "我的信源", archive: "已归档", quality: "信源质量" }}
          onChange={(v) => {
            set(v);
            toggle(false);
          }}
        />
        <span className="spacer" />
        {mode === "active" && failed.length > 0 && (
          <button className="text" aria-pressed={issuesOnly} onClick={() => toggle(!issuesOnly)}>
            {issuesOnly ? "查看所有来源" : "只看异常 · " + failed.length}
          </button>
        )}
      </div>
      {mode === "quality" ? <SourceQualityView w={w} /> : <>
      {mode==="active"&&<DiscoveryDirectory w={w} details/>}
      {mode === "active" && trial && !trial.ended && (
        <section className="trial-panel panel">
          <div>
            <h2>48 小时试跑</h2>
            <p>每 6 小时更新，{local(trial.end)} 自动停止（北京时间）。</p>
          </div>
          <div className="trial-numbers">
            <span>
              <b>
                {trial.completed}/{trial.count}
              </b>
              完成首轮
            </span>
            <span>
              <b>{trial.repeated}</b>已复采
            </span>
            <span>
              <b>{trial.seen}</b>去重收录
            </span>
            <span>
              <b>{trial.followups.size}</b>复采新增
            </span>
          </div>
          <progress aria-label="试跑已过时间" value={trial.progress} max={1} />
          <button className="text" onClick={() => w.go("pool", "trial")}>
            只看首轮之后收到的反馈 <Icon name="right" size={15} />
          </button>
        </section>
      )}
      {grouped && feeds.length > 0 ? (
        groups.map((group) => (
          <SourceGroup
            key={group.key}
            w={w}
            group={group}
            feeds={feeds.filter((s) => sourceGroup(s) === group.key)}
            id={id}
          />
        ))
      ) : (
        <div className={feeds.length ? "panel source-list" : ""}>
          {feeds.map((s) => (
            <Feed key={s.id} s={s} w={w} selected={s.id === id} />
          ))}
        </div>
      )}
      {!feeds.length && (
        <Empty title={mode === "active" ? "还没有信源" : "暂无归档"}>
          {mode === "active" && (
            <button className="btn" onClick={() => w.show({ type: "source" })}>
              添加首个信源
            </button>
          )}
        </Empty>
      )}
      <p className="tip">
        <Icon name="info" size={17} />
        {mode === "active"
          ? "组内按原文去重，时间为北京时间。服务关闭或电脑休眠时不会采集。更改频率会退出试跑。"
          : "归档不会删除已收录的内容。"}
      </p>
      {mode === "active" && trial?.ended && (
        <button className="text" onClick={() => w.go("pool", "trial")}>
          48 小时试跑已结束 · 查看复采记录 <Icon name="right" size={14} />
        </button>
      )}
      </>}
    </>
  );
}
