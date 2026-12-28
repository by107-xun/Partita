export const HOST_TZ_AT_BOOT: string = (() => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai"; } catch { return "Asia/Shanghai"; }
})();

export const HOST_OFFSET_MIN_AT_BOOT: number = -new Date().getTimezoneOffset();
