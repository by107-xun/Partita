import { J4_AVATAR } from "../shared/j4Avatar";
import { AVATAR_PORT } from "../shared/protocol";
import { importedAvatars } from "./avatarSettings";

export interface AvatarOption { label: string; url: string }

export const BUILTIN_BY107_URL = J4_AVATAR.url;
export const BUILTIN_MOCHI_URL = "builtin://mochi/sprite.json";

export const AVATARS: AvatarOption[] = [
  { label: `${J4_AVATAR.label}（默认）`, url: J4_AVATAR.url },
  { label: "云团子（2D 示例）", url: BUILTIN_MOCHI_URL },
];

export const AVATAR_BASE = `http://localhost:${AVATAR_PORT}`;

export function getAvatarOptions(): AvatarOption[] {
  const imported = importedAvatars();
  return [...AVATARS, ...imported.map((it) => ({ label: it.label, url: `${AVATAR_BASE}/${it.rel}` }))];
}
