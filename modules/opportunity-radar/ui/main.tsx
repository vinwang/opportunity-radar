import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { beijingDate, beijingTime, beijingWeekday } from "@aihot/contracts/time";
import type { Dashboard } from "../types.ts";
import {
  api,
  Icon,
  pages,
  sessionKey,
  Submit,
  TopicAction,
  type Overlay,
  type Page,
  type Workspace,
} from "./shared.tsx";
import { CardEdit, CardList, CardView } from "./cards.tsx";
import { Pool, Review, EvidenceInput, TaskReview } from "./evidence.tsx";
import { Sources, SourceAdd, SourceDirectory } from "./sources.tsx";
import { ProductDetail } from "./product-detail.tsx";
import { investigating } from "./inquiry.tsx";
import { saveProduct } from "./products.tsx";
import { Today, Reports } from "./overview.tsx";
import "./style.css";

function Brand() {
  return (
    <div className="brand">
      <img src="/mark.svg" alt="" width="30" height="30" />
      <span>Opportunity Radar</span>
    </div>
  );
}
function Login({ ready }: { ready: () => Promise<void> }) {
  const [visible, toggle] = useState(false);
  return (
    <main className="login">
      <section className="panel">
        <Brand />
        <h1>登录你的雷达</h1>
        <p>只在这台电脑上查看与整理商业机会。</p>
        <Submit
          label="进入工作台"
          onSave={async (fd) => {
            const { session } = await api<{ session: string }>("login", { access: fd.get("access") });
            sessionStorage.setItem(sessionKey, session);
            await ready();
          }}
        >
          <label>
            本机登录码
            <div className="password">
              <input
                name="access"
                type={visible ? "text" : "password"}
                required
                autoComplete="off"
                placeholder="粘贴登录码"
              />
              <button
                type="button"
                aria-label={visible ? "隐藏登录码" : "显示登录码"}
                className="icon"
                onClick={() => toggle(!visible)}
              >
                <Icon name="eye" />
              </button>
            </div>
          </label>
        </Submit>
        <details>
          <summary>在哪里找登录码？</summary>
          <p>
            在项目目录中，打开 <code>.data/opportunity-radar/runtime/登录码.txt</code>。Finder 可用 ⇧⌘G
            前往文件夹。只在自己的电脑上使用，勿外发。
          </p>
        </details>
      </section>
    </main>
  );
}
const descriptions: Record<Page, string> = {
  radar: "先挑一个值得验证的方向。点「加入机会库」确认保存，之后再跟进。",
  pool: "采集和导入的原文都在这里。反复出现的问题，雷达会帮你挑出来。",
  cards: "这里只放你保存的机会。到期复查或有重要新证据时，今日雷达会提醒你。",
  sources: "选择要跟踪的网站和内容。采集结果会出现在证据池。",
  notes: "根据采集和跟进记录自动汇总，不会对外发送。",
};
const catalogHash = "#sources/add";
const boardViews = ["pending", "all", "excluded"];
function selectedFilter() {
  const view = location.hash.slice("#radar/".length);
  if (location.hash.startsWith("#radar/") && boardViews.includes(view)) return view;
  const match = /^#radar\/([a-z][a-z0-9-]{1,62}(?:\/inquiry)?)$/.exec(location.hash);
  if (match) return "product:" + match[1];
  return location.hash === catalogHash ? "catalog" : "";
}
function currentPage() {
  if (location.hash === catalogHash) return "sources";
  const key = location.hash.slice(1);
  return Object.hasOwn(pages, key) ? (key as Page) : "radar";
}
function App() {
  const [d, set] = useState<Dashboard | null>(null),
    [loading, busy] = useState(!!sessionStorage.getItem(sessionKey));
  const [err, error] = useState(""),
    [msg, toast] = useState(""),
    [overlay, open] = useState<Overlay | null>(null);
  const [page, navigate] = useState<Page>(currentPage),
    [filter, apply] = useState(selectedFilter),
    [generation, reset] = useState(0);
  const adding = page === "sources" && filter === "catalog";
  const seq = useRef(0),
    prev = useRef<Overlay | null>(null);
  function go(to: Page, query = "") {
    const hash =
      to === "sources" && query === "catalog"
        ? catalogHash
        : to === "radar" && boardViews.includes(query)
          ? "#radar/" + query
          : to === "radar" && query.startsWith("product:")
            ? "#radar/" + query.slice(8)
            : "#" + to;
    if (hash !== location.hash)
      history.pushState(to === "radar" && query.startsWith("product:") ? { fromWorkspace: true } : null, "", hash);
    navigate(to);
    apply(query);
    reset((x) => x + 1);
    open(null);
    prev.current = null;
    window.scrollTo({ top: 0 });
  }
  const load = useCallback(async (quiet = false, strict = false) => {
    const n = ++seq.current;
    if (!quiet) busy(true);
    try {
      const snapshot = await api<Dashboard>("workspace");
      if (n === seq.current) {
        set(snapshot);
        error("");
      }
    } catch (e) {
      if (n === seq.current && sessionStorage.getItem(sessionKey)) error((e as Error).message);
      if (strict) throw e;
    } finally {
      if (n === seq.current) busy(false);
    }
  }, []);
  const signOut = useCallback(() => {
    seq.current++;
    sessionStorage.removeItem(sessionKey);
    open(null);
    prev.current = null;
    set(null);
    busy(false);
    error("");
    toast("");
  }, []);
  useEffect(() => {
    if (sessionStorage.getItem(sessionKey)) void load();
    const pop = () => {
      navigate(currentPage());
      open(null);
      apply(selectedFilter());
      reset((x) => x + 1);
    };
    window.addEventListener("popstate", pop);
    window.addEventListener("session-expired", signOut);
    return () => {
      window.removeEventListener("popstate", pop);
      window.removeEventListener("session-expired", signOut);
    };
  }, [load, signOut]);
  useEffect(() => {
    document.title = (adding ? "添加信源" : pages[page]) + " · Opportunity Radar";
  }, [page, adding]);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => toast(""), 4200);
    return () => clearTimeout(t);
  }, [msg]);
  useEffect(() => {
    function navigateSearch(e: KeyboardEvent) {
      if (
        overlay ||
        document.querySelector("dialog[open]") ||
        !d ||
        e.isComposing ||
        (e.target instanceof HTMLElement && e.target.closest("input,textarea,select,[contenteditable]"))
      )
        return;
      if (
        (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)) ||
        (e.key === "/" && !(e.altKey || e.metaKey || e.ctrlKey))
      ) {
        e.preventDefault();
        if (page !== "pool" || filter.startsWith("topic:")) go("pool");
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.toolbar input[type="search"]')?.focus());
      }
    }
    window.addEventListener("keydown", navigateSearch);
    return () => window.removeEventListener("keydown", navigateSearch);
  }, [d, overlay, page, filter]);
  const working =
    d?.business?.demand?.state === "running" ||
    d?.business?.demand?.state === "queued" ||
    d?.sources.some((s) => s.state === "running" || s.state === "queued") ||
    d?.business?.products.some((p) => investigating(p) || ["running", "queued"].includes(p.analysis.state));
  useEffect(() => {
    if (!d || overlay) return;
    const timer = setTimeout(
      () => {
        if (document.visibilityState === "visible") void load(true);
      },
      working ? 2200 : 90000,
    );
    const visible = () => {
      if (document.visibilityState === "visible") void load(true);
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [working, d, load, overlay]);
  if (!d && loading)
    return (
      <div className="center">
        <Brand />
        <p>正在读取本机记录…</p>
      </div>
    );
  if (!d && err)
    return (
      <div className="center" role="alert">
        {err}
        <button className="btn" onClick={() => load()}>
          重新连接
        </button>
      </div>
    );
  if (!d) return <Login ready={load} />;
  const show = (o: Overlay | null) => {
    if (o?.type === "source" && !o.platform && !o.template) {
      go("sources", "catalog");
      return;
    }
    if (o) {
      // A returned background read must not change the record being reviewed mid-edit.
      seq.current++;
      busy(false);
    }
    prev.current = overlay?.type === "card" && o?.type === "review" ? overlay : null;
    open(o);
  };
  const w: Workspace = {
    d,
    go,
    show,
    refresh: () => load(true, true),
    done: async (msg) => {
      open(null);
      toast(msg);
      await load(true);
    },
    toast,
  };
  const card = overlay && "id" in overlay ? d.cards.find((a) => a.id === overlay.id) : undefined;
  const item = overlay?.type === "review" ? d.evidence.find((a) => a.id === overlay.id) : null;
  const focus =
    page === "pool" && filter.startsWith("topic:") ? d.topics?.find((t) => t.title === filter.slice(6)) : null;
  const productKey = page === "radar" && filter.startsWith("product:") ? filter.slice(8).split("/")[0] : "";
  const product = d.business?.products.find((p) => p.key === productKey);
  const stamp = beijingDate(d.generatedAt);
  const summary = {
    radar: [Number(stamp.slice(5, 7)) + " 月 " + Number(stamp.slice(8)) + " 日", beijingWeekday(stamp)].join("，"),
    cards: d.cards.length + " 个机会",
    pool: d.evidence.length + " 条反馈",
    sources: d.sources.filter((s) => s.kind !== "manual" && !s.archived).length + " 个信源",
    notes: "北京时间",
  }[page];
  return (
    <div className="workspace">
      <a
        className="skip"
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("main")?.focus();
        }}
      >
        跳到内容
      </a>
      <header className="topbar">
        <div className="top-inner">
          <button className="logo" onClick={() => go("radar")} aria-label="Opportunity Radar 首页">
            <Brand />
          </button>
          <nav aria-label="主导航">
            {(Object.keys(pages) as Page[]).map((k) => (
              <button key={k} aria-current={page === k ? "page" : undefined} onClick={() => go(k)}>
                <Icon name={k} size={20} />
                <span>{pages[k]}</span>
              </button>
            ))}
          </nav>
          <div className="tools">
            <button
              className="icon"
              aria-label="搜索证据"
              title="搜索证据 ⌘K"
              onClick={() => {
                go("pool");
                requestAnimationFrame(() => document.querySelector<HTMLInputElement>('input[type="search"]')?.focus());
              }}
            >
              <Icon name="search" size={19} />
            </button>
            <button
              className={"icon refresh" + (loading || working ? " busy" : "")}
              onClick={() => load()}
              aria-label="刷新本地记录"
              title={"刷新本机数据 · " + beijingTime(d.generatedAt) + " 更新，不会采集"}
            >
              <Icon name="refresh" size={18} />
            </button>
            <details
              className="profile"
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") e.currentTarget.open = false;
              }}
            >
              <summary title="私有工作区" aria-label="私有工作区">
                <Icon name="lock" size={17} />
              </summary>
              <div>
                <b>本机私有</b>
                <small>
                  {d.workerOk === false ? "采集进程离线" : "服务正常"} · {beijingTime(d.generatedAt)} 更新
                </small>
                <button
                  className="text"
                  onClick={async () => {
                    try {
                      await api("logout", {});
                    } finally {
                      signOut();
                    }
                  }}
                >
                  <Icon name="logout" size={16} />
                  退出登录
                </button>
              </div>
            </details>
          </div>
        </div>
      </header>
      <main className="canvas" id="main" tabIndex={-1}>
        {!productKey && (
          <header className="page-title">
            <div>
              <div className="subdate">
                {adding ? "信源管理" : focus ? "核对原文 · " + focus.ids.length + " 条反馈" : summary}
              </div>
              <h1>{adding ? "添加信源" : (focus?.title ?? pages[page])}</h1>
              {!focus && <p>{adding ? "选一个平台，填入想跟踪的内容。预览后再确认添加。" : descriptions[page]}</p>}
            </div>
            <div className="line">
              {page === "radar" && (
                <button className="text" onClick={() => go("cards")}>
                  机会库 · 已保存 {d.cards.length} 项 <Icon name="right" size={15} />
                </button>
              )}
              {adding && (
                <button className="text" onClick={() => go("sources")}>
                  返回我的信源 <Icon name="right" size={15} />
                </button>
              )}
              {focus && (
                <button className="text" onClick={() => go("pool")}>
                  全部反馈 <Icon name="right" size={15} />
                </button>
              )}
              {focus && <TopicAction w={w} task={focus} />}
              {!focus && page === "pool" && (
                <button className="btn" onClick={() => show({ type: "import" })}>
                  <Icon name="upload" size={16} />
                  导入
                </button>
              )}
              {!adding && !focus && page !== "notes" && page !== "radar" && (
                <button
                  className="btn primary"
                  onClick={() => show({ type: page === "sources" ? "source" : page === "pool" ? "add" : "edit" })}
                >
                  <Icon name="plus" size={17} />
                  {page === "sources" ? "添加信源" : page === "cards" ? "新建机会" : "添加证据"}
                </button>
              )}
            </div>
          </header>
        )}
        {err && (
          <div className="notice error" role="alert">
            本机更新失败，仍为上次快照。{err}
            <button onClick={() => load()}>重试</button>
          </div>
        )}
        {d.workerOk === false && (
          <div className="notice error" role="alert">
            采集进程已离线，请先重启本机服务。现有记录仍可查看。
          </div>
        )}
        <div key={generation}>
          {productKey ? (
            product ? (
              <ProductDetail
                key={productKey}
                w={w}
                product={product}
                initialInquiry={filter.endsWith("/inquiry")}
                refresh={w.refresh}
                back={() => (history.state?.fromWorkspace === true ? history.back() : go("radar"))}
                save={() => saveProduct(w, product)}
              />
            ) : (
              <section className="panel empty">
                <h2>产品依据已变化</h2>
                <p>请回到今日雷达核对当前可见的方向。已保存的机会仍在库里。</p>
                <button className="btn" onClick={() => go("radar")}>
                  回到今日雷达
                </button>
              </section>
            )
          ) : page === "radar" ? (
            <Today w={w} view={filter} />
          ) : page === "cards" ? (
            <CardList w={w} initial={filter} />
          ) : page === "pool" ? (
            focus ? (
              <TaskReview w={w} task={focus} />
            ) : (
              <Pool w={w} initial={filter} />
            )
          ) : page === "sources" ? (
            adding ? (
              <SourceDirectory w={w} />
            ) : (
              <Sources w={w} initial={filter} />
            )
          ) : (
            <Reports w={w} />
          )}
        </div>
      </main>
      {msg && (
        <div className="toast" role="status">
          <Icon name="check" />
          {msg}
        </div>
      )}
      {overlay?.type === "card" && card && <CardView c={card} w={w} />}
      {overlay?.type === "edit" && (
        <CardEdit
          c={card}
          product={overlay.product}
          initial={overlay.ids}
          group={overlay.group}
          draft={overlay.draft}
          w={w}
        />
      )}
      {overlay?.type === "review" && item && <Review x={item} w={w} back={() => open(prev.current)} />}
      {overlay?.type === "source" && (
        <SourceAdd initial={overlay.platform} template={overlay.template} targetHint={overlay.target} w={w} />
      )}
      {(overlay?.type === "import" || overlay?.type === "add") && (
        <EvidenceInput bulk={overlay.type === "import"} platform={overlay.platform} w={w} />
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
