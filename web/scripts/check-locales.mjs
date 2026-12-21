// Checks web/src/locales against English: the same keys, the same {names},
// and every t("key") in the code has a text. Run by npm run build.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const src = new URL("../src/", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const dir = join(src, "locales");
const load = (f) => JSON.parse(readFileSync(join(dir, f), "utf8"));

const flat = (o, pre = "", out = new Map()) => {
  for (const [k, v] of Object.entries(o)) {
    const key = pre + k;
    if (typeof v === "string") out.set(key, v);
    else if ("other" in v) for (const [form, s] of Object.entries(v)) out.set(`${key}#${form}`, s);
    else flat(v, key + ".", out);
  }
  return out;
};
const names = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");

const problems = [];
const en = flat(load("en.json"));
const plain = (k) => k.split("#")[0];
const enKeys = new Set([...en.keys()].map(plain));

for (const f of readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "en.json")) {
  const other = flat(load(f));
  for (const [k, v] of other) {
    if (!enKeys.has(plain(k))) problems.push(`${f}: ${k} isn't in en.json`);
    else if (en.has(k) && names(en.get(k)) !== names(v)) problems.push(`${f}: ${k} uses {${names(v)}}, English uses {${names(en.get(k))}}`);
  }
  const has = new Set([...other.keys()].map(plain));
  for (const k of enKeys) if (!has.has(k)) problems.push(`${f}: ${k} has no translation`);
}

const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : /\.tsx?$/.test(f) ? [join(d, f)] : []));
for (const file of walk(src)) {
  for (const m of readFileSync(file, "utf8").matchAll(/\bt\("([\w.]+)"/g)) {
    if (!enKeys.has(m[1])) problems.push(`${file.slice(src.length)}: t("${m[1]}") has no text in en.json`);
  }
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`locales: ${enKeys.size} texts, all translated`);
