// Explicit isolated Linux staging deployment. No Unix socket/IPC, no open
// remote listener, no external source/model configuration, and no existing
// Mac database conversion. Uses the real private API, worker and migrations.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync,existsSync,lstatSync,mkdirSync,openSync,readFileSync,rmdirSync,unlinkSync } from "node:fs";
import { join,resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { backupCloudDb,cloudDbRunning,connectCloudDb,ensureCloudDir,ownsCloudListener,readCloudPrivate,startCloudDb,stopCloudDb,writeCloudPrivate,type CloudIdentity } from "./cloud-db.ts";
import { privateApi } from "../api/server.ts";
import { initialize,type Db } from "../backend/store.ts";
import { work } from "../backend/worker.ts";
import { CollectError } from "../backend/collect.ts";
import { readDiagnostics } from "../backend/agent-read.ts";

process.umask(0o077);
const allowed=new Set(["PATH","HOME","LANG","LC_ALL","TMPDIR","USER","SHELL"]);
for(const k of Object.keys(process.env))if(!allowed.has(k))delete process.env[k];
const file=fileURLToPath(import.meta.url),mod=resolve(import.meta.dirname,"..");
const dir=resolve(mod,"../../.data/opportunity-radar/cloud-runtime");
const accessFile=join(dir,"登录码.txt"),pidFile=join(dir,"service.pid.json"),dist=join(dir,"build");
const address="http://127.0.0.1:3170",gate=join(dir,"command.lock");
const cli=process.argv[3]??"start";
type PidRecord={pid:number;start:string};
function procStart(pid:number){
  const stat=readFileSync("/proc/"+pid+"/stat","utf8");
  return stat.slice(stat.lastIndexOf(")")+2).split(" ")[19];
}
function record():PidRecord|null{
  if(!existsSync(pidFile))return null;
  const r=JSON.parse(readCloudPrivate(pidFile)) as PidRecord;
  if(!Number.isInteger(r.pid)||r.pid<2||!/^\d+$/.test(r.start))throw new Error("专用进程标识无效");
  return r;
}
function verified(r:PidRecord){
  try{
    const path="/proc/"+r.pid;
    if(lstatSync(path).uid!==process.getuid?.()||procStart(r.pid)!==r.start)return false;
    const args=readFileSync(join(path,"cmdline"),"utf8").split("\0");
    return args[1]===file&&args[2]==="--isolated-loopback"&&args[3]==="serve";
  }catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return false;throw e;}
}
function current(){
  const r=record();
  return r&&verified(r)?r:null;
}
function removeStale(){
  const r=record();if(r){if(verified(r))throw new Error("云端隔离工作台已运行");unlinkSync(pidFile);}
}
function instance(){
  const m=JSON.parse(readCloudPrivate(join(dir,"cloud-pg-identity.json"))) as CloudIdentity;
  if(!/^radar_cloud_[a-f0-9]{20}$/.test(m.cluster))throw new Error("专用实例标记无效");
  return m.cluster;
}
async function health(){
  const r=await fetch(address+"/api/health",{redirect:"error",signal:AbortSignal.timeout(2000)});
  if(!r.ok)return false;
  const data=await r.json() as {ok?:boolean;service?:string;instance?:string};
  return data.ok===true&&data.service==="opportunity-radar"&&data.instance===instance();
}
async function healthReady(){try{const r=current();return !!r&&ownsCloudListener(r.pid,3170)&&await health();}catch{return false;}}
async function bundle(){
  const {build}=await import("vite");
  await build({configFile:false,root:join(mod,"ui"),envDir:false,logLevel:"warn",
    build:{outDir:dist,emptyOutDir:true,sourcemap:false},oxc:{jsx:{runtime:"automatic"}}});
}
async function assertOffline(db:Db){
  const [row]=await db`select (exists(select 1 from radar.sources where kind<>'manual' and (enabled or state in ('queued','running')))
    or exists(select 1 from radar.ai_config where provider<>'local')
    or exists(select 1 from radar.demand_reviews where state in ('queued','running'))
    or exists(select 1 from radar.product_research where state in ('queued','running'))
    or exists(select 1 from radar.inquiries where state in ('queued','running'))) as unsafe`;
  if(row.unsafe)throw new Error("隔离工作台含活动采集/模型配置或待派发任务，拒绝启动，未修改记录");
}
async function serve(){
  // Service owns the PID file before building; two concurrent starts cannot
  // overwrite or empty the currently served bundle.
  if(!existsSync(gate)||!lstatSync(gate).isDirectory()||existsSync(pidFile))
    throw new Error("云端隔离进程只能由独占启动命令创建");
  const own={pid:process.pid,start:procStart(process.pid)};
  writeCloudPrivate(pidFile,JSON.stringify(own)+"\n");
  const ctl=new AbortController();
  const stop=()=>ctl.abort();
  process.once("SIGTERM",stop);process.once("SIGINT",stop);
  let db:Db|undefined,api:ReturnType<typeof privateApi>|undefined,worker:Promise<void>|undefined,ready=false,dbStarted=false;
  try{
    await bundle();
    const marker=await startCloudDb(dir);
    dbStarted=true;
    db=connectCloudDb(dir);
    await initialize(db,marker);
    await assertOffline(db);
    if(!existsSync(accessFile))writeCloudPrivate(accessFile,randomBytes(24).toString("hex")+"\n");
    const access=readCloudPrivate(accessFile).trim();
    const clients={fetcher:async()=>{throw new CollectError("permission","云端隔离验收禁止真实外部读取");}};
    api=privateApi(db,{port:3170,build:dist,access,youtube:false,webParser:false,clients,
      isolatedOffline:true,instance:marker.cluster,workerOk:()=>ready});
    await api.listen({host:"127.0.0.1",port:3170});
    console.log("隔离私有 HTTP 已绑定 127.0.0.1:3170，等待实际后台就绪");
    worker=work(db,ctl.signal,clients,()=>{ready=true;console.log("隔离后台已就绪，未启用真实外呼");});
    worker=worker.catch(()=>{ready=false;process.exitCode=1;ctl.abort();console.error("隔离后台进程异常，已停止");});
    if(!ctl.signal.aborted)await new Promise<void>(resolve=>ctl.signal.addEventListener("abort",()=>resolve(),{once:true}));
  }finally{
    ctl.abort();ready=false;
    if(api)await api.close().catch(()=>{process.exitCode=1;});
    if(worker)await worker;
    if(db)await db.end({timeout:5});
    try{if(dbStarted)await stopCloudDb(dir);}finally{
      const r=record();if(r?.pid===own.pid&&r.start===own.start)unlinkSync(pidFile);
    }
  }
}
async function main(){
  if(process.argv[2]!=="--isolated-loopback"||process.argv.length>4||process.platform!=="linux")
    throw new Error("仅显式 Linux 隔离验收：npm run radar:cloud -- --isolated-loopback start|status|stop|backup|diagnostic");
  ensureCloudDir(dir);
  if(cli==="serve")return serve();
  if(["start","stop","backup"].includes(cli)){
    try{mkdirSync(gate,{mode:0o700});}catch(e){if((e as NodeJS.ErrnoException).code==="EEXIST")throw new Error("另一项隔离操作正在进行或已中断；请先核对进程状态");throw e;}
    try{return await operation();}finally{rmdirSync(gate);}
  }
  return operation();
}
async function operation(){
  if(cli==="start"){
    if(current()){
      if(await healthReady())return console.log("云端隔离工作台已就绪："+address);
      throw new Error("已有专用进程启动中或异常，请核对 status");
    }
    removeStale();
    const log=join(dir,"runtime.log");
    if(existsSync(log)){
      const st=lstatSync(log);
      if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid?.()||(st.mode&0o777)!==0o600)throw new Error("运行日志路径不安全");
    }
    const fd=openSync(log,"a",0o600);
    const p=spawn(process.execPath,[file,"--isolated-loopback","serve"],{cwd:mod,env:{PATH:process.env.PATH,LANG:"C.UTF-8"},detached:true,stdio:["ignore",fd,fd]});
    closeSync(fd);p.unref();
    for(let i=0;i<160;i++){
      if(await healthReady())return console.log("云端隔离工作台已就绪："+address+"\n登录码保存在本人私有运行目录，不自动采集");
      if(p.exitCode!==null)break;
      await wait(500);
    }
    throw new Error("隔离工作台未启动，请检查本人私有运行日志与状态");
  }
  if(cli==="status"){console.log(await healthReady()?"已启动 "+address:current()?"专用进程未完成启动":"未启动");return;}
  if(cli==="stop"){
    const r=current();
    if(r){
      if(!verified(r))throw new Error("进程身份有变化，拒绝操作");
      process.kill(r.pid,"SIGTERM");
      for(let i=0;i<200&&current();i++)await wait(250);
      if(current())throw new Error("专用进程仍在退出，请稍后核对");
    }
    // Don't report success if a service crashed/erred while its dedicated PG
    // remained alive. Validate the PID/listener/SQL identity before stopping.
    if(existsSync(join(dir,"pgdata"))){
      await stopCloudDb(dir);
      if(await cloudDbRunning(dir))throw new Error("专用数据库仍在运行，未确认停止");
    }
    removeStale();
    console.log("云端隔离工作台已停止，保留数据库");return;
  }
  if(cli==="backup"){console.log("云端隔离专用库备份：",await backupCloudDb(dir));return;}
  if(cli==="diagnostic"){
    if(!await healthReady()||!await cloudDbRunning(dir))throw new Error("专用后台尚未就绪");
    const db=connectCloudDb(dir);
    try{console.log(JSON.stringify(await readDiagnostics(db,true),null,2));}finally{await db.end({timeout:5});}
    return;
  }
  throw new Error("未知云端隔离操作");
}
try{await main();}catch(e){
  // Never echo database command lines, credentials or raw provider details.
  console.error(e instanceof Error&&/^[\u4e00-\u9fff]/.test(e.message)?e.message:"云端隔离启动或操作失败："+((e as NodeJS.ErrnoException)?.code??"internal"));
  process.exitCode=1;
}
