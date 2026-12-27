// Times as the 24-hour setting says. state.ts gives the setting rather than
// being imported: it needs api.ts, which formats dates too.
import { locale } from "./i18n";

let is24 = () => false;
export function clockFrom(setting: () => boolean) {
  is24 = setting;
}

/** options with an hour (any) or a timeStyle */
export function timeFormat(options: Intl.DateTimeFormatOptions) {
  const make = (h24: boolean) =>
    new Intl.DateTimeFormat(locale(), { ...options, ...(options.hour ? { hour: h24 ? "2-digit" : "numeric" } : {}), hourCycle: h24 ? "h23" : "h12" });
  const made: { h24?: Intl.DateTimeFormat; h12?: Intl.DateTimeFormat } = {};
  return {
    format: (d: Date | number) => (is24() ? (made.h24 ??= make(true)) : (made.h12 ??= make(false))).format(d),
  };
}
