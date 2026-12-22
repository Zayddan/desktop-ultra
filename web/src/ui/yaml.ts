// A small YAML colorizer (enough for compose files), and a way to find the line
// a docker compose error is about.

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const span = (cls: string, s: string) => (s ? `<span class="tk-${cls}">${esc(s)}</span>` : "");
/** ${VAR} inside a string or a plain value */
const withVars = (cls: string, s: string) =>
  s
    .split(/(\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*)/)
    .map((part, i) => (i % 2 ? span("var", part) : span(cls, part)))
    .join("");

const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#'"[\]{},:][^:#]*?)(\s*):(?=\s|$)/;
const NUMBER = /^[-+]?(?:\d[\d_]*(?:\.\d+)?(?:[eE][-+]?\d+)?|0x[0-9a-fA-F]+|0o[0-7]+|\.inf|\.nan)$/i;
const BOOL = /^(?:true|false|yes|no|on|off|null|~)$/i;

/** where a comment starts in a value: a # after a space, outside quotes */
function commentAt(s: string): number {
  let q = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === q) q = "";
    } else if (c === '"' || c === "'") {
      if (i === 0 || /\s/.test(s[i - 1])) q = c;
    } else if (c === "#" && (i === 0 || /\s/.test(s[i - 1]))) return i;
  }
  return -1;
}

function scalar(v: string): string {
  if (!v) return "";
  const lead = v.match(/^\s*/)![0];
  const core = v.slice(lead.length).replace(/\s+$/, "");
  const tail = v.slice(lead.length + core.length);
  let out: string;
  if (/^["']/.test(core)) out = withVars("str", core);
  else if (BOOL.test(core)) out = span("bool", core);
  else if (NUMBER.test(core)) out = span("num", core);
  else if (/^[|>][-+]?\d*$/.test(core)) out = span("punct", core);
  else if (/^[&*!]/.test(core)) {
    const m = core.match(/^(\S+)(.*)$/)!;
    out = span("anchor", m[1]) + scalar(m[2]);
  } else if (/^[[{]/.test(core)) out = core.split(/([[\]{},])/).map((p, i) => (i % 2 ? span("punct", p) : withVars("val", p))).join("");
  else out = withVars("val", core);
  return esc(lead) + out + esc(tail);
}

function valuePart(v: string): string {
  const c = commentAt(v);
  return c < 0 ? scalar(v) : scalar(v.slice(0, c)) + span("com", v.slice(c));
}

/** the text as HTML, one line per line */
export function highlightYaml(text: string): string {
  const out: string[] = [];
  let block = -1; // inside a | or > block: the column it must stay right of
  for (const line of text.split("\n")) {
    const indent = line.match(/^ */)![0].length;
    if (block >= 0) {
      if (!line.trim() || indent > block) {
        out.push(span("str", line));
        continue;
      }
      block = -1;
    }
    let rest = line.slice(indent);
    let html = esc(line.slice(0, indent));
    let col = indent;
    if (rest.startsWith("#")) {
      out.push(html + span("com", rest));
      continue;
    }
    if (/^(?:---|\.\.\.)(?:\s|$)/.test(rest)) {
      out.push(html + span("punct", rest.slice(0, 3)) + valuePart(rest.slice(3)));
      continue;
    }
    // list items, nested ones too ("- - a")
    let m: RegExpMatchArray | null;
    while ((m = rest.match(/^-(\s+|$)/))) {
      html += span("punct", "-") + esc(m[1]);
      col += m[0].length;
      rest = rest.slice(m[0].length);
    }
    if ((m = rest.match(KEY))) {
      html += span("key", m[1]) + esc(m[2]) + span("punct", ":");
      rest = rest.slice(m[0].length);
      if (/^\s*[|>][-+]?\d*\s*(#.*)?$/.test(rest)) block = col;
    }
    out.push(html + valuePart(rest));
  }
  return out.join("\n");
}

/** the 1-based line a docker compose / YAML error points at, if it says enough */
export function errorLine(msg: string, text: string): number | null {
  const n = msg.match(/\bline (\d+)\b/);
  if (n) return Number(n[1]);
  const path: string[] = [];
  const p = msg.match(/(?:^|[\s:'"])((?:services|volumes|networks|configs|secrets)(?:\.[\w.-]+)?)/);
  if (p) path.push(...p[1].split("."));
  else {
    const s = msg.match(/service "?([\w.-]+)"?/i);
    if (s) path.push("services", s[1]);
  }
  const extra = msg.match(/additional propert(?:y|ies) '?([\w.-]+)'?/i);
  if (extra) path.push(extra[1]);
  if (!path.length) return null;

  const lines = text.split("\n");
  let from = 0;
  let parent = -1;
  let found: number | null = null;
  for (const seg of path) {
    const re = new RegExp(`^(\\s*)(?:-\\s+)?["']?${seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']?\\s*:(?:\\s|$)`);
    let hit = -1;
    for (let i = from; i < lines.length; i++) {
      const l = lines[i];
      if (!l.trim() || /^\s*#/.test(l)) continue;
      const ind = l.match(/^ */)![0].length;
      if (i > from && ind <= parent) break; // left the parent's block
      const m = l.match(re);
      if (m && m[1].length > parent) {
        hit = i;
        parent = m[1].length;
        break;
      }
    }
    if (hit < 0) break;
    found = hit + 1;
    from = hit + 1;
  }
  return found;
}

/** the message without the parts a person doesn't need: the file's path, "yaml: line N:" */
export function cleanError(msg: string): string {
  return msg
    .replace(/^validating [^:]+:\s*/i, "")
    .replace(/^(?:yaml: )?line \d+:\s*/i, "")
    .replace(/^yaml:\s*/i, "")
    .trim();
}

/** a .env file: KEY=value lines and comments */
export function highlightEnv(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      if (/^\s*#/.test(line)) return span("com", line);
      const m = line.match(/^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_.-]*)(\s*=)(.*)$/);
      if (!m) return esc(line);
      return esc(m[1]) + span("key", m[2]) + span("punct", m[3]) + span("str", m[4]);
    })
    .join("\n");
}
