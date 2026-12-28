import type { JudgeChat, JudgeRequest } from "./JudgeChat";
import { type Pick, type TokenProb, pickFrom, textOnly } from "./pick";
import { deadline } from "../deadline";

export interface LocalJudgeConfig {
  enabled: boolean;
  host: string;
  model: string;
  keepAlive: string;
  timeoutMs: number;
}

export const LOCAL_JUDGE_DEFAULTS = {
  host: "http://127.0.0.1:11434",
  model: "qwen3.5:4b",
  keepAlive: "30m",
  timeoutMs: 1500,
} as const;

export const LOCAL_GPU_LAYERS = (() => {
  const n = Number(process.env.PARTITA_LOCAL_GPU_LAYERS);
  return Number.isFinite(n) && n >= 0 ? n : 24;
})();
export const LOCAL_CTX = 8192;
export function ollamaOptions<T extends object>(extra: T): T & { num_gpu: number; num_ctx: number } {
  return { ...extra, num_gpu: LOCAL_GPU_LAYERS, num_ctx: LOCAL_CTX };
}

export function localJudgeConfig(env: NodeJS.ProcessEnv = process.env): LocalJudgeConfig {
  const n = Number(env.PARTITA_LOCAL_JUDGE_TIMEOUT_MS);
  return {
    enabled: env.PARTITA_LOCAL_JUDGE === "1",
    host: (env.PARTITA_LOCAL_JUDGE_HOST || LOCAL_JUDGE_DEFAULTS.host).replace(/\/+$/, ""),
    model: env.PARTITA_LOCAL_JUDGE_MODEL || LOCAL_JUDGE_DEFAULTS.model,
    keepAlive: env.PARTITA_LOCAL_JUDGE_KEEP_ALIVE || LOCAL_JUDGE_DEFAULTS.keepAlive,
    timeoutMs: Number.isFinite(n) && n > 0 ? n : LOCAL_JUDGE_DEFAULTS.timeoutMs,
  };
}

type Fetcher = typeof fetch;

export async function probeLocalJudge(
  cfg: LocalJudgeConfig,
  fetcher: Fetcher = fetch,
): Promise<{ ok: boolean; note: string; onGpu?: boolean }> {
  try {
    const d = deadline(Math.max(cfg.timeoutMs, 2000), "自检 ollama");
    let r: Response;
    try {
      r = await fetcher(`${cfg.host}/api/tags`, { signal: d.signal });
    } finally { d.done(); }
    if (!r.ok) return { ok: false, note: `ollama 回了 ${r.status}` };
    const j = await r.json() as { models?: { name?: string; model?: string }[] };
    const names = (j.models ?? []).map((m) => m.name || m.model || "").filter(Boolean);
    if (!names.length) return { ok: false, note: "ollama 在，但一个模型都没拉" };
    const hit = names.find((x) => x === cfg.model || x.startsWith(`${cfg.model}-`) || x.startsWith(`${cfg.model}`));
    if (!hit) return { ok: false, note: `没找到「${cfg.model}」；ollama 里现有：${names.slice(0, 6).join("、")}` };
    const gpu = await warmAndCheckGpu(cfg, fetcher);
    if (gpu === undefined) return { ok: true, note: `本机判断器就绪：${hit}` };
    return {
      ok: true, onGpu: gpu,
      note: gpu
        ? `本机判断器就绪：${hit}（已进显存）`
        : `本机判断器就绪：${hit}，但⚠【跑在 CPU 上，会慢十倍】——ollama 没认出显卡，重启一次 ollama 多半就好了`,
    };
  } catch (e) {
    return { ok: false, note: e instanceof Error && e.name === "AbortError" ? "ollama 没响应" : "ollama 没起来" };
  }
}

async function warmAndCheckGpu(cfg: LocalJudgeConfig, fetcher: Fetcher): Promise<boolean | undefined> {
  try {
    const d = deadline(120000, "预热本机模型");
    try {
      await fetcher(`${cfg.host}/api/chat`, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: d.signal,
        body: JSON.stringify({
          model: cfg.model, stream: false, think: false, keep_alive: cfg.keepAlive,
          messages: [{ role: "user", content: "hi" }], options: ollamaOptions({ num_predict: 1 }),
        }),
      });
    } finally { d.done(); }
    const r = await fetcher(`${cfg.host}/api/ps`);
    if (!r.ok) return undefined;
    const j = await r.json() as { models?: { name?: string; size?: number; size_vram?: number }[] };
    const m = (j.models ?? []).find((x) => (x.name || "").startsWith(cfg.model));
    if (!m || !m.size) return undefined;
    return (m.size_vram ?? 0) / m.size > 0.5;
  } catch { return undefined; }
}

export function makeLocalJudge(cfg: LocalJudgeConfig, fetcher: Fetcher = fetch): JudgeChat {
  return async (req: JudgeRequest): Promise<string> => {
    const d = deadline(cfg.timeoutMs, "本机判断");
    try {
      const r = await fetcher(`${cfg.host}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: d.signal,
        body: JSON.stringify({
          model: cfg.model,
          stream: false,
          think: false,
          keep_alive: cfg.keepAlive,
          ...(req.json ? { format: "json" } : {}),
          messages: [
            { role: "system", content: req.system },
            { role: "user", content: req.user },
          ],
          options: ollamaOptions({ temperature: req.temperature ?? 0, num_predict: req.maxTokens }),
        }),
      });
      if (!r.ok) throw new Error(`本机判断器回了 ${r.status}`);
      const j = await r.json() as { message?: { content?: string } };
      return (j.message?.content ?? "").trim();
    } finally { d.done(); }
  };
}

export function withFallback(
  primary: JudgeChat,
  backup: JudgeChat,
  onFallback?: (e: unknown) => void,
): JudgeChat {
  return async (req) => {
    try {
      return await primary(req);
    } catch (e) {
      onFallback?.(e);
      return backup(req);
    }
  };
}

export function makeLocalPicker(cfg: LocalJudgeConfig, fetcher: Fetcher = fetch) {
  return async function pick<T extends string>(
    req: { system: string; user: string; options: readonly T[]; fallback: T; topK?: number },
  ): Promise<Pick<T>> {
    const d = deadline(cfg.timeoutMs, "本机判断·取分布");
    try {
      const r = await fetcher(`${cfg.host}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: d.signal,
        body: JSON.stringify({
          model: cfg.model, stream: false, think: false, keep_alive: cfg.keepAlive,
          logprobs: true, top_logprobs: req.topK ?? 8,
          messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }],
          options: ollamaOptions({ temperature: 0, num_predict: 4 }),
        }),
      });
      if (!r.ok) throw new Error(`本机判断器回了 ${r.status}`);
      const j = await r.json() as {
        message?: { content?: string };
        logprobs?: { top_logprobs?: { token?: string; logprob?: number }[] }[];
      };
      for (const step of j.logprobs ?? []) {
        const tokens: TokenProb[] = (step.top_logprobs ?? [])
          .map((t) => ({ token: String(t.token ?? ""), p: Math.exp(Number(t.logprob ?? -Infinity)) }))
          .filter((t) => Number.isFinite(t.p));
        const got = pickFrom(tokens, req.options, req.fallback);
        if (got.from === "logprobs") return got;
      }
      const said = (j.message?.content ?? "").trim().toUpperCase();
      const hit = req.options.find((o) => said.includes(o.toUpperCase()));
      return textOnly(hit ?? req.fallback);
    } finally { d.done(); }
  };
}

export type LocalPicker = ReturnType<typeof makeLocalPicker>;
