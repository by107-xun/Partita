export type LookKind =
  | "auto"
  | "manual"
  | "given";

let privateOn = false;
const privacyListeners: Array<(on: boolean) => void> = [];

export function onPrivacyChange(fn: (on: boolean) => void): () => void {
  privacyListeners.push(fn);
  return () => {
    const i = privacyListeners.indexOf(fn);
    if (i >= 0) privacyListeners.splice(i, 1);
  };
}

export function setPrivacy(on: boolean): void {
  const next = on === true;
  if (next === privateOn) return;
  privateOn = next;
  for (const fn of [...privacyListeners]) {
    try { fn(next); } catch {  }
  }
}

export function privacyOn(): boolean { return privateOn; }

let reported = false;
export function notePrivacyReported(): void { reported = true; }
export function privacyReported(): boolean { return reported; }

export function lookAllowed(kind: LookKind): boolean {
  if (kind === "given") return true;
  return !privateOn;
}

export function envAllowed(): boolean { return !privateOn; }

export function lookBlocked(): string {
  return "【看屏幕·隐私模式挡住了】主人开着隐私模式，你现在看不了他的屏幕。"
    + "用你自己的口气跟他说一声**是隐私模式挡的**（托盘菜单里可以关），"
    + "别装作看过，也别改去猜他屏幕上是什么。";
}
