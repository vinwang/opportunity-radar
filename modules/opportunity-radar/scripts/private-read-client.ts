import { constants,closeSync,fstatSync,lstatSync,openSync,readSync,realpathSync } from "node:fs";
import { createConnection } from "node:net";
import { request } from "node:http";
import { join } from "node:path";
import { cardPage,evidencePage,changePage,agentId } from "../agent-protocol.ts";
import type { z } from "zod";

const address="http://127.0.0.1:3170";
const maxResponse=256*1024;
const timeout=5000;
export const agentMarker="mcp-readonly.enabled";
class ReaderError extends Error {
  readonly status:number;
  constructor(status:number) { super("本机只读服务未完成请求");this.status=status; }
}
function runtime(dir:string) {
  const info=lstatSync(dir);
  if (!info.isDirectory()||realpathSync.native(dir)!==dir||info.uid!==process.getuid?.()||(info.mode&0o777)!==0o700)
    throw new ReaderError(403);
}
function privateValue(dir:string,name:string,max:number) {
  runtime(dir);
  const fd=openSync(join(dir,name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const s=fstatSync(fd,{bigint:true});
    if(!s.isFile()||s.uid!==BigInt(process.getuid?.()??-1)||s.nlink!==1n||(s.mode&0o777n)!==0o600n||s.size>BigInt(max))
      throw new ReaderError(403);
    const b=Buffer.alloc(max+1);
    const n=readSync(fd,b,0,b.length,null);
    if(n>max) throw new ReaderError(403);
    return {value:b.subarray(0,n).toString("utf8").trim(),generation:[s.dev,s.ino,s.mtimeNs,s.ctimeNs].join(":")};
  } finally { closeSync(fd); }
}
export function agentReadGeneration(dir:string) {
  try {
    const marker=privateValue(dir,agentMarker,16);
    return marker.value==="true"?marker.generation:null;
  } catch { return null; }
}
export const agentReadEnabled=(dir:string)=>agentReadGeneration(dir)!=null;
function controlRead(dir:string, command:"status"|"diagnostic") {
  runtime(dir);
  const path=join(dir,"control.sock");
  const s=lstatSync(path);
  if(!s.isSocket()||s.uid!==process.getuid?.()||s.nlink!==1||s.mode&0o077||realpathSync.native(path)!==path)
    throw new ReaderError(403);
  return new Promise<string>((resolve,reject)=>{
    const socket=createConnection({path},()=>socket.write(command));
    const chunks:Buffer[]=[];
    let bytes=0;
    const timer=setTimeout(()=>socket.destroy(new ReaderError(503)),command==="status"?2000:timeout);
    socket.on("data",(chunk:Buffer)=>{
      bytes+=chunk.length;
      if(bytes>(command==="status"?128:maxResponse)){socket.destroy(new ReaderError(503));return;}
      chunks.push(chunk);
    });
    socket.once("error",()=>{clearTimeout(timer);reject(new ReaderError(503));});
    socket.once("end",()=>{clearTimeout(timer);resolve(Buffer.concat(chunks).toString("utf8"));});
    socket.once("close",()=>{clearTimeout(timer);reject(new ReaderError(503));});
  });
}
export async function privateControlDiagnostics(dir:string) {
  const data=JSON.parse(await controlRead(dir,"diagnostic"));
  if(!data||typeof data!=="object"||Array.isArray(data))throw new ReaderError(503);
  return data as Record<string,unknown>;
}

// The only network hop is the existing numeric-loopback private listener.
// Node http with an explicit one-shot direct agent does not follow redirects
// or use a configured proxy. Callers never get a URL, method or header input.
function json(path:string,token?:string,body?:{access:string;scope:"reader"}) {
  return new Promise<Record<string,unknown>>((resolve,reject)=>{
    const data=body!==undefined?JSON.stringify(body):undefined;
    const req=request({host:"127.0.0.1",port:3170,agent:false,path,method:body!==undefined?"POST":"GET",
      headers:{"x-radar":"1",Accept:"application/json",...(token?{Authorization:"Bearer "+token}:{}),
        ...(data?{Origin:address,"Content-Type":"application/json","Content-Length":Buffer.byteLength(data)}:{})}},(res)=>{
      if(res.statusCode!==200) {
        reject(new ReaderError(res.statusCode??503));
        res.destroy();
        return;
      }
      if(!res.headers["content-type"]?.startsWith("application/json")) {res.destroy();reject(new ReaderError(503));return;}
      const chunks:Buffer[]=[];
      let bytes=0;
      res.on("data",(chunk:Buffer)=>{
        bytes+=chunk.length;
        if(bytes>maxResponse){res.destroy(new ReaderError(413));return;}
        chunks.push(chunk);
      });
      res.once("error",()=>reject(new ReaderError(503)));
      res.once("aborted",()=>reject(new ReaderError(503)));
      res.once("end",()=>{
        try {
          const parsed=JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if(!parsed||typeof parsed!=="object"||Array.isArray(parsed)) throw new Error();
          resolve(parsed);
        } catch { reject(new ReaderError(503)); }
      });
    });
    const timer=setTimeout(()=>req.destroy(new ReaderError(503)),timeout);
    req.once("close",()=>clearTimeout(timer));
    req.once("error",()=>reject(new ReaderError(503)));
    req.end(data);
  });
}
async function verifyService(dir:string) {
  const state=await controlRead(dir,"status");
  if(state!=="已启动 "+address&&state!=="采集进程离线，请重启")throw new ReaderError(503);
  const health=await json("/api/health");
  if(health.service!=="opportunity-radar"||typeof health.ok!=="boolean") throw new ReaderError(503);
}
function query(input:Record<string,number>) {
  return "?"+new URLSearchParams(Object.entries(input).map(([k,v])=>[k,String(v)]));
}
export type PrivateReader = ReturnType<typeof privateReader>;
export function privateReader(dir:string) {
  const pinnedGeneration=agentReadGeneration(dir);
  let token:string|undefined;
  let loggingIn:Promise<string>|undefined;
  const allowed=()=>{
    const generation=agentReadGeneration(dir);
    if(generation==null||generation!==pinnedGeneration) throw new ReaderError(403);
    return generation;
  };
  async function authenticate() {
    allowed();
    await verifyService(dir);
    const access=privateValue(dir,"登录码.txt",256).value;
    if(access.length<20) throw new ReaderError(403);
    const r=await json("/api/login",undefined,{access,scope:"reader"});
    if(r.ok!==true||typeof r.session!=="string"||!/^[a-f0-9]{64}$/.test(r.session)) throw new ReaderError(503);
    return r.session;
  }
  async function auth() {
    if(token) return token;
    if(!loggingIn) loggingIn=authenticate().then((id)=>{token=id;return id;}).finally(()=>{loggingIn=undefined;});
    return loggingIn;
  }
  async function read(path:string) {
    const generation=allowed();
    await verifyService(dir);
    const used=await auth();
    if(allowed()!==generation)throw new ReaderError(403);
    let result:Record<string,unknown>;
    try {result=await json(path,used);}
    catch(error) {
      if(!(error instanceof ReaderError)||error.status!==401) throw error;
      if(token===used) token=undefined;
      if(allowed()!==generation)throw new ReaderError(403);
      // A stale session gets one new login, never retry invalid credentials,
      // disabled access, an unavailable service, or any other failure.
      result=await json(path,await auth());
    }
    if(allowed()!==generation)throw new ReaderError(403);
    return result;
  }
  return {
    cards:(input:z.input<typeof cardPage>)=>read("/api/agent/cards"+query(cardPage.parse(input))),
    evidence:(id:number,input:z.input<typeof evidencePage>)=>read("/api/agent/cards/"+agentId.parse(id)+"/evidence"+query(evidencePage.parse(input))),
    brief:(id:number)=>read("/api/agent/cards/"+agentId.parse(id)+"/brief"),
    changes:(id:number,input:z.input<typeof changePage>)=>read("/api/agent/cards/"+agentId.parse(id)+"/changes"+query(changePage.parse(input))),
    diagnostics:()=>read("/api/diagnostics"),
  };
}
