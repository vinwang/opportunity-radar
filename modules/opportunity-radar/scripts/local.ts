import { fork, spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createConnection, createServer } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { startDb, stopDb, backupDb } from "./db.ts";
import { connect, initialize, importItems, saveCard, type Db } from "../backend/store.ts";
import { work, type Collectors } from "../backend/worker.ts";
import { redditApp } from "../backend/collect-net.ts";
import { xInbox } from "../backend/x-feed.ts";
import { inbound, cardFields } from "../backend/schema.ts";
import { isScraplingReady } from "../backend/web-sources.ts";
import { privateApi } from "../api/server.ts";
import { agentReadGeneration,privateControlDiagnostics } from "./private-read-client.ts";
import { readDiagnostics } from "../backend/agent-read.ts";

process.umask(0o077);
// Private entrypoint: never inherit the news site's database, model or third-party credentials.
const safeEnv = new Set(["PATH", "LANG", "HOME", "TMPDIR", "USER", "LC_ALL", "SHELL"]);
for (const k of Object.keys(process.env)) if (!safeEnv.has(k)) delete process.env[k];
const file = fileURLToPath(import.meta.url);
const mod = resolve(import.meta.dirname, "..");
const dir = resolve(mod, "../../.data/opportunity-radar/runtime");
const socket = join(dir, "control.sock");
const accessFile = join(dir, "登录码.txt");
const dist = join(dir, "build");
const port = 3170;
const address = `http://127.0.0.1:${port}`;
const cli = process.argv[2] ?? "start";
const childEnv = { PATH: process.env.PATH, LANG: "en_US.UTF-8" };

function ensureDir() {
  mkdirSync(dir, { mode: 0o700, recursive: true });
  const s = lstatSync(dir);
  if (realpathSync.native(dir) !== dir || (s.mode & 0o777) !== 0o700 || s.uid !== process.getuid?.())
    throw new Error("请使用当前用户独占的私有运行目录");
}
function localValue(name: string) {
  const path = join(dir, name);
  if (!existsSync(path)) return "";
  const s = lstatSync(path);
  if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid?.() || s.mode & 0o077)
    throw new Error("凭据文件必须是当前用户私有的普通文件");
  return readFileSync(path, "utf8").trim();
}
async function bundle() {
  const { build } = await import("vite");
  await build({
    configFile: false,
    root: join(mod, "ui"),
    envDir: false,
    logLevel: "warn",
    build: { outDir: dist, emptyOutDir: true, sourcemap: false },
    oxc: { jsx: { runtime: "automatic" } },
  });
}
async function seedPrivate(db: Db) {
  const json = localValue("baseline.json");
  if (!json) return;
  const [count] =
    await db`select exists(select 1 from radar.cards) or exists(select 1 from radar.evidence) as has_data`;
  if (count.hasData) return;
  const sample = z
    .strictObject({
      items: z.array(inbound).max(100),
      cards: z.array(cardFields.extend({ refs: z.array(z.string()) })).max(10),
    })
    .parse(JSON.parse(json));
  if (sample.items.length !== new Set(sample.items.map((item) => item.externalId)).size)
    throw new Error("初始证据标识重复");
  await db.begin(async (tx) => {
    const { refs } = await importItems(tx, sample.items);
    for (const { refs: ids, ...card } of sample.cards) {
      const evidenceIds = ids.map((id) => {
        const n = refs.get(id);
        if (!n) throw new Error("初始机会卡缺少可追溯证据");
        return n;
      });
      await saveCard(tx, { ...card, evidenceIds });
    }
  });
}

function collectors() {
  const clients: Collectors = { youtubeKey: localValue("youtube.key") || undefined, readX: xInbox(dir) };
  let redditIssue = false;
  try {
    clients.redditApp = redditApp(localValue("reddit.json"));
  } catch {
    redditIssue = true;
  }
  return { clients, redditIssue };
}

async function runWorker() {
  const db = connect(dir);
  const controller = new AbortController();
  process.once("disconnect", () => controller.abort());
  process.once("SIGTERM", () => controller.abort());
  try {
    await work(db, controller.signal, collectors().clients, () => process.send?.("ready"));
  } finally {
    await db.end({ timeout: 5 });
  }
}

