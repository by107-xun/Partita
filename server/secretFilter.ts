const CODE_WORD = "验证码|校验码|动态码|动态密码|确认码|登录码|安全码|授权码|一次性密码|verification code|security code|login code|one[- ]time (?:code|password)|passcode|OTP";
const CODE = "(?=[A-Za-z0-9-]*\\d)[A-Za-z0-9][A-Za-z0-9-]{3,9}";
const AFTER_WORD = new RegExp(`(${CODE_WORD})((?:\\s+is\\b)?[^\\dA-Za-z，。！？\\n]{0,8}?)(${CODE})(?![A-Za-z0-9-])`, "gi");
const BEFORE_WORD = new RegExp(`(?<![A-Za-z0-9-])(${CODE})(\\s*[（(]?\\s*(?:是|为)?\\s*(?:您|你)?(?:的)?(?:本次)?(?:登录)?)(${CODE_WORD})`, "gi");
const SECRET_LINK = /https?:\/\/[^\s"'<>，。）)]*(?:reset|verify|verification|activate|magic|one-?time|token=|ticket=|otp=|passcode=|password|auth_?code=)[^\s"'<>，。）)]*/gi;

const COOKIE_SECRET_RE = /\b(SESSDATA|bili_jct|DedeUserID__ckMd5|sessionid_ss|sessionid|sid_tt|sid_guard|passport_csrf_token)\s*=\s*[^\s;"'`,\n]{6,}/gi;

export const CODE_MARK = "【已滤掉】";
export const LINK_MARK = "【链接已滤掉】";
export const COOKIE_MARK = "【登录态已滤掉】";

export const OTP_NOTICE_RE = new RegExp(`(?:${CODE_WORD}|登录确认|sign-in attempt)`, "i");
export function looksLikeOtpNotice(text: string): boolean {
  return !!text && OTP_NOTICE_RE.test(text);
}

export function filterSecrets(text: string): string {
  if (!text || process.env.PARTITA_SECRET_FILTER === "0") return text;
  return text
    .replace(SECRET_LINK, LINK_MARK)
    .replace(COOKIE_SECRET_RE, (_m, k: string) => `${k}=${COOKIE_MARK}`)
    .replace(AFTER_WORD, (_m, word: string, gap: string) => `${word}${gap}${CODE_MARK}`)
    .replace(BEFORE_WORD, (_m, _code: string, gap: string, word: string) => `${CODE_MARK}${gap}${word}`);
}
