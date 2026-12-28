import fs from "node:fs";
import path from "node:path";
import { dataDir } from "../paths";
import { reloadLlmKeys } from "../llm";
import { syncProviderKeyStore } from "../modelRouter";

export type KeyProvider = "deepseek" | "siliconflow" | "dashscope" | "mimo";
export const PROVIDERS: Record<KeyProvider, { env: string; name: string; required: boolean; testUrl: string; why: string }> = {
  deepseek: { env: "DEEPSEEK_API_KEY", name: "DeepSeek", required: true, testUrl: "https://api.deepseek.com/models", why: "聊天、联网搜索、dsh 干活都用它" },
  siliconflow: { env: "SILICONFLOW_API_KEY", name: "硅基流动", required: false, testUrl: "https://api.siliconflow.cn/v1/models", why: "判断器的云端第一档（免费小模型），没有就直接用 DeepSeek；也能当云端克隆声音" },
  dashscope: { env: "DASHSCOPE_API_KEY", name: "阿里通义千问", required: false, testUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1/models", why: "通义千问文本/多模态与语音路由" },
  mimo: { env: "MIMO_API_KEY", name: "小米 MiMo", required: false, testUrl: "https://api.xiaomimimo.com/v1/models", why: "语音的云端克隆（限时免费）" },
};

export interface KeyView { provider: KeyProvider; name: string; required: boolean; why: string; set: boolean;  tail: string }

export function keyViews(env: NodeJS.ProcessEnv = process.env): KeyView[] {
  return (Object.keys(PROVIDERS) as KeyProvider[]).map((p) => {
    const v = env[PROVIDERS[p].env]?.trim() ?? "";
    return { provider: p, name: PROVIDERS[p].name, required: PROVIDERS[p].required, why: PROVIDERS[p].why, set: !!v, tail: v ? v.slice(-4) : "" };
  });
}

export function upsertEnv(text: string, name: string, value: string): string {
  const lines = text.split(/\r?\n/);
  const re = new RegExp(`^\\s*${name}\\s*=`);
  const kept = lines.filter((l) => !re.test(l));
  while (kept.length && kept[kept.length - 1] === "") kept.pop();
  if (value) kept.push(`${name}=${value}`);
  return kept.length ? kept.join("\n") + "\n" : "";
}

export function keyShapeOk(key: string): boolean {
  return /^[\x21-\x7e]{16,200}$/.test(key);
}

export async function testKey(provider: KeyProvider, key: string, fetcher: typeof fetch = fetch): Promise<{ ok: boolean; note: string }> {
  try {
    const r = await fetcher(PROVIDERS[provider].testUrl, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) });
    if (r.ok) return { ok: true, note: `${PROVIDERS[provider].name} 的 key 能用` };
    if (r.status === 401 || r.status === 403) return { ok: false, note: `${PROVIDERS[provider].name} 说这把 key 不对（${r.status}）` };
    return { ok: false, note: `${PROVIDERS[provider].name} 返回 ${r.status}，先没存` };
  } catch (e) {
    return { ok: false, note: `连不上 ${PROVIDERS[provider].name}（${e instanceof Error ? e.message : String(e)}），先没存` };
  }
}

const listeners: (() => void)[] = [];
export function onKeysChanged(fn: () => void): void { listeners.push(fn); }

export function userEnvFile(): string { return path.join(dataDir(), ".env"); }

export async function saveKey(provider: KeyProvider, key: string, opts: { fetcher?: typeof fetch; file?: string } = {}): Promise<{ ok: boolean; note: string }> {
  const p = PROVIDERS[provider];
  if (!p) return { ok: false, note: "不认识这个服务" };
  const k = key.trim();
  if (k && !keyShapeOk(k)) return { ok: false, note: "这串不像 key（有空格、换行，或者太短）" };
  if (k) {
    const t = await testKey(provider, k, opts.fetcher);
    if (!t.ok) return t;
  }
  const file = opts.file ?? userEnvFile();
  let text = "";
  try { text = fs.readFileSync(file, "utf8"); } catch {  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, upsertEnv(text, p.env, k), "utf8");
    fs.renameSync(`${file}.tmp`, file);
  } catch (e) { return { ok: false, note: `写不进 ${file}：${e instanceof Error ? e.message : String(e)}` }; }
  if (k) process.env[p.env] = k; else delete process.env[p.env];
  if (!opts.file) syncProviderKeyStore(provider, k);
  reloadLlmKeys();
  for (const fn of listeners) { try { fn(); } catch {  } }
  console.log(`[模型] ${p.name} 的 key ${k ? `换成了 …${k.slice(-4)}` : "删掉了"}（${file}）`);
  return { ok: true, note: k ? `${p.name} 的 key 存好了，已经在用` : `${p.name} 的 key 删掉了${p.required ? "（⚠ 它是必填的：聊天、搜索、干活会失败）" : ""}` };
}