function control(command: string) {
  return new Promise<string>((done, reject) => {
    const s = createConnection({ path: socket }, () => s.write(command));
    let result = "";
    s.setTimeout(command === "stop" ? 40000 : 4000, () => s.destroy(new Error("本机服务未及时响应")));
    s.on("data", (v) => {
      result += String(v);
    })
      .on("end", () => done(result))
      .on("error", reject);
  });
}
async function current() {
  try {
    return await control("status");
  } catch (err) {
    if (["ENOENT", "ECONNREFUSED"].includes((err as NodeJS.ErrnoException).code ?? "")) return "";
    throw err;
  }
}
async function serve() {
  if (await current()) throw new Error("私有实例已启动");
  if (lstatSync(socket, { throwIfNoEntry: false })?.isSocket()) unlinkSync(socket);
  let workerReady = false,
    closing = false;
  let status = "启动中";
  let diagnostic:(()=>Promise<unknown>)|undefined;
  let stop: () => void = () => {};
  const stopped = new Promise<void>((resolve) => {
    stop = resolve;
  });
  const server = createServer((s) => {
    s.setTimeout(45000, () => s.destroy());
    s.on("error", () => {});
    s.once("data", (buf) => {
      const command=buf.toString();
      if (command === "stop") {
        s.end("停止中");
        stop();
      } else if(command==="diagnostic"){
        const unknown=()=>s.end(JSON.stringify({state:"unknown",workerOnline:null,lastCompleteAt:null}));
        if(!diagnostic) unknown();
        else void diagnostic().then((data)=>s.end(JSON.stringify(data)),unknown);
      } else s.end(status);
    });
  });
  await new Promise<void>((ok, fail) => server.once("error", fail).listen(socket, ok));
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await startDb(dir);
    const db = connect(dir);
    try {
      await initialize(db);
      await seedPrivate(db);
      diagnostic=()=>readDiagnostics(db,workerReady);
      if (!existsSync(accessFile))
        writeFileSync(accessFile, randomBytes(18).toString("hex") + "\n", { flag: "wx", mode: 0o600 });
      const inbox = join(dir, "x-inbox");
      if (!existsSync(inbox)) mkdirSync(inbox, { mode: 0o700 });
      const { clients, redditIssue } = collectors();
      const api = privateApi(db, {
        clients,
        redditIssue,
        build: dist,
        access: localValue("登录码.txt"),
        port,
        youtube: !!clients.youtubeKey,
        webParser: isScraplingReady(),
        workerOk: () => workerReady,
        agentReadGeneration: () => agentReadGeneration(dir),
      });
      await api.listen({ host: "127.0.0.1", port });
      const worker = fork(file, ["worker"], { env: childEnv, stdio: ["ignore", "ignore", "inherit", "ipc"] });
      const exited = new Promise<void>((ok) =>
        worker.once("exit", () => {
          if (!workerReady && !closing) {
            process.send?.("failed");
            stop();
          }
          workerReady = false;
          if (!closing) {
            status = "采集进程离线，请重启";
            if (cli === "supervised") {
              process.exitCode = 1;
              stop();
            }
          }
          ok();
        }),
      );
      worker.on("message", (m) => {
        if (m === "ready") {
          workerReady = true;
          status = `已启动 ${address}`;
          process.send?.("ready");
        }
      });
      await stopped;
      closing = true;
      diagnostic=undefined;
      status = "停止中";
      await api.close();
      if (worker.connected) worker.disconnect();
      await exited;
    } finally {
      await db.end({ timeout: 5 });
    }
  } finally {
    try {
      await stopDb(dir);
    } finally {
      server.close();
    }
  }
}

