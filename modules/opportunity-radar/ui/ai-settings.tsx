import { useState, type FormEvent } from "react";
import { DEFAULT_BASE_URL, normalizeBaseUrl, validModel } from "../openai.ts";
import { api, Modal, type Workspace } from "./shared.tsx";

export function AISettings({ w, close }: { w: Workspace; close: () => void }) {
  const ai = w.d.business!.ai!;
  // 后台轮询不能让已打开的表单悄悄接受别处保存的新版本。
  const [version] = useState(ai.version);
  const [cloud, choose] = useState(ai.provider === "openai");
  const [address, setAddress] = useState(cloud ? ai.baseUrl : (ai.keyBaseUrl ?? DEFAULT_BASE_URL));
  const baseUrl = normalizeBaseUrl(address);
  const [model, setModel] = useState(cloud ? ai.model : baseUrl === DEFAULT_BASE_URL ? "gpt-4.1-mini" : "");
  const [limit, cap] = useState("");
  const [approved, allow] = useState(false);
  const [saving, wait] = useState(false);
  const [error, fail] = useState("");
  const stale = version !== ai.version;
  const matched = !!baseUrl && (baseUrl === ai.keyBaseUrl || (baseUrl === DEFAULT_BASE_URL && ai.officialKeyReady));
  const blocked = !matched || ai.unknown > 0;
  const modelId = model.trim();
  const validLimit = /^(?:[1-9][0-9]?|100)$/.test(limit);
  const valid = cloud ? !blocked && approved && validModel(modelId) && validLimit : ai.provider !== "local";

  async function save(e: FormEvent) {
    e.preventDefault();
    if (saving || stale || !valid || error) return;
    wait(true);
    let saved = false;
    try {
      await api(
        "ai",
        cloud
          ? { provider: "openai", baseUrl, model: modelId, dailyLimit: Number(limit), approved, version }
          : { provider: "local", version },
      );
      saved = true;
      await w.refresh();
      close();
      w.toast(cloud ? "已启用兼容接口" : "已切回本机模型");
    } catch (err) {
      fail((saved ? "设置已保存，刷新失败。" : "") + (err as Error).message);
    } finally {
      wait(false);
    }
  }

  return (
    <Modal
      title="AI 设置"
      close={() => {
        if (!saving) close();
      }}
    >
      <form className="form" onSubmit={save}>
        <label>
          分析模型
          <select
            value={cloud ? "openai" : "local"}
            disabled={saving}
            onChange={(e) => {
              choose(e.target.value === "openai");
              allow(false);
              cap("");
            }}
          >
            <option value="local">本机 Qwen · 免费</option>
            <option value="openai">OpenAI 兼容接口 · 可能收费</option>
          </select>
        </label>
        {cloud ? (
          <>
            <label>
              Base URL
              <input
                required
                type="url"
                maxLength={512}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                disabled={saving}
                placeholder={DEFAULT_BASE_URL}
                value={address}
                onChange={(e) => {
                  setAddress(e.target.value);
                  allow(false);
                }}
              />
            </label>
            {baseUrl ? (
              <small>
                请求地址：<code>{baseUrl}/chat/completions</code>
              </small>
            ) : (
              <small role="alert">请输入公网 HTTPS 地址，不要包含密钥、账号或查询参数。</small>
            )}
            <div className="form-pair">
              <label>
                模型 ID
                <input
                  required
                  maxLength={128}
                  placeholder="例如 vendor/Model-Name"
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={saving}
                  value={model}
                  onChange={(e) => {
                    setModel(e.target.value);
                    allow(false);
                  }}
                />
              </label>
              <label>
                滚动 24 小时请求上限
                <input
                  required
                  type="number"
                  min={1}
                  max={100}
                  step={1}
                  placeholder="请输入 1–100"
                  disabled={saving}
                  value={limit}
                  onChange={(e) => {
                    cap(e.target.value);
                    allow(false);
                  }}
                />
              </label>
            </div>
            <p className="muted">
              过去 24 小时已用 {ai.used} 次{ai.provider === "openai" && "，当前上限 " + ai.dailyLimit + " 次"}。
              次数上限不是金额上限。计费不明时暂停调用。
            </p>
            {model && !validModel(modelId) && (
              <small role="alert">模型 ID 须以字母或数字开头，可含点、下划线、冒号、斜杠和短横线。请勿填写密钥。</small>
            )}
            {limit && !validLimit && <small role="alert">请输入 1 到 100 之间的整数。</small>}
            {matched ? (
              <small>已匹配该地址的密钥，保存时不会测试密钥或模型。</small>
            ) : baseUrl === DEFAULT_BASE_URL ? (
              <p className="muted">
                使用官方接口时，请将密钥保存到项目目录下的 <code>.data/opportunity-radar/runtime/openai.key</code>
                （权限 0600），然后刷新页面。使用其他服务商时，请先更改 Base URL。
              </p>
            ) : baseUrl ? (
              <div>
                <p className="muted">未匹配到此地址的密钥。在项目目录配置以下文件（权限 0600），保存后刷新页面。</p>
                <code>.data/opportunity-radar/runtime/openai-compatible.json</code>
                <pre>{JSON.stringify({ baseUrl, apiKey: "服务商密钥" }, null, 2)}</pre>
                <small>密钥仅用于指定地址。不会转发 OpenAI 官方密钥。</small>
              </div>
            ) : null}
            {ai.unknown > 0 && (
              <p className="error" role="alert">
                有 {ai.unknown} 次请求在途、被拒或计费待核，接口已暂停。运行 npm run radar -- billing 核对，或切回本机。
              </p>
            )}
            <label className="check confirm">
              <input
                type="checkbox"
                required
                checked={approved}
                disabled={blocked || saving}
                onChange={(e) => allow(e.target.checked)}
              />
              <span>
                我同意初筛、单项研究和调查选词向上述地址发送脱敏短摘或候选词，并承担可能的 API
                费用，包括采集后的自动分析。
              </span>
            </label>
          </>
        ) : (
          <p className="muted">
            {ai.localReady
              ? "Qwen 在本机分析，不向外部模型发送资料，不产生 API 费用。"
              : "本机模型不可用，保留规则筛选，不调用外部模型。"}
          </p>
        )}
        <small>保存设置不会发起模型调用。已有分析保留，已发出的请求无法撤回。</small>
        <footer>
          {(error || stale) && (
            <p role="alert" className="error">
              {error || "设置已在其他页面更改。"} 请关闭并刷新核对，不会自动重发。
            </p>
          )}
          <button className="text" type="button" disabled={saving} onClick={close}>
            取消
          </button>
          <button className="btn primary" type="submit" disabled={saving || !valid || stale || !!error}>
            {saving
              ? "保存中…"
              : cloud
                ? "保存并启用接口"
                : ai.provider === "local"
                  ? "已使用本机模型"
                  : "切回本机模型"}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
