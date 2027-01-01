import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { cloudHealth } from "../scripts/cloud-db.ts";
import { mkdtempSync,rmSync,writeFileSync,chmodSync,unlinkSync,linkSync,symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { agentMarker,agentReadGeneration,privateReader } from "../scripts/private-read-client.ts";
import { checkedAddresses } from "../backend/collect-dns.ts";
import { fetchPublicText, validatePublicUrl } from "../backend/collect-net.ts";
import { checkedSource, limitScope } from "../backend/worker.ts";
import { validLink } from "../backend/schema.ts";

test("自定义来源的授权仅限公开内容，查询键与凭据不可进入链接", () => {
  const s = { kind: "rss", target: "https://www.example.org/feed", name: "示例", query: "" };
  assert.throws(() => checkedSource(s, false), /确认/);
  assert.equal(checkedSource({ ...s, authorized: true }, false).allowPublicDns, false);
  for (const site of [
    "https://x.com/i",
    "https://reddit.com/r/test",
    "https://t.me/s/test",
    "https://localhost/a",
    "https://127.0.0.1/feed",
    "https://abc.test/feed",
    "https://a:password@www.example.org/feed",
    "https://www.example.org:8000/data",
  ])
    assert.ok(validatePublicUrl(new URL(site)), site);
  for (const k of ["client_secret", "refresh_token", "api-token", "x-amz-signature", "cookie"]) {
    const url = "https://www.example.org/feed?" + k + "=x";
    assert.equal(validLink(url), false);
    assert.ok(validatePublicUrl(new URL(url)));
  }
  assert.ok(validLink("https://github.com/owner/repo/issues/1#issuecomment-42"));
  assert.equal(limitScope(s), limitScope({ kind: "json", target: "https://www.example.org/list" }));
  assert.notEqual(limitScope(s), limitScope({ kind: "rss", target: "https://second.example.org/list" }));
});
test("仅显式同意的测试网段可查公开 DNS；任何私网和混合地址必须停止", async () => {
  let lookups = 0;
  const query = async () => {
    lookups++;
    return ["1.1.1.1"];
  };
  for (const records of [
    ["127.0.0.1"],
    ["192.168.1.1"],
    ["198.18.1.1", "1.1.1.1"],
    ["3fff::1"],
    ["fc00::1"],
    ["169.254.169.254"],
  ]) {
    await assert.rejects(checkedAddresses("www.example.org", records, true, query));
  }
  await assert.rejects(checkedAddresses("www.example.org", ["198.18.1.1"], false, query));
  assert.equal(lookups, 0);
  assert.deepEqual(await checkedAddresses("www.example.org", ["198.18.1.1"], true, query), [{ address: "1.1.1.1", family: 4 }]);
  assert.equal(lookups, 1);
  await assert.rejects(checkedAddresses("www.example.org", ["198.18.1.1"], true, async () => ["1.1.1.1", "10.0.0.1"]));
});
test("公开来源不转发凭据或跟随跳转；验证墙不能误判空列表", async () => {
  const url = new URL("https://www.example.org/feed");
  const headers = (init?: RequestInit) => {
    assert.equal(init?.redirect, "manual");
    assert.equal(init?.credentials, "omit");
    const h = new Headers(init?.headers);
    for (const k of ["authorization", "x-goog-api-key", "cookie"]) assert.ok(!h.has(k));
  };
  for (const response of [
    new Response("", { status: 301, headers: { location: "https://www.example.org/final" } }),
    new Response("<title>Just a moment…</title>"),
  ]) {
    await assert.rejects(
      fetchPublicText(url, {
        youtubeKey: "not-a-real-key",
        fetcher: async (_, init) => {
          headers(init);
          return response;
        },
      }),
    );
  }
});

test("本机 Agent marker 需当前用户私有普通文件；权限或重建变化拒绝旧读取进程",async(t)=>{
  const dir=mkdtempSync(join(tmpdir(),"radar-marker-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const marker=join(dir,agentMarker);
  assert.equal(agentReadGeneration(dir),null);
  writeFileSync(marker,"true\n",{mode:0o600});
  const generation=agentReadGeneration(dir);
  assert.ok(generation);
  const reader=privateReader(dir);
  chmodSync(marker,0o644);
  assert.equal(agentReadGeneration(dir),null);
  chmodSync(marker,0o600);
  assert.notEqual(agentReadGeneration(dir),generation);
  await assert.rejects(reader.cards({})); // old generation cannot even reach a socket
  unlinkSync(marker);
  const other=join(dir,"other");
  writeFileSync(other,"true\n",{mode:0o600});
  linkSync(other,marker);
  assert.equal(agentReadGeneration(dir),null);
  unlinkSync(marker);
  symlinkSync(other,marker);
  assert.equal(agentReadGeneration(dir),null);
});


test("TCP 回环实例不查工作目录模型凭据，也不允许调用模型",async()=>{
  const {gptKeyReady,keyBaseUrl,gptJson}=await import("../backend/gpt.ts");
  const db={options:{host:["127.0.0.1"]}} as import("../backend/store.ts").Db;
  assert.equal(gptKeyReady(db),false);assert.equal(keyBaseUrl(db),null);
  await assert.rejects(gptJson(db,"gpt-4.1-mini",1,"demand","synthetic",{},()=>null),/隔离部署不发送/);
});

test("隔离健康探测直连已核验的回环进程，不跟重定向、拒绝错误实例及超大响应",{skip:process.platform!=="linux"},async()=>{
  const marker="radar_cloud_0123456789abcdef0123";
  let mode="ok",requests=0;
  const server=createServer((req,res)=>{
    requests++;assert.equal(req.url,"/api/health");
    if(mode==="redirect"){res.writeHead(302,{location:"https://example.org/unsafe"});res.end();return;}
    if(mode==="large"){res.end(" ".repeat(4100));return;}
    if(mode==="malformed"){res.end("{");return;}
    res.end(JSON.stringify({ok:mode!=="unready",service:"opportunity-radar",instance:mode==="wrong"?"other":marker}));
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  try{
    const address=server.address();
    assert.ok(address&&typeof address!=="string");
    assert.equal(await cloudHealth(process.pid,address.port,marker),true);
    for(mode of ["redirect","large","malformed","unready","wrong"]){
      assert.equal(await cloudHealth(process.pid,address.port,marker),false,mode);
    }
    assert.equal(requests,6);
  }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});
