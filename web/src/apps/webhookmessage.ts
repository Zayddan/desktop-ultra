// A webhook's own JSON message: the same placeholders as the server
// (internal/monitor/template.go), to show what will be sent before saving.

import { t } from "../i18n";

export interface Placeholder {
  name: string;
  /** inserted escaped, between quotes; otherwise a JSON value of its own */
  text: boolean;
  hint: string;
}

export const PLACEHOLDERS: Placeholder[] = [
  { name: "title", text: true, hint: "One line: the host and what happened" },
  { name: "text", text: true, hint: "The details, one alert per line" },
  { name: "host", text: true, hint: "The server's name" },
  { name: "severity", text: true, hint: "critical, warning, resolved or info" },
  { name: "status", text: true, hint: "firing, resolved or test" },
  { name: "url", text: true, hint: "Desktop Ultra's address, when it is set" },
  { name: "time", text: true, hint: "When, as 2026-12-21T19:05:00Z" },
  { name: "timestamp", text: false, hint: "When, in seconds since 1970" },
  { name: "critical", text: false, hint: "true or false" },
  { name: "resolved", text: false, hint: "true or false" },
  { name: "alerts", text: false, hint: "The list of alerts: id, text, app, critical" },
];

export const STARTER = `{
  "title": "{{title}}",
  "text": "{{text}}",
  "host": "{{host}}",
  "severity": "{{severity}}",
  "url": "{{url}}",
  "time": "{{time}}",
  "alerts": {{alerts}}
}`;

export interface SampleMessage {
  host: string;
  title: string;
  text: string;
  critical: boolean;
  url: string;
  time: number;
  alerts: { id: string; text: string; app: string; critical?: boolean }[];
}

export function sample(host: string): SampleMessage {
  const text = "Container “web” stopped with error 1";
  return {
    host,
    title: `${host}: ${text}`,
    text: `${text} on ${host}.`,
    critical: true,
    url: location.origin,
    time: Math.floor(Date.now() / 1000),
    alerts: [{ id: "container:web", text, app: "containers", critical: true }],
  };
}

export function inString(before: string): boolean {
  let inside = false;
  let esc = false;
  for (const c of before) {
    if (esc) esc = false;
    else if (inside && c === "\\") esc = true;
    else if (c === '"') inside = !inside;
  }
  return inside;
}

const RE = /\{\{\s*([a-z]+)\s*\}\}/g;

/** the body the server would send, or why it can't */
export function render(tpl: string, m: SampleMessage): { body: string } | { error: string } {
  const values: Record<string, () => string> = {
    title: () => m.title,
    text: () => m.text,
    host: () => m.host,
    severity: () => (m.critical ? "critical" : "warning"),
    status: () => "firing",
    url: () => m.url,
    time: () => new Date(m.time * 1000).toISOString().replace(/\.\d+Z$/, "Z"),
    timestamp: () => String(m.time),
    critical: () => String(m.critical),
    resolved: () => "false",
    alerts: () => JSON.stringify(m.alerts),
  };
  let unknown = "";
  let unquoted = "";
  const out = tpl.replace(RE, (all, name: string, at: number) => {
    const p = PLACEHOLDERS.find((x) => x.name === name);
    if (!p) {
      unknown ||= all;
      return all;
    }
    if (p.text && !inString(tpl.slice(0, at))) unquoted ||= all;
    const v = values[name]();
    return p.text ? JSON.stringify(v).slice(1, -1) : v;
  });
  if (unknown) return { error: t("alerts.unknownPh", { name: unknown }) };
  if (unquoted) return { error: t("alerts.quotePh", { name: unquoted }) };
  try {
    return { body: JSON.stringify(JSON.parse(out), null, 2) };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const pos = Number(/position (\d+)/.exec(msg)?.[1]);
    const line = Number.isFinite(pos) ? out.slice(0, pos).split("\n").length : 0;
    return { error: line ? t("alerts.badJsonLine", { line, msg: msg.replace(/^JSON\.parse: /, "") }) : t("alerts.badJson", { msg: msg.replace(/^JSON\.parse: /, "") }) };
  }
}
