import { WebSocket } from "ws";
import type { FloorHolder } from "../floor";

export const clients = {
  activeClients: 0,
  petSocket: null as WebSocket | null,
  adminSockets: new Set<WebSocket>(),
  petSpeak: null as ((line: string) => void) | null,
  floorProbe: null as (() => FloorHolder) | null,
};
