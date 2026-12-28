export const NO_AUTHORED_ASSET_MODE_QUERY = "noAuthoredAssets";

export function isNoAuthoredAssetMode(search: string): boolean {
  const value = new URLSearchParams(search).get(NO_AUTHORED_ASSET_MODE_QUERY)?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "on";
}
