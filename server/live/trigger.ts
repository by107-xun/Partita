export const QUIET_RMS = 0.008;
export const PAUSE_MS = 350;
export const STALL_MS = 700;
export const MIN_TAIL = 5;
export const CONTEXT_CHARS = 80;

const ASKY = /什么|为什么|怎么|怎样|如何|哪|几个|几种|多少|是不是|是否|还是|有没有|能不能|会不会|对不对|谁/;
const NOT_ASKING = /什么的|没(有)?什么|那么|这么|怎么说|不管怎么|还是(?=要|得|会|挺|比较|很|在)|哪怕/g;
export const ASK_NEAR_END = 12;
const ENDS_ASKING = /吗$|(?<!然后|但是|那么|其实|所以|同时|就是|这个|那个|的话|首先|接着|另外)呢$/;

const OPEN_QUESTION = /(?:能不能|有没有|是不是|为什么要|如何去|可不可以)[？?]?\s*$/;
export function looksLikeQuestion(tail: string): boolean {
  const t = tail.replace(/[\s？?。！，,！]+/g, "");
  if (OPEN_QUESTION.test(t)) return false;
  if (/(?:能不能|能否|可不可以)(?:给大家|给我们|简单)?(?:解释|比较|分析|说明|举例|说说).{3,}/.test(t)) return true;
  if (/^(?:请|谁来|谁能|哪位同学)(?:大家)?(?:解释|分析|举例|比较|说说|说明).{3,}/.test(t)) return true;
  if (/^(?:为什么|如何|怎样).{4,32}$/.test(t)) return true;
  if (t.length < MIN_TAIL) return false;
  return ASKY.test(t.replace(NOT_ASKING, "").slice(-ASK_NEAR_END)) || ENDS_ASKING.test(t);
}

export function rmsOf(pcm: Int16Array): number {
  if (!pcm.length) return 0;
  let s = 0;
  for (let i = 0; i < pcm.length; i++) { const v = pcm[i] / 32768; s += v * v; }
  return Math.sqrt(s / pcm.length);
}

export interface RecognizerPort {
  feed(samples: Float32Array): void;
  partial(): string;
  endpoint(): boolean;
  reset(): void;
}

export interface Fired { tail: string; context: string; atMs: number }

export class QuestionWatcher {
  private audioMs = 0;
  private quietMs = 0;
  private lastText = "";
  private lastChangeMs = 0;
  private firedLen = 0;
  private done = "";
  private prefix = "";
  private prefixAt = 0;

  constructor(private readonly rec: RecognizerPort, private readonly rate = 16000, private readonly onSentence?: (text: string) => void) {}

  get heardMs(): number { return this.audioMs; }

  feed(pcm: Int16Array): Fired | null {
    const f = new Float32Array(pcm.length);
    for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 32768;
    this.rec.feed(f);
    this.audioMs += (pcm.length / this.rate) * 1000;
    this.quietMs = rmsOf(pcm) < QUIET_RMS ? this.quietMs + (pcm.length / this.rate) * 1000 : 0;

    const text = this.rec.partial();
    if (text !== this.lastText) { this.lastText = text; this.lastChangeMs = this.audioMs; }
    const endpoint = this.rec.endpoint();
    const paused = endpoint || this.quietMs >= PAUSE_MS || this.audioMs - this.lastChangeMs >= STALL_MS;
    if (this.audioMs - this.prefixAt > 3500) this.prefix = "";
    const tail = this.prefix + text.slice(this.firedLen);
    let out: Fired | null = null;
    if (paused && looksLikeQuestion(tail)) {
      out = { tail: tail.trim(), context: (this.done + text.slice(0, this.firedLen)).slice(-CONTEXT_CHARS), atMs: this.audioMs };
      this.firedLen = text.length;
      this.prefix = "";
    } else if (paused && !this.prefix && !OPEN_QUESTION.test(tail) && tail.replace(/\s+/g, "").length >= MIN_TAIL) {
      this.firedLen = text.length;
    }
    if (endpoint) {
      if (text.trim()) this.onSentence?.(text.trim());
      if (text.trim() && OPEN_QUESTION.test(tail)) {
        this.prefix = tail.slice(-32);
        this.prefixAt = this.audioMs;
      } else if (text.trim()) this.prefix = "";
      this.done = (this.done + text).slice(-CONTEXT_CHARS * 2);
      this.rec.reset();
      this.lastText = ""; this.firedLen = 0; this.lastChangeMs = this.audioMs;
    }
    return out;
  }
}
