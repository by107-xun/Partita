import fs from "node:fs";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { type DecisionItemView, type DecisionMarkView, buildDecisionItems, decisionMarks, loggedOffers, saveDecisionMark } from "./decisionMarks";
import { readDecisions } from "./ownerDecisions";

export const MARKS_PAGE_PORT = 18767;
const MAX_BODY = 8192;

export interface PageDeps {
  items(): Promise<DecisionItemView[]>;
  marks(): Record<string, DecisionMarkView>;
  save: typeof saveDecisionMark;
  html: string;
}

export function trustedRequest(host: string | undefined, origin: string | undefined, port: number): boolean {
  const ok = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
  if (!host || !ok.has(host)) return false;
  if (!origin) return true;
  return [...ok].some((h) => origin === `http://${h}`);
}

function reply(res: http.ServerResponse, code: number, type: string, body: string): void {
  res.writeHead(code, { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(body);
}
const json = (res: http.ServerResponse, code: number, v: unknown) => reply(res, code, "application/json", JSON.stringify(v));

function readBody(req: http.IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    let body = "", tooBig = false;
    req.setEncoding("utf8");
    req.on("data", (c: string) => { body += c; if (body.length > MAX_BODY) tooBig = true; });
    req.on("end", () => resolve(tooBig ? null : body));
    req.on("error", () => resolve(null));
  });
}

export function makeHandler(deps: PageDeps, port: number): http.RequestListener {
  return async (req, res) => {
    try {
      if (!trustedRequest(req.headers.host, req.headers.origin, port)) return reply(res, 403, "text/plain", "只能从本机打开");
      const path = (req.url ?? "/").split("?")[0];
      if (req.method === "GET" && path === "/") return reply(res, 200, "text/html", deps.html);
      if (req.method === "GET" && path === "/sheet") return json(res, 200, { items: await deps.items(), marks: deps.marks() });
      if (req.method === "POST" && path === "/mark") {
        if (!/^application\/json/i.test(req.headers["content-type"] ?? "")) return json(res, 415, { ok: false, why: "格式不对" });
        const body = await readBody(req);
        if (body === null) return json(res, 413, { ok: false, why: "太长了" });
        let p: Record<string, unknown>;
        try { p = JSON.parse(body) as Record<string, unknown>; } catch { return json(res, 400, { ok: false, why: "格式不对" }); }
        const r = deps.save({ key: p.key, label: p.label, note: p.note, at: p.at });
        if (!r.ok) console.warn("[点头库] 没存上：", r.why);
        return json(res, r.ok ? 200 : 500, r);
      }
      return reply(res, 404, "text/plain", "没有这一页");
    } catch (e) {
      console.warn("[点头库] 出错：", e instanceof Error ? e.message : e);
      if (!res.headersSent) json(res, 500, { ok: false, why: "这边出错了，再试一次" });
    }
  };
}

function realDeps(): PageDeps {
  return {
    items: async () => buildDecisionItems(readDecisions(), await loggedOffers()),
    marks: decisionMarks,
    save: saveDecisionMark,
    html: fs.readFileSync(new URL("./decisionMarksPage.html", import.meta.url), "utf8"),
  };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const port = Number(process.env.PARTITA_MARKS_PORT) || MARKS_PAGE_PORT;
  const server = http.createServer(makeHandler(realDeps(), port));
  server.on("error", (e: NodeJS.ErrnoException) => {
    console.error(e.code === "EADDRINUSE" ? `点头库已经开着了：http://localhost:${port}/` : `点头库起不来：${e.message}`);
    process.exit(1);
  });
  server.listen(port, "127.0.0.1", () => console.log(`点头库：http://localhost:${port}/`));
}
