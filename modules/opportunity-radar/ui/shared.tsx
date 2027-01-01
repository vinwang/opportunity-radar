import type { ReactNode, FormEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { beijingDate, beijingTime } from "@aihot/contracts/time";
import { topicCard } from "../topic-routing.ts";
import type { Dashboard, Evidence, Source, Topic } from "../types.ts";

const paths = {
  discovery: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18ZM15 9l-2 4-4 2 2-4 4-2Z",
  radar: "M21 12a9 9 0 1 1-9-9 M17 12a5 5 0 1 1-5-5 M12 12l8-8 M18 4a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  cards: "M4 5h16v15H4z M8 5V3h8v2M8 10h8M8 14h5",
  pool: "M3 6l9-4 9 4-9 4-9-4Zm0 5 9 4 9-4M3 16l9 4 9-4",
  sources: "M4 4a16 16 0 0 1 16 16M4 10a10 10 0 0 1 10 10M4 17a2 2 0 1 1 0 4 2 2 0 1 1 0-4",
  notes: "M6 3h8l5 5v13H6z M14 3v6h5M9 13h7M9 17h5",
  plus: "M5 12h14M12 5v14",
  close: "M6 6l12 12M6 18 18 6",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  refresh: "M4.5 8A8 8 0 0 1 19 7l2 3m0-6v6h-6M19.5 16A8 8 0 0 1 5 17l-2-3m0 6v-6h6",
  right: "m9 5 7 7-7 7",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5",
  link: "M14 4h6v6M20 4 10 14M18 14v6H4V6h6",
  check: "M4 13l5 5L20 6",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 14v3",
  logout: "M10 4H4v16h6M9 12h12m-5-5 5 5-5 5",
  upload: "M4 15v5h16v-5M12 16V3m-5 5 5-5 5 5",
  download: "M4 15v5h16v-5M12 3v13m-5-5 5 5 5-5",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 11v5m0-9v.5",
  edit: "m4 16 12-12a2.8 2.8 0 0 1 4 4L8 20l-5 1Zm10-10 4 4",
  copy: "M9 8h12v13H9zM5 16H3V3h12v2",
  inbox: "M5 5h14l3 9v5H2v-5zM2 14h6l2 3h4l2-3h6",
  menu: "M4 6h16M4 12h16M4 18h16",
  eye: "M2 12Q12-3 22 12 12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  tag: "M3 3h9l9 9-9 9-9-9ZM8 8h.1",
  calendar: "M4 5h16v16H4zM4 10h16M8 3v4M16 3v4",
  compare: "M3 5h14m-4-3 4 3-4 3m8 10H7l4-3m-4 3 4 3M4 11h16",
  trash: "M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7",
};
export type IconName = keyof typeof paths;
export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
export const pages = { radar: "今日雷达", discovery:"发现中心", cards: "机会库", pool: "证据池", sources: "信源管理", notes: "复盘报告" };
export type Page = keyof typeof pages;
export const kinds = { pain: "需求", counter: "反证", supply: "供给", related: "相邻", noise: "噪声" };
export const decisions = { watch: "观察中", ready: "准备验证", testing: "验证中", paused: "已暂停", dropped: "已放弃" };
export const grades = ["关注 / 标价", "亲历痛点", "明确愿付", "已有支出", "本方案成交"];
export const platforms: Record<string, string> = {
  explore: "广域探索",
  network: "实务问答",
  github: "GitHub",
  hn: "Hacker News",
  youtube: "YouTube",
  ytfeed: "YouTube 频道",
  redditfeed: "Reddit 订阅",
  hnlinks: "外部引用讨论",
  firefox: "Firefox 扩展",
  wordpress: "WordPress 插件",
  reddit: "Reddit",
  x: "X",
  indiehackers: "Indie Hackers",
  producthunt: "Product Hunt",
  chrome: "Chrome Web Store",
  g2: "G2",
  capterra: "Capterra",
  appstore: "App Store",
  googleplay: "Google Play",
  alternativeto: "AlternativeTo",
  v2ex: "V2EX",
  linuxdo: "LINUX DO",
  bluesky: "Bluesky",
  telegram: "Telegram",
  rss: "RSS / Atom",
  json: "JSON 列表",
  html: "网页提取",
  web: "其他公开网页",
};
export const status: Record<Source["state"], string> = {
  idle: "未运行",
  running: "采集中",
  queued: "排队中",
  ok: "采集完成",
  partial: "进度未完",
  error: "需要处理",
  blocked: "访问受限",
  limited: "额度暂停",
};
export function stateLabel(s: Source) {
  if (s.kind === "manual") return "仅本机";
  if (s.archived) return "已归档";
  if (s.needsApproval) return "需确认权限";
  if (s.state === "partial" && !s.checkpoint) return "部分覆盖";
  if (s.quarantined && !["running", "queued"].includes(s.state)) return "已隔离";
  if (s.state === "idle" && !s.enabled) return s.lastAttempt ? "已暂停" : "待启动";
  return status[s.state];
}
export function local(t: string | null) {
  if (!t) return "暂无";
  return beijingDate(t).slice(5).replace("-", "/") + " " + beijingTime(t);
}
export const prettyDate = (t: string | null) => (t ? beijingDate(t).replaceAll("-", ".") : "日期待核");
export function Badge({ item }: { item: Evidence }) {
  return <span className={"chip " + item.kind}>{kinds[item.kind]}</span>;
}
const demandKinds = {
  repeat: "反复遇到的困难",
  pain: "亲历困难",
  solved: "可能已解决",
  supply: "现有供给",
  other: "未识别明确需求",
};

export function DemandHint({ item }: { item: Evidence }) {
  const result = item.demand;
  if (!result) return null;
  return (
    <p className="muted">
      AI 初判：{demandKinds[result.kind]}
      {result.model && " · " + result.model.replace(/\/demand-v\d+$/, "").replace(/^OpenAI\//, "OpenAI · ")}
      {result.object && (
        <>
          {" "}
          · <bdi>{result.object}</bdi>
        </>
      )}
    </p>
  );
}

export const sessionKey = "opportunity.session";
export async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const token = sessionStorage.getItem(sessionKey);
  const headers: Record<string, string> = { "x-radar": "1" };
  if (token) headers.authorization = "Bearer " + token;
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch("/api/" + path, {
    method: body !== undefined ? "POST" : "GET",
    signal,
    credentials: "omit",
    headers,
    redirect: "error",
    cache: "no-store",
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) {
    if (r.status === 401 && path !== "login" && sessionStorage.getItem(sessionKey) === token) {
      sessionStorage.removeItem(sessionKey);
      window.dispatchEvent(new Event("session-expired"));
    }
    const msg = await r.json().catch(() => null);
    throw new Error(msg?.error || "服务暂时不可用，请检查本机雷达是否启动");
  }
  return (r.headers.get("content-type")?.includes("json") ? r.json() : r.text()) as Promise<T>;
}
export type Overlay =
  | {
      type: "card" | "edit";
      id?: number;
      ids?: number[];
      group?: string;
      draft?: Topic;
      product?: { key: string; fingerprint: string; single: boolean };
    }
  | { type: "review"; id: number }
  | { type: "add" | "import" | "source"; platform?: string; template?: number; target?: string; broadIntake?: boolean; marketContext?:boolean; directionGuard?:{id:number;version:number} };
export type Workspace = {
  d: Dashboard;
  go: (p: Page, filter?: string) => void;
  show: (o: Overlay | null) => void;
  done: (msg: string) => Promise<void>;
  refresh: () => Promise<void>;
  refreshFull?: () => Promise<void>;
  pageRefresh?: number;
  toast: (msg: string) => void;
};
export function TopicAction({ w, task, compact = false }: { w: Workspace; task: Topic; compact?: boolean }) {
  const link = topicCard(w.d.cards, task);
  const ids = [...task.ids, ...task.counterIds];
  function open() {
    if (link) {
      w.show(link.additional ? { type: "edit", id: link.card.id, ids } : { type: "card", id: link.card.id });
    } else w.show({ type: "edit", ids, group: task.title, draft: task });
  }
  return (
    <button type="button" className={compact ? "text" : "btn primary"} onClick={open}>
      {compact && !link && <Icon name="plus" size={16} />}
      {!link ? "加入机会库" : link.additional ? "补充到已有机会" : "查看已保存的机会"}
    </button>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Icon name="inbox" size={25} />
      <b>{title}</b>
      {children}
    </div>
  );
}
export function Modal({
  title,
  close,
  children,
  wide = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    const trigger = document.activeElement;
    el.showModal();
    return () => {
      el.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={wide ? "wide" : ""}
      aria-label={title}
      onCancel={(ev) => {
        ev.preventDefault();
        close();
      }}
    >
      <header>
        <h2>{title}</h2>
        <button className="icon" type="button" aria-label="关闭" onClick={close}>
          <Icon name="close" />
        </button>
      </header>
      <div className="sheet">{children}</div>
    </dialog>
  );
}
export function Submit({
  onSave,
  label,
  children,
  extra,
}: {
  onSave: (fd: FormData) => Promise<void>;
  label: string;
  children: ReactNode;
  extra?: ReactNode;
}) {
  const [error, setError] = useState(""),
    [saving, busy] = useState(false);
  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (saving) return;
    const data = new FormData(e.currentTarget);
    busy(true);
    setError("");
    try {
      await onSave(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "未完成，请重试");
    } finally {
      busy(false);
    }
  };
  return (
    <form onSubmit={save} className="form">
      {children}
      {label && (
        <footer>
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          {extra}
          <button type="submit" className="btn primary" disabled={saving}>
            {saving ? "保存中…" : label}
          </button>
        </footer>
      )}
    </form>
  );
}
export function Field({
  name,
  label,
  value,
  hint,
  max = 500,
  area,
  required,
}: {
  name: string;
  label: string;
  value?: string;
  hint?: string;
  max?: number;
  area?: boolean;
  required?: boolean;
}) {
  const props = { name, placeholder: hint, maxLength: max, defaultValue: value ?? "", required };
  return (
    <label>
      {label}
      {area ? <textarea {...props} rows={3} /> : <input {...props} />}
    </label>
  );
}
export function Segment<T extends string>({
  items,
  active,
  onChange,
}: {
  items: Record<T, string>;
  active: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="tabs">
      {(Object.keys(items) as T[]).map((v) => (
        <button type="button" key={v} aria-pressed={active === v} onClick={() => onChange(v)}>
          {items[v]}
        </button>
      ))}
    </div>
  );
}
export function EvidenceRow({ item: x, show, cardId }: { item: Evidence; show: Workspace["show"]; cardId?: number }) {
  const unrelated = cardId && x.level >= 2 && x.proofFor !== cardId;
  return (
    <button type="button" className="e-row" onClick={() => show({ type: "review", id: x.id })}>
      <Badge item={x} />
      <span className="grow">
        <strong>{x.title}</strong>
        <span>{x.text || x.reason}</span>
      </span>
      <span className="e-side">
        <b>{platforms[x.platform] ?? x.platform}</b>
        <small>{!x.publishedAt && x.updatedAt ? "更新 " + prettyDate(x.updatedAt) : prettyDate(x.publishedAt)}</small>
      </span>
      <span className={"verify " + (x.confirmed && !unrelated ? "ok" : "")} title={x.reason}>
        {unrelated ? (x.proofFor ? "仅计入其他卡" : "未归属") : (x.confirmed ? "已确认" : "待核") + " · E" + x.level}
      </span>
      <Icon name="right" size={15} />
    </button>
  );
}
