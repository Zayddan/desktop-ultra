// Schedules as cron writes them, in words and as the fields of a form. The
// server works out the next runs; its clock may not be the browser's, so
// times are shown in its zone.
import { timeFormat } from "../clock";
import { locale, t } from "../i18n";

const pad = (n: number | string) => String(n).padStart(2, "0");

// 2023-01-01 was a Sunday
export const dayName = (d: number, weekday: "long" | "short" = "long") => new Intl.DateTimeFormat(locale(), { weekday, timeZone: "UTC" }).format(Date.UTC(2023, 0, 1 + d));
const monthName = (m: number) => new Intl.DateTimeFormat(locale(), { month: "long", timeZone: "UTC" }).format(Date.UTC(2023, m - 1, 1));
const listOf = (l: string[]) => new Intl.ListFormat(locale()).format(l);

const timeOfDay = timeFormat({ hour: "2-digit", minute: "2-digit", timeZone: "UTC" });

/** Monday first */
export const WEEK = [1, 2, 3, 4, 5, 6, 0];

const MACROS: Record<string, string> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
};

const plain = (s: string) => {
  const l = s.trim().toLowerCase().replace(/\s+/g, " ");
  return MACROS[l] ?? l;
};

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** the days of a cron weekday field, when it is a plain list or range */
function weekdays(field: string): number[] | null {
  const days = new Set<number>();
  for (const part of field.split(",")) {
    const m = /^([a-z]{3}|[0-7])(?:-([a-z]{3}|[0-7]))?$/.exec(part);
    if (!m) return null;
    const num = (s: string) => (/\d/.test(s) ? Number(s) : DAYS.indexOf(s));
    const a = num(m[1]);
    const b = m[2] ? num(m[2]) : a;
    if (a < 0 || b < a) return null;
    for (let d = a; d <= b; d++) days.add(d % 7);
  }
  return WEEK.filter((d) => days.has(d));
}

export function describe(schedule: string): string {
  const s = plain(schedule);
  if (s === "@reboot") return t("schedule.reboot");
  const [mi, ho, dm, mo, dw] = s.split(/\s+/);
  const rest = `${dm} ${mo} ${dw}`;
  const num = (v: string) => /^\d+$/.test(v);
  let m: RegExpExecArray | null;
  if (rest === "* * *") {
    if (ho === "*") {
      if (mi === "*") return t("schedule.everyMinute");
      if ((m = /^\*\/(\d+)$/.exec(mi))) return t("schedule.everyMinutes", { count: Number(m[1]) });
      if (num(mi)) return Number(mi) ? t("schedule.hourlyAt", { minute: Number(mi) }) : t("schedule.hourly");
    }
    if (num(mi) && (m = /^\*\/(\d+)$/.exec(ho))) return t("schedule.everyHours", { count: Number(m[1]), minute: Number(mi) });
  }
  if (num(mi) && num(ho)) {
    const at = timeOfDay.format(Date.UTC(2023, 0, 1, Number(ho), Number(mi)));
    if (rest === "* * *") return t("schedule.daily", { at });
    if (dm === "*" && mo === "*") {
      const days = weekdays(dw);
      if (days) {
        const key = days.join();
        if (key === "1,2,3,4,5") return t("schedule.weekdays", { at });
        if (key === "6,0") return t("schedule.weekends", { at });
        return t("schedule.weekly", { days: listOf(days.map((d) => dayName(d))), at });
      }
    }
    if (num(dm) && dw === "*") {
      if (mo === "*") return t("schedule.monthly", { day: Number(dm), at });
      if (num(mo)) return t("schedule.yearly", { day: Number(dm), month: monthName(Number(mo)), at });
    }
  }
  return schedule;
}

