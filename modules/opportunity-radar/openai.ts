export const DEFAULT_BASE_URL = "https://api.openai.com/v1";

export function validModel(value: string) {
  return /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(value) && !/^sk-/i.test(value);
}

// 只接受服务根路径，密钥和参数不能跟着地址进入设置、日志或审批记录。
export function normalizeBaseUrl(input: string): string | null {
  const s = input.trim();
  if (
    s.length > 512 ||
    !/^https:\/\/[a-z0-9.-]+(?::\d{1,5})?(?:\/[a-z0-9._~-]+)*\/*$/i.test(s) ||
    /\/(?:\.{1,2}(?:\/|$)|sk-)/i.test(s) ||
    !URL.canParse(s)
  )
    return null;
  const url = new URL(s);
  const host = url.hostname;
  if (
    !host.includes(".") ||
    !/[a-z]$/i.test(host) ||
    url.port === "0" ||
    /\.(?:local|localhost|internal|lan|corp|home|test|invalid|arpa|onion|private|intranet)$/i.test(host)
  )
    return null;
  const path = url.pathname.replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
  if (path.endsWith("/chat/completions")) return null;
  if (host === "api.openai.com" && !url.port && !path) return DEFAULT_BASE_URL;
  return url.origin + path;
}
