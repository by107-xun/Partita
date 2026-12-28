import { AVATAR_PORT } from "../../shared/protocol";
import type { MotionAssetCatalogEntry } from "../../shared/embodiment/AssetCapabilities";

export async function loadMotionAssetCatalog(modelId: string): Promise<MotionAssetCatalogEntry[]> {
  const response = await fetch(`http://localhost:${AVATAR_PORT}/__motion_catalog?modelId=${encodeURIComponent(modelId)}`);
  if (!response.ok) throw new Error(`motion catalog request failed (${response.status})`);
  const payload = await response.json() as { schemaVersion: 1; items: MotionAssetCatalogEntry[] };
  return payload.items ?? [];
}
