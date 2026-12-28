import { randomUUID } from "node:crypto";

export function newRuntimeEventId(): string {
  return randomUUID();
}
