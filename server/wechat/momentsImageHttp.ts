import type http from "node:http";
import type Database from "better-sqlite3";
import { momentImageBytes } from "./momentsImages";

export function serveMomentImage(db: Database.Database | null,req: http.IncomingMessage,res: http.ServerResponse): void {
  const key=new URL(req.url ?? "/","http://x").searchParams.get("key") ?? "";
  const bytes=db ? momentImageBytes(db,key) : null;
  res.setHeader("Cache-Control","no-store");
  res.setHeader("X-Content-Type-Options","nosniff");
  if(!bytes) { res.statusCode=404; res.end(); return; }
  res.setHeader("Content-Type","image/jpeg");
  res.end(bytes);
}
