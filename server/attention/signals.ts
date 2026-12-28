export type SignalScope = "device" | "person";

export type Presence = "active" | "idle" | "unknown";

export interface PresenceReading {
  presence: Presence;
  note?: string;
}

export interface PresenceSource {
  name: string;
  scope: SignalScope;
  read(now: number): PresenceReading | null;
}

export interface PresenceVerdict {
  presence: Presence;
  source: string;
  scope: SignalScope | "none";
  note?: string;
  why: string;
}

const sources: PresenceSource[] = [];

let homeTurf = true;

export function setHomeTurf(v: boolean): void { homeTurf = v; }
export function isHomeTurf(): boolean { return homeTurf; }

export function registerPresenceSource(s: PresenceSource): () => void {
  sources.unshift(s);
  return () => {
    const i = sources.indexOf(s);
    if (i >= 0) sources.splice(i, 1);
  };
}

export function clearPresenceSources(): void { sources.length = 0; }

export function hasPersonSource(): boolean {
  return sources.some((s) => s.scope === "person");
}

function nothing(): PresenceVerdict {
  const why = sources.length === 0
    ? "一个来源都没登记"
    : `登记了 ${sources.length} 个来源（${sources.map((s) => s.name).join("、")}），但这会儿都说不准`;
  return { presence: "unknown", source: "none", scope: "none", why };
}

export function readPresence(now: number): PresenceVerdict {
  const ask = (scope: SignalScope): PresenceVerdict | null => {
    for (const s of sources) {
      if (s.scope !== scope) continue;
      try {
        const r = s.read(now);
        if (r && (r.presence === "active" || r.presence === "idle")) {
          return { presence: r.presence, source: s.name, scope, note: r.note, why: `${scope} 来源「${s.name}」` };
        }
      } catch {  }
    }
    return null;
  };

  const person = ask("person");
  if (person) return person;

  const device = ask("device");
  if (!device) return nothing();
  if (homeTurf) return device;

  return {
    presence: "unknown", source: device.source, scope: "device", note: device.note,
    why: `非主场，只有 device 级来源（「${device.source}」说 ${device.presence}）→ 说明不了人在干嘛`,
  };
}

export function presenceWords(v: PresenceVerdict): string {
  if (v.presence === "active") return `在忙（${v.source}）`;
  if (v.presence === "idle") return `没动静（${v.source}）`;
  return `不知道他在不在（${v.why}）`;
}

export function registerPersonDevicePresenceSources(read: () => {
  phoneScreenOn: boolean;
  phoneAt: number;
  watchOnWrist: boolean;
  watchAt: number;
  phoneMicSpeechAt?: number;
}): () => void {
  const src: PresenceSource = {
    name: "随身手机/手表",
    scope: "person",
    read(now) {
      const s = read();
      if (s.phoneScreenOn && s.phoneAt > 0 && now - s.phoneAt <= 3 * 60_000) {
        return { presence: "active", note: "手机刚刚亮屏在用" };
      }
      if (s.phoneMicSpeechAt && s.phoneMicSpeechAt > 0 && now - s.phoneMicSpeechAt <= 3 * 60_000) {
        return { presence: "active", note: "随身麦刚听到人在活动" };
      }
      if (s.watchOnWrist && s.watchAt > 0 && now - s.watchAt <= 10 * 60_000) {
        return { presence: "active", note: "手表佩戴中且体征新鲜" };
      }
      return null;
    },
  };
  return registerPresenceSource(src);
}
