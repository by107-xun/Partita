const WIN_PATH = /([A-Za-z]:)((?:\\{1,2}[^\\"\s,}\]:]+)+\\{0,2})/g;

export function escapeWinPaths(raw: string): string {
  return String(raw).replace(WIN_PATH, (_m, drive: string, rest: string) =>
    drive + rest.replace(/\\+/g, (bs) => (bs.length === 1 ? "\\\\" : bs)));
}

export function parseJudgeJson<T = unknown>(raw: string): T {
  const t = String(raw ?? "");
  try {
    return JSON.parse(escapeWinPaths(t)) as T;
  } catch {
    return JSON.parse(t) as T;
  }
}
