// Explicit Linux loopback compatibility only. The original Unix-socket
// cluster and its credentials are never used or converted.
import { execFile,spawn } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes,randomUUID } from "node:crypto";
import { request } from "node:http";
import { constants,closeSync,existsSync,fstatSync,lstatSync,mkdirSync,openSync,readFileSync,realpathSync,readdirSync,readlinkSync,renameSync,unlinkSync,writeFileSync } from "node:fs";
import { dirname,join,resolve } from "node:path";
import postgres from "postgres";
import type { Db } from "../backend/store.ts";

const exec=promisify(execFile),admin="radar_admin",database="opportunity_radar";
export const cloudPort=55493;
export type CloudIdentity={cluster:string;port:number};
const markerName="cloud-pg-identity.json",passName="cloud-pgpass";
function checkPrivateDirectory(dir:string){
  const s=lstatSync(dir);
  if(!s.isDirectory()||s.uid!==process.getuid?.()||(s.mode&0o777)!==0o700||realpathSync.native(dir)!==dir)
    throw new Error("云端本机模式需要本人独占的真实目录 (0700)");
}
export function ensureCloudDir(dir:string){
  if(process.platform!=="linux"||resolve(dir)!==dir||!/^\/[a-zA-Z0-9._ /-]+$/.test(dir))
    throw new Error("云端回环兼容模式仅支持 Linux 安全绝对路径");
  let parent=dir;while(!existsSync(parent))parent=dirname(parent);
  if(realpathSync.native(parent)!==parent)throw new Error("运行目录不能经过链接");
  mkdirSync(dir,{recursive:true,mode:0o700});checkPrivateDirectory(dir);
}
export function readCloudPrivate(path:string,max=4096){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const s=fstatSync(fd);
    if(!s.isFile()||s.nlink!==1||s.uid!==process.getuid?.()||(s.mode&0o777)!==0o600||s.size>max)
      throw new Error("云端本机模式私有文件权限或类型不正确");
    return readFileSync(fd,"utf8");
  }finally{closeSync(fd);}
}
export function writeCloudPrivate(path:string,value:string){
  writeFileSync(path,value,{flag:"wx",mode:0o600});
}
function validPort(port:number){return Number.isInteger(port)&&port>=49152&&port<=65535;}
const paths=(dir:string)=>({data:join(dir,"pgdata"),marker:join(dir,markerName),pass:join(dir,passName)});
function identity(dir:string):CloudIdentity {
  checkPrivateDirectory(dir);
  const v=JSON.parse(readCloudPrivate(paths(dir).marker));
  if(Object.keys(v).sort().join(",")!=="cluster,port"||!/^radar_cloud_[a-f0-9]{20}$/.test(v.cluster)||!validPort(v.port))
    throw new Error("不是明确创建的云端回环专用实例");
  return v;
}
function passwords(dir:string,m:CloudIdentity){
  const lines=readCloudPrivate(paths(dir).pass).trimEnd().split("\n");
  const prefix="127.0.0.1:"+m.port+":*:";
  const valid=(line:string|undefined,role:string)=>{
    const p=prefix+role+":";
    if(!line?.startsWith(p)||!/[a-f0-9]{64}/.test(line.slice(p.length))||line.length!==p.length+64)
      throw new Error("专用数据库口令文件与实例不符");
    return line.slice(p.length);
  };
  if(lines.length!==2)throw new Error("专用数据库口令文件格式不符");
  return {admin:valid(lines[0],admin),app:valid(lines[1],database)};
}
function config(m:CloudIdentity){
  return `# Opportunity Radar explicit Linux loopback cluster v1
cluster_name = '${m.cluster}'
listen_addresses = '127.0.0.1'
unix_socket_directories = ''
port = ${m.port}
password_encryption = 'scram-sha-256'
ssl = off
timezone = 'UTC'
shared_buffers = '32MB'
max_connections = 30
`;
}
const hba=`# Explicit loopback with per-role SCRAM only
local all all reject
host all radar_admin 127.0.0.1/32 scram-sha-256
host opportunity_radar opportunity_radar 127.0.0.1/32 scram-sha-256
host all all 0.0.0.0/0 reject
host all all ::0/0 reject
`;
function checkCluster(dir:string){
  const m=identity(dir),p=paths(dir);checkPrivateDirectory(p.data);passwords(dir,m);
  const read=(n:string)=>readCloudPrivate(join(p.data,n),16384);
  if(read("PG_VERSION").trim()!=="17"||read("postgresql.conf")!==config(m)||read("pg_hba.conf")!==hba||
      /^\s*[^#\s]/m.test(read("postgresql.auto.conf")))
    throw new Error("云端回环专用 PG17 配置与实例标记不符，拒绝操作");
  return {m,...p};
}
function env(dir:string){return {PATH:process.env.PATH,LC_ALL:"C",PGCONNECT_TIMEOUT:"5",PGPASSFILE:paths(dir).pass};}
async function command(dir:string,program:string,...args:string[]){
  return exec(program,args,{cwd:dir,env:env(dir),maxBuffer:1024*1024,timeout:45000});
}
async function psql(dir:string,m:CloudIdentity,sql:string){
  verifiedPostmaster(dir,m);
  const {stdout}=await command(dir,"psql","-XqAtw","-v","ON_ERROR_STOP=1","-h","127.0.0.1","-p",String(m.port),"-U",admin,"-d","postgres","-c",sql);
  return stdout.trim();
}
async function privateSql(dir:string,m:CloudIdentity,sql:string){
  verifiedPostmaster(dir,m);
  // The random credential is sent via stdin, never argv, log output or an
  // environment variable. psql reads the private PGPASSFILE.
  await new Promise<void>((ok,fail)=>{
    const p=spawn("psql",["-Xqw","-v","ON_ERROR_STOP=1","-h","127.0.0.1","-p",String(m.port),"-U",admin,"-d","postgres"],
      {cwd:dir,env:env(dir),stdio:["pipe","ignore","ignore"]});
    p.once("error",fail);p.once("exit",code=>code===0?ok():fail(new Error("专用数据库角色初始化失败")));
    p.stdin.on("error",fail);p.stdin.end(sql);
  });
}
export function ownsCloudListener(pid:number,port:number){
  const proc="/proc/"+pid;
  if(lstatSync(proc).uid!==process.getuid?.())return false;
  const address="0100007F:"+port.toString(16).toUpperCase().padStart(4,"0");
  const sockets=readFileSync("/proc/net/tcp","utf8").split("\n").slice(1)
    .map(line=>line.trim().split(/\s+/)).filter(row=>row[1]===address&&row[3]==="0A").map(row=>"socket:["+row[9]+"]");
  const owned=readdirSync(join(proc,"fd")).flatMap(fd=>{
    try{return [readlinkSync(join(proc,"fd",fd))];}catch{return [];}
  });
  return sockets.length>0&&sockets.some(s=>owned.includes(s));
}
// Explicit local health check: global fetch may retain a startup proxy
// dispatcher even after the private launcher clears environment variables.
// A one-shot, non-proxy HTTP connection cannot follow redirects or reuse a
// socket to a different listener. Only a verified local PID may be probed.
export async function cloudHealth(pid:number,port:number,expectedInstance:string){
  if(!Number.isInteger(port)||port<1||port>65535||!ownsCloudListener(pid,port))return false;
  return new Promise<boolean>(resolve=>{
    let done=false;
    const finish=(value:boolean)=>{if(!done){done=true;clearTimeout(timer);resolve(value);}};
    const req=request({hostname:"127.0.0.1",port,path:"/api/health",method:"GET",agent:false},res=>{
      if(res.statusCode!==200){res.destroy();finish(false);return;}
      const chunks:Buffer[]=[];let size=0;
      res.on("data",(chunk:Buffer)=>{
        size+=chunk.length;
        if(size>4096){res.destroy();finish(false);return;}
        chunks.push(chunk);
      });
      res.once("error",()=>finish(false));
      res.once("end",()=>{
        try{
          const data=JSON.parse(Buffer.concat(chunks).toString("utf8"));
          finish(data.ok===true&&data.service==="opportunity-radar"&&data.instance===expectedInstance);
        }catch{finish(false);}
      });
    });
    const timer=setTimeout(()=>{req.destroy();finish(false);},2000);
    req.once("error",()=>finish(false));req.end();
  });
}
function verifyListener(pid:string,data:string,port:number){
  const args=readFileSync(join("/proc",pid,"cmdline"),"utf8").split("\0");
  if(!args[0]?.endsWith("/postgres")||!args.includes(data))throw new Error("数据库进程命令与运行目录不符");
  if(!ownsCloudListener(Number(pid),port))throw new Error("回环监听端口并非本专用数据库，拒绝发送认证");
}
function verifiedPostmaster(dir:string,m:CloudIdentity){
  const data=paths(dir).data;
  const [pid,home,started,port]=readCloudPrivate(join(data,"postmaster.pid")).split("\n");
  if(!/^[1-9]\d+$/.test(pid)||home!==data||!/^\d{1,12}$/.test(started)||port!==String(m.port))
    throw new Error("数据库进程路径或端口不一致，拒绝操作");
  verifyListener(pid,data,m.port);
  return {pid,started};
}
export async function cloudDbRunning(dir:string){
  const {m,data}=checkCluster(dir);
  if(!existsSync(join(data,"postmaster.pid")))return false;
  try{await command(dir,"pg_ctl","status","-D",data);}catch(e){if((e as {code?:number}).code===3)return false;throw e;}
  const {started}=verifiedPostmaster(dir,m);
  const actual=await psql(dir,m,"select current_setting('data_directory'),current_setting('listen_addresses'),current_setting('port'),current_setting('cluster_name'),current_setting('unix_socket_directories'),inet_server_addr(),floor(extract(epoch from pg_postmaster_start_time()))::bigint");
  const prefix=`${data}|127.0.0.1|${m.port}|${m.cluster}||127.0.0.1|`;
  if(actual!==prefix+started&&actual!==prefix+(Number(started)+1))
    throw new Error("已连接数据库不是该回环实例，拒绝操作");
  return true;
}
export async function startCloudDb(dir:string,port=cloudPort):Promise<CloudIdentity>{
  ensureCloudDir(dir);
  if(!validPort(port))throw new Error("云端测试数据库须使用独立高位端口");
  const {data,marker,pass}=paths(dir);
  const v=await command(dir,"pg_ctl","--version");
  if(!/PostgreSQL\) 17\./.test(v.stdout))throw new Error("需要 PostgreSQL 17");
  const fresh=!existsSync(data)&&!existsSync(marker)&&!existsSync(pass);
  if(fresh){
    const m:CloudIdentity={cluster:"radar_cloud_"+randomBytes(10).toString("hex"),port};
    const a=randomBytes(32).toString("hex"),u=randomBytes(32).toString("hex");
    writeCloudPrivate(marker,JSON.stringify(m)+"\n");
    writeCloudPrivate(pass,`127.0.0.1:${port}:*:${admin}:${a}\n127.0.0.1:${port}:*:${database}:${u}\n`);
    const pwfile=join(dir,"cloud-init-password");
    writeCloudPrivate(pwfile,a+"\n");
    try{
      await command(dir,"initdb","-D",data,"--no-locale","-E","UTF8","--auth-local=scram-sha-256","--auth-host=scram-sha-256","-U",admin,"--pwfile",pwfile,"--no-instructions");
    }finally{unlinkSync(pwfile);}
    writeFileSync(join(data,"postgresql.conf"),config(m),{mode:0o600});
    writeFileSync(join(data,"pg_hba.conf"),hba,{mode:0o600});
  }
  const {m}=checkCluster(dir);
  if(m.port!==port)throw new Error("专用实例的端口不符，未自动切换");
  const running=await cloudDbRunning(dir);
  if(!running){
    const log=join(data,"postgres.log");
    if(existsSync(log)){
      const st=lstatSync(log);
      if(!st.isFile()||st.uid!==process.getuid?.()||st.nlink!==1||(st.mode&0o777)!==0o600)throw new Error("数据库日志路径不安全");
    }
    await command(dir,"pg_ctl","start","-D",data,"-l",log,"-w","-t","30");
  }
  try{
    if(!await cloudDbRunning(dir))throw new Error("云端专用 PG17 未就绪");
    if(fresh){
      const u=passwords(dir,m).app;
      await privateSql(dir,m,`CREATE ROLE ${database} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${u}';\nCREATE DATABASE ${database} OWNER ${database};\n`);
    }
    if(await psql(dir,m,"select rolname from pg_database d join pg_roles r on d.datdba=r.oid where datname='opportunity_radar' and rolcanlogin and not rolsuper")!==database)
      throw new Error("专用库缺失或所有者不符；保留数据，不自动重建");
    return m;
  }catch(e){
    if(!running&&await cloudDbRunning(dir))await stopCloudDb(dir);
    throw e;
  }
}
export function connectCloudDb(dir:string):Db {
  const {m}=checkCluster(dir);
  verifiedPostmaster(dir,m);
  return postgres({host:"127.0.0.1",port:m.port,database,user:database,password:()=>{
    const current=checkCluster(dir);
    if(current.m.cluster!==m.cluster||current.m.port!==m.port)throw new Error("专用数据库身份已变化");
    verifiedPostmaster(dir,m);
    return passwords(dir,m).app;
  },ssl:false,
    max:6,connect_timeout:5,idle_timeout:60,target_session_attrs:"read-write",connection:{application_name:"opportunity_radar_cloud"},
    onnotice:()=>{},transform:{column:{from:postgres.toCamel}}});
}
export async function stopCloudDb(dir:string){
  if(!existsSync(paths(dir).data))return;
  if(!await cloudDbRunning(dir))return;
  await command(dir,"pg_ctl","stop","-D",paths(dir).data,"-m","fast","-w","-t","30");
}
export async function backupCloudDb(dir:string){
  if(!await cloudDbRunning(dir))throw new Error("先启动云端回环专用库");
  const {m}=checkCluster(dir),folder=join(dir,"backups");ensureCloudDir(folder);
  const target=join(folder,`radar-${new Date().toISOString().replaceAll(":","-")}-${randomUUID()}.dump`),tmp=target+".partial";
  writeCloudPrivate(tmp,"");
  try{
    verifiedPostmaster(dir,m);
    await command(dir,"pg_dump","-w","-Fc","-h","127.0.0.1","-p",String(m.port),"-U",database,"-d",database,"-f",tmp);
    renameSync(tmp,target);return target;
  }catch(e){unlinkSync(tmp);throw e;}
}
export async function restoreCloudBackup(dir:string,dump:string,port:number){
  // Only a new independent directory can be restored. Never roll an old
  // executable back into the already migrated database.
  if(existsSync(dir))throw new Error("恢复必须使用从未存在的独立目录");
  const st=lstatSync(dump);
  if(resolve(dump)!==dump||realpathSync.native(dump)!==dump||!st.isFile()||st.uid!==process.getuid?.()||st.nlink!==1||(st.mode&0o777)!==0o600)
    throw new Error("恢复备份必须为当前用户私有普通文件");
  const m=await startCloudDb(dir,port);
  try{
    verifiedPostmaster(dir,m);
    await command(dir,"pg_restore","--exit-on-error","--no-owner","--no-privileges","-h","127.0.0.1","-p",String(m.port),"-U",database,"-d",database,dump);
    return m;
  }catch(e){await stopCloudDb(dir);throw e;}
}
