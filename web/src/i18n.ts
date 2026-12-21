// The interface's languages. The language is settled before anything is
// drawn, and changing it reloads the page: no window ends up half in one
// language, half in the other.
import en from "./locales/en.json";

export type Locale = "en" | "fr";
export type LanguagePref = "auto" | Locale;

/** each language in its own name */
export const LOCALES: { id: Locale; name: string }[] = [
  { id: "en", name: "English" },
  { id: "fr", name: "Français" },
];

type Messages = { [key: string]: string | Messages };

const loaders: Record<Exclude<Locale, "en">, () => Promise<{ default: Messages }>> = {
  fr: () => import("./locales/fr.json"),
};

let current: Locale = "en";
let requested: Locale = "en";
let messages: Messages = en;

export const locale = () => current;
/** what the page was drawn for, even if that language failed to load */
export const requestedLocale = () => requested;

/** the language a preference means here: "auto" follows the browser */
export function resolveLocale(pref: string | undefined): Locale {
  if (pref && LOCALES.some((l) => l.id === pref)) return pref as Locale;
  for (const tag of navigator.languages ?? [navigator.language]) {
    const base = tag.toLowerCase().split("-")[0];
    const hit = LOCALES.find((l) => l.id === base);
    if (hit) return hit.id;
  }
  return "en";
}

/** the language the browser last used, kept with the look of the sign-in screen (state.ts) */
export function cachedLanguage(): string | undefined {
  try {
    return JSON.parse(localStorage.getItem("desktop-ultra.look") ?? "{}").language;
  } catch {
    return undefined;
  }
}

export async function setupLocale(pref: string | undefined) {
  const want = resolveLocale(pref);
  requested = want;
  if (want !== "en") {
    try {
      messages = (await loaders[want]()).default;
    } catch {
      return; // offline mid-update: English is built in
    }
  }
  current = want;
  document.documentElement.lang = want;
}

function lookup(dict: Messages, key: string): string | Messages | undefined {
  let v: string | Messages | undefined = dict;
  for (const part of key.split(".")) {
    if (!v || typeof v === "string") return undefined;
    v = v[part];
  }
  return v;
}

export type Vars = Record<string, string | number>;

let plurals: Intl.PluralRules | undefined;
let numbers: Intl.NumberFormat | undefined;

/**
 * The text for key, in the interface's language, or in English when it has
 * no translation yet. {name} is replaced by vars.name; a text that depends on
 * a number is { one, other } and picks by vars.count.
 */
export function t(key: string, vars?: Vars): string {
  let v = lookup(messages, key) ?? lookup(en, key);
  if (v && typeof v === "object") {
    plurals ??= new Intl.PluralRules(current);
    const form = plurals.select(Number(vars?.count ?? 0));
    v = (v[form] ?? v.other) as string | Messages | undefined;
  }
  if (typeof v !== "string") return key;
  if (!vars) return v;
  numbers ??= new Intl.NumberFormat(current);
  return v.replace(/\{(\w+)\}/g, (m, name: string) => {
    const x = vars[name];
    return x === undefined ? m : typeof x === "number" ? numbers!.format(x) : x;
  });
}

/** whether key has a text, in this language or in English */
/** the text around {slot}, for a sentence whose slot is markup rather than text */
export function tAround(key: string, slot: string, vars?: Vars): [string, string] {
  const mark = "\u0000";
  const [before, after = ""] = t(key, { ...vars, [slot]: mark }).split(mark);
  return [before, after];
}

export const hasText = (key: string) => typeof (lookup(messages, key) ?? lookup(en, key)) !== "undefined";

/** from texts an app gives by language code, the ones for the interface's language */
export function pickTranslation<T>(by: Record<string, T> | undefined): T | undefined {
  if (!by) return undefined;
  if (by[current]) return by[current];
  const key = Object.keys(by).find((k) => k.toLowerCase().split("-")[0] === current);
  return key ? by[key] : undefined;
}
