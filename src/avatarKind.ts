import { J4_AVATAR } from "../shared/j4Avatar";

export type AvatarKind = "j4" | "live2d" | "iki" | "sprite" | "vrm" | "gltf" | "pmx";

/** Keep shape dispatch in one place so new renderers do not grow URL checks across the app. */
export function avatarKindOf(url: string): AvatarKind {
  const clean = url.split(/[?#]/, 1)[0].toLowerCase();
  if (clean === J4_AVATAR.url) return "j4";
  if (clean.endsWith("sprite.json")) return "sprite";
  if (clean.endsWith(".iki") || clean.endsWith(".iki.json")) return "iki";
  if (clean.endsWith(".vrm")) return "vrm";
  if (clean.endsWith(".pmx")) return "pmx";
  if (clean.endsWith(".glb") || clean.endsWith(".gltf")) return "gltf";
  return "live2d";
}

export function isThreeAvatar(kind: AvatarKind): boolean {
  return kind === "vrm" || kind === "gltf";
}
