import { WebSocket } from "ws";
import type { FloorHolder } from "../floor";
import type { EmotionKey } from "../tts";

export interface PetSpeakOptions {
  emotion?: EmotionKey;
  replace?: boolean;
}

export const clients = {
  activeClients: 0,
  petSocket: null as WebSocket | null,
  adminSockets: new Set<WebSocket>(),
  petSpeak: null as ((line: string, opts?: PetSpeakOptions) => void) | null,
  floorProbe: null as (() => FloorHolder) | null,
};