/** one line of a systemd timer ("OnCalendar=Mon *-*-* 00:00:00") */
export function describeTimer(line: string): string {
  const [, kind, spec] = /^(On\w+)=(.*)$/.exec(line) ?? ["", "", line];
  if (/^OnUnit/.test(kind)) return t("schedule.every", { time: spec });
  if (/^On(Boot|Startup)/.test(kind)) return t("schedule.afterStart", { time: spec });
  const m = /^(?:(\S+) )?\*-(\*|\d+)-(\*|\d+) (\*|\d+):(\d+):00$/.exec(spec);
  if (!m) return spec;
  const n = (v: string) => (v === "*" ? v : String(Number(v)));
  const cron = [n(m[5]), n(m[4]), n(m[3]), n(m[2]), (m[1] ?? "*").toLowerCase().replaceAll("..", "-")].join(" ");
  const text = describe(cron);
  return text === cron ? spec : text;
}

export type Every = "minutes" | "hour" | "day" | "week" | "month" | "reboot" | "custom";

export interface ScheduleForm {
  every: Every;
  minutes: number;
  minute: number;
  time: string;
  days: number[];
  monthDay: number;
  custom: string;
}

export const MINUTES = [5, 10, 15, 20, 30];

export function toForm(schedule: string): ScheduleForm {
  const f: ScheduleForm = { every: "custom", minutes: 15, minute: 0, time: "03:00", days: [1], monthDay: 1, custom: schedule };
  const s = plain(schedule);
  let m: RegExpExecArray | null;
  if (s === "@reboot") return { ...f, every: "reboot", custom: "" };
  if ((m = /^\*\/(\d+) \* \* \* \*$/.exec(s)) && MINUTES.includes(Number(m[1]))) return { ...f, every: "minutes", minutes: Number(m[1]) };
  if ((m = /^(\d+) \* \* \* \*$/.exec(s))) return { ...f, every: "hour", minute: Number(m[1]) };
  if ((m = /^(\d+) (\d+) (\*|\d+) \* (\S+)$/.exec(s))) {
    const time = `${pad(m[2])}:${pad(m[1])}`;
    if (m[3] === "*" && m[4] === "*") return { ...f, every: "day", time };
    if (m[3] !== "*" && m[4] === "*") return { ...f, every: "month", time, monthDay: Number(m[3]) };
    const days = m[3] === "*" ? weekdays(m[4]) : null;
    if (days) return { ...f, every: "week", time, days };
  }
  return f;
}

export function fromForm(f: ScheduleForm): string {
  const [h, m] = (f.time || "00:00").split(":").map(Number);
  switch (f.every) {
    case "minutes":
      return `*/${f.minutes} * * * *`;
    case "hour":
      return `${f.minute} * * * *`;
    case "day":
      return `${m} ${h} * * *`;
    case "week":
      return `${m} ${h} * * ${[...f.days].sort().join(",")}`;
    case "month":
      return `${m} ${h} ${f.monthDay} * *`;
    case "reboot":
      return "@reboot";
    default:
      return f.custom.trim();
  }
}

/** the server's zone, when its clock doesn't read like the browser's */
export function otherZone(zone: string): string {
  const clock = (timeZone?: string) => new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "short", timeStyle: "short" }).format();
  return clock(zone) === clock() ? "" : zone;
}

/** "in 12 min", "Today at 03:00", "Tomorrow at 03:00", "Sat 2 January at 03:00" */
export function runAt(ms: number, zone: string): string {
  const mins = Math.round((ms - Date.now()) / 60_000);
  if (mins >= 0 && mins < 60) return mins < 1 ? t("schedule.now") : t("schedule.inMinutes", { n: mins });
  const dayOf = (at: number) => Date.parse(new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at));
  const days = Math.round((dayOf(ms) - dayOf(Date.now())) / 86_400_000);
  const time = timeFormat({ timeZone: zone, hour: "2-digit", minute: "2-digit" }).format(ms);
  if (days === 0) return t("time.todayAt", { time });
  if (days === 1) return t("schedule.tomorrowAt", { time });
  if (days === -1) return t("time.yesterdayAt", { time });
  const far = Math.abs(days) > 300;
  const day = new Intl.DateTimeFormat(locale(), { timeZone: zone, weekday: far ? undefined : "short", day: "numeric", month: "long", year: far ? "numeric" : undefined }).format(ms);
  return t("schedule.dayAt", { day, time });
}