const agentLabel = "local.opportunity-radar";
const agentPath = join(homedir(), "Library", "LaunchAgents", agentLabel + ".plist");
const domain = "gui/" + process.getuid?.();
function agentFile() {
  const escape = (v: string) => v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${agentLabel}</string>
<key>ProgramArguments</key><array><string>${escape(realpathSync.native(process.execPath))}</string><string>${escape(file)}</string><string>supervised</string></array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>/opt/homebrew/opt/postgresql@17/bin:/opt/homebrew/bin:/usr/bin:/bin</string></dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>60</integer>
<key>ExitTimeOut</key><integer>45</integer>
</dict></plist>
`;
}

async function launchAgent(install: boolean) {
  if (process.platform !== "darwin") throw new Error("登录自启只支持 macOS");
  const target = domain + "/" + agentLabel;
  if (install) {
    writeFileSync(agentPath, agentFile(), { flag: "wx", mode: 0o600 });
    execFileSync("/usr/bin/plutil", ["-lint", agentPath]);
    execFileSync("/bin/launchctl", ["bootstrap", domain, agentPath]);
  } else {
    if (readFileSync(agentPath, "utf8") !== agentFile()) throw new Error("登录项与本项目不一致，请先核对。");
    execFileSync("/bin/launchctl", ["kickstart", target]);
  }
  for (let i = 0; i < 100; i++) {
    await wait(300);
    if ((await current()).startsWith("已启动")) return console.log("登录自启已就绪：" + address);
  }
  throw new Error("登录项未正常启动，请查 launchctl print " + target);
}

async function main() {
  if(cli==="status"&&process.argv[3]==="--diagnostic") {
    if(process.argv.length!==4) throw new Error("使用 status --diagnostic");
    try {
      console.log(JSON.stringify(await privateControlDiagnostics(dir),null,2));
    } catch {
      console.log(JSON.stringify({state:"unknown",workerOnline:null,lastCompleteAt:null,
        note:"本机诊断暂不可用，服务可能未运行；没有启动服务或新建文件。"},null,2));
    }
    return;
  }
  ensureDir();
  if (cli === "worker" && process.send) return runWorker();
  if (cli === "serve" || cli === "supervised") return serve();
  if (cli === "billing") {
    const [, , , confirm, id] = process.argv;
    if (
      confirm !== undefined &&
      (confirm !== "--reviewed" || !id || !/^[1-9]\d*$/.test(id) || process.argv.length !== 5)
    )
      throw new Error("查看用 billing；核账后用 billing --reviewed 编号");
    const { reviewGpt } = await import("../backend/gpt.ts");
    const db = connect(dir);
    try {
      console.table(await reviewGpt(db, id ? Number(id) : undefined));
    } finally {
      await db.end({ timeout: 3 });
    }
    return;
  }
  const running = await current();
  if (cli === "status") {
    console.log(running || "未启动");
    return;
  }
  if (cli === "stop") {
    if (running) {
      await control("stop");
      for (let n = 0; n < 300 && existsSync(socket); n++) await wait(150);
      if (existsSync(socket)) throw new Error("后台仍在退出，请稍后查询状态");
    } else await stopDb(dir);
    console.log("本机雷达已停止");
    return;
  }
  if (cli === "backup") {
    console.log("专用库备份：", await backupDb(dir));
    return;
  }
  if (cli === "build") {
    if (running) throw new Error("请先停止本机雷达再构建");
    await bundle();
    return;
  }
  if (cli === "login-off") {
    if (running) throw new Error("请先执行 npm run radar -- stop 停止雷达");
    const st = lstatSync(agentPath);
    if (
      !st.isFile() ||
      st.uid !== process.getuid?.() ||
      st.nlink !== 1 ||
      readFileSync(agentPath, "utf8") !== agentFile()
    )
      throw new Error("登录项与本项目不一致，未移除");
    execFileSync("/bin/launchctl", ["bootout", domain + "/" + agentLabel]);
    unlinkSync(agentPath);
    return console.log("已移除当前用户的雷达登录项，原有资料和订阅保留");
  }
  if (cli === "login-on") {
    if (running) throw new Error("请先停止本机雷达，避免启动两个实例");
    if (existsSync(agentPath)) throw new Error("已有同名登录项，未覆盖");
    await bundle();
    return launchAgent(true);
  }
  if (cli !== "start") throw new Error("可用操作：start、status、backup、stop、build、login-on、login-off、billing");
  if (running) {
    console.log(running);
    return;
  }
  await bundle();
  if (process.platform === "darwin" && existsSync(agentPath)) return launchAgent(false);
  const logPath = join(dir, "runtime.log");
  if (existsSync(logPath)) {
    const stat = lstatSync(logPath);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("无效的日志路径");
  }
  const log = openSync(logPath, "a", 0o600);
  const service = spawn(process.execPath, [file, "serve"], {
    env: childEnv,
    cwd: mod,
    detached: true,
    stdio: ["ignore", log, log, "ipc"],
  });
  closeSync(log);
  try {
    await new Promise<void>((ok, fail) => {
      const timer = setTimeout(() => fail(new Error("启动超时，请先运行 status 核对状态")), 70000);
      service.once("message", (m) => {
        clearTimeout(timer);
        if (m === "ready") ok();
        else fail(new Error("启动响应异常"));
      });
      service.once("error", (err) => {
        clearTimeout(timer);
        fail(err);
      });
      service.once("exit", () => {
        clearTimeout(timer);
        fail(new Error("服务未启动，请查看 " + logPath));
      });
    });
    console.log("Opportunity Radar 已就绪：" + address + "\n登录码保存在本机：" + accessFile);
  } finally {
    if (service.connected) service.disconnect();
    service.unref();
  }
}
try {
  await main();
} catch (err) {
  const message =
    err instanceof z.ZodError
      ? "初始样本格式错误：" +
        err.issues
          .map((i) => i.path.join("."))
          .slice(0, 4)
          .join(", ")
      : err instanceof Error && /^[\u4e00-\u9fff]/.test(err.message)
        ? err.message
        : "启动或操作失败：" + ((err as NodeJS.ErrnoException).code ?? "unknown");
  console.error(message);
  process.exitCode = 1;
}
