import { lookup } from "node:dns/promises";
import { isIP, isIPv4, type LookupFunction } from "node:net";
import { Agent, request } from "undici";
import { z } from "zod";
import { ipv6Groups, isBlockedAddress } from "@aihot/backend/lib/url";

export const presetHosts = {
  network: "api.stackexchange.com",
  v2ex: "www.v2ex.com",
  firefox: "addons.mozilla.org",
  wordpress: "wordpress.org",
  appstore: "itunes.apple.com",
  ytfeed: "www.youtube.com",
  redditfeed: "www.reddit.com",
  linuxdo: "linux.do",
  bluesky: "public.api.bsky.app",
  producthunt: "www.producthunt.com",
} as const;
const publicApis = new Set([
  "api.github.com",
  "hn.algolia.com",
  "hacker-news.firebaseio.com",
  ...Object.values(presetHosts),
]);
const privateSuffix =
  /\.(?:local|localhost|localdomain|internal|lan|intranet|corp|home|test|example|invalid|onion|arpa|alt|private|localnet|home-network)$/i;

export function publicHost(host: string): boolean {
  if (!host.includes(".") || host.length > 253 || isIP(host) || privateSuffix.test(host)) return false;
  return (
    /^[a-z]/i.test(host.split(".").at(-1)!) && host.split(".").every((s) => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(s))
  );
}

const blocked = () => Object.assign(new Error("来源域名解析到非公网地址"), { code: "EBLOCKED" });

// 系统的透明代理可能只提供 RFC 2544 / RFC 5180 测试地址；这些地址本身一律不连接。
function benchmark(ip: string) {
  if (isIPv4(ip)) return /^198\.(18|19)\./.test(ip);
  const g = ipv6Groups(ip);
  return g?.[0] === 0x2001 && g[1] === 2 && g[2] === 0;
}

// 只固定 DNS 服务的连接 IP；Host、SNI、证书校验仍是 dns.google。
const dns = new Agent({
  allowH2: false,
  maxResponseSize: 32 * 1024,
  connect: {
    lookup: (host, opts, done) => {
      if (host !== "dns.google") return done(blocked(), []);
      const ip = "8.8.8.8";
      done(null, opts.all ? [{ address: ip, family: 4 }] : ip, 4);
    },
  },
});

async function queryPublicDns(host: string): Promise<string[]> {
  const { statusCode, body } = await request(`https://dns.google/resolve?name=${host}&type=A`, {
    dispatcher: dns,
    signal: AbortSignal.timeout(5000),
    method: "GET",
    headers: { Accept: "application/dns-json" },
  });
  if (statusCode !== 200) {
    await body.dump();
    throw blocked();
  }
  const { Answer } = z
    .object({
      Status: z.literal(0),
      Answer: z.array(z.object({ type: z.number(), data: z.string() })),
    })
    .parse(await body.json());
  return Answer.filter((r) => r.type === 1).map((r) => r.data);
}

export async function resolveBenchmark(host: string, local: string[], query = queryPublicDns, optedIn = false) {
  if (!publicHost(host) || (!optedIn && !publicApis.has(host)) || !local.length || !local.every(benchmark)) throw blocked();
  const ips = await query(host);
  if (!ips.length || ips.some((ip) => !isIPv4(ip) || isBlockedAddress(ip) || benchmark(ip))) throw blocked();
  return ips.map((address) => ({ address, family: 4 }));
}

// 连接时只使用本次查验的 IP。公网与私网或测试地址混合时整批拒绝，不重新解析挑选可用地址。
export async function checkedAddresses(host: string, addresses: string[], allowDns: boolean, query = queryPublicDns) {
  if (!publicHost(host) || !addresses.length) throw blocked();
  if (allowDns && addresses.every(benchmark)) return resolveBenchmark(host, addresses, query, true);
  if (
    addresses.some((ip) => {
      if (!isIP(ip) || isBlockedAddress(ip) || benchmark(ip)) return true;
      const g = isIPv4(ip) ? null : ipv6Groups(ip);
      return !!g && ((g[0] & 0xe000) !== 0x2000 || (g[0] === 0x3fff && (g[1] & 0xf000) === 0));
    })
  )
    throw blocked();
  return addresses.map((address) => ({ address, family: isIP(address) }));
}

// 系统 DNS 仅返回保留测试地址，且是预置公开源或使用者单独允许时，才把域名（不含路径和凭据）交给 DoH。
export function collectorLookup(mode: "preset" | "system" | "opt-in"): LookupFunction {
  return (host, options, done) => {
    if (!publicHost(host) || (mode === "preset" && !publicApis.has(host) && host !== "www.googleapis.com")) {
      return done(blocked(), []);
    }
    const allowDns = mode === "opt-in" || (mode === "preset" && publicApis.has(host));
    lookup(host, { all: true })
      .then((records) =>
        checkedAddresses(
          host,
          records.map((r) => r.address),
          allowDns,
        ),
      )
      .then(
        (list) => {
          const { family } = options;
          const candidates = family === 4 || family === 6 ? list.filter((a) => a.family === family) : list;
          if (!candidates.length) return done(blocked(), []);
          if (options.all) done(null, candidates);
          else done(null, candidates[0].address, candidates[0].family);
        },
        (error: Error) => done(error, []),
      );
  };
}
