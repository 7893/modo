import { EN_DICT, type LocaleDict, type LocaleKey } from "./en.ts";
import { ZH_DICT } from "./zh.ts";

export type Locale = "en" | "zh";
export const LANG_COOKIE = "modo_lang";

const DICTS: Record<Locale, LocaleDict> = {
  en: EN_DICT,
  zh: ZH_DICT,
};

export function normalizeLocale(raw: string | null | undefined): Locale | null {
  const v = (raw || "").trim().toLowerCase();
  if (v === "zh" || v === "zh-cn" || v === "zh-hans" || v === "zh-tw" || v === "zh-hk") return "zh";
  if (v === "en" || v.startsWith("en-")) return "en";
  return null;
}

function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return null;
}

export function resolveLocale(request: Request): { locale: Locale; explicit: Locale | null } {
  const url = new URL(request.url);
  const queryLang = normalizeLocale(url.searchParams.get("lang"));
  if (queryLang) return { locale: queryLang, explicit: queryLang };

  const cookieLang = normalizeLocale(readCookie(request.headers.get("cookie"), LANG_COOKIE));
  if (cookieLang) return { locale: cookieLang, explicit: null };

  const accept = (request.headers.get("accept-language") || "").toLowerCase();
  const zhPos = accept.indexOf("zh");
  const enPos = accept.indexOf("en");
  if (zhPos >= 0 && (enPos < 0 || zhPos < enPos)) {
    return { locale: "zh", explicit: null };
  }
  return { locale: "en", explicit: null };
}

export function getDict(locale: Locale): LocaleDict {
  return DICTS[locale] || EN_DICT;
}

export function createTranslator(locale: Locale) {
  const dict = getDict(locale);
  return function t(key: LocaleKey, vars?: Record<string, string | number>): string {
    let text = dict[key] ?? EN_DICT[key] ?? key;
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        text = text.replaceAll("{" + k + "}", String(v));
      }
    }
    return text;
  };
}

export function serializeClientI18n(locale: Locale): string {
  return JSON.stringify({ lang: locale, dict: getDict(locale) }).replace(/</g, "\\u003c");
}

export { EN_DICT, ZH_DICT, type LocaleDict, type LocaleKey };
