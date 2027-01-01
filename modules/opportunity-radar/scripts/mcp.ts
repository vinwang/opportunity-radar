import { resolve } from "node:path";
import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { agentReadEnabled, privateReader } from "./private-read-client.ts";
import { buildReaderMcp } from "./mcp-server.ts";

// No private provider configuration, news-site settings, proxies or
// credentials are inherited or forwarded by this independent stdio entry.
for (const key of Object.keys(process.env))
  if (!["PATH","HOME","USER","LANG","LC_ALL","TMPDIR"].includes(key)) delete process.env[key];
const dir=resolve(import.meta.dirname,"../../../.data/opportunity-radar/runtime");
if(process.argv.length!==3||process.argv[2]!=="--read-only"||!agentReadEnabled(dir)) {
  process.stderr.write("未启用本机雷达只读 MCP；请先由使用者确认运行目录中的启用文件。\n");
  process.exitCode=1;
} else {
  try {
    const reader=privateReader(dir);
    await serveStdio(()=>buildReaderMcp(reader),{
      transport:new StdioServerTransport(process.stdin,process.stdout,{maxBufferSize:64*1024}),
      maxSubscriptions:0,
      onerror:()=>{process.stderr.write("本机雷达 MCP 协议错误。\n");},
    });
  } catch {
    process.stderr.write("本机雷达 MCP 未能启动。\n");
    process.exitCode=1;
  }
}
