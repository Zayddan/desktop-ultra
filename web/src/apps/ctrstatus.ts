// What Docker says of a container ("Up 2 hours (healthy)", "Exited (0) 4 days
// ago"), in the interface's language. Health is left out: it has its own badge.
import { locale, t } from "../i18n";

const SPAN = /^(Less than an?|About an?|\d+) (second|minute|hour|day|week|month|year)s?$/;

function span(s: string): { n: number; unit: Intl.RelativeTimeFormatUnit } | null {
  const m = SPAN.exec(s);
  return m && { n: Number(m[1]) || 1, unit: m[2] as Intl.RelativeTimeFormatUnit };
}

export function dockerStatus(status: string): string {
  const s = status.replace(/\s*\((healthy|unhealthy|health: starting)\)/, "");
  let m = /^Up (.+?)( \(Paused\))?$/.exec(s);
  let at = m && span(m[1]);
  if (m && at) {
    const time = new Intl.NumberFormat(locale(), { style: "unit", unit: at.unit, unitDisplay: "long" }).format(at.n);
    return t("ctr.status.up", { time }) + (m[2] ? ` · ${t("widgets.state.paused")}` : "");
  }
  m = /^(Exited|Restarting) \((\d+)\) (.+) ago$/.exec(s);
  at = m && span(m[3]);
  if (m && at) {
    const ago = new Intl.RelativeTimeFormat(locale()).format(-at.n, at.unit);
    return t(m[1] === "Exited" ? "ctr.status.exited" : "ctr.status.restarting", { code: m[2], ago });
  }
  if (s === "Created") return t("widgets.state.created");
  if (s === "Dead") return t("widgets.state.dead");
  return s;
}
