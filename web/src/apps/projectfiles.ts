// The compose file and the .env of a project, as they are being edited: kept
// here rather than in their editors, which go away with each change of tab.
import { createRoot, createSignal, untrack } from "solid-js";
import { api, ApiError, baseName, type ComposeProject } from "../api";
import { confirmOverwrite } from "../fileops";
import { t } from "../i18n";
import { session } from "../state";
import { errText } from "../ui/form";
import { toast } from "../ui/overlays";

function createProjectFile(path: string, optional: boolean) {
  const [text, setText] = createSignal("");
  const [saved, setSaved] = createSignal("");
  const [loaded, setLoaded] = createSignal(false);
  const [missing, setMissing] = createSignal(false);
  const [error, setError] = createSignal("");
  // version of the file on disk that saved() matches
  let version = "";
  let reads = 0;
  const dirty = () => text() !== saved();

  return {
    path,
    text,
    setText,
    saved,
    dirty,
    loaded,
    /** not on the disk yet */
    missing,
    error,
    /** Read it again, unless it has changes to save. Resolves to its text. */
    async load(): Promise<string | undefined> {
      if (untrack(dirty)) return untrack(text);
      const n = ++reads;
      setLoaded(false);
      setError("");
      try {
        const f = await api.readVersion(path);
        if (n !== reads) return;
        version = f.version;
        setText(f.text);
        setSaved(f.text);
        setMissing(false);
        setLoaded(true);
        return f.text;
      } catch (e) {
        if (n !== reads) return;
        if (optional && e instanceof ApiError && e.status === 404) {
          version = "";
          setText("");
          setSaved("");
          setMissing(true);
          setLoaded(true);
          return "";
        }
        setError(t("ctr.openFailed", { file: path, error: errText(e) }));
      }
    },
    /** Resolves to false when the file changed on the disk and is left alone. */
    async save(): Promise<boolean> {
      const content = untrack(text);
      let expect: string | undefined = version || undefined;
      for (;;) {
        try {
          version = (await api.writeVersion(path, content, expect)).version;
          break;
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 412)) throw e;
          if (!(await confirmOverwrite(path, e.code))) return false;
          expect = undefined;
        }
      }
      setSaved(content);
      setMissing(false);
      toast(t("ctr.saved", { name: baseName(path) }));
      return true;
    },
  };
}

export type ProjectFile = ReturnType<typeof createProjectFile>;

const files = new Map<string, ProjectFile>();

// signing out doesn't reload the page: another account must not find the text
const key = (path: string) => `${untrack(session)?.user.name}:${path}`;

function projectFile(path: string, optional = false): ProjectFile {
  let f = files.get(key(path));
  if (!f) files.set(key(path), (f = createRoot(() => createProjectFile(path, optional))));
  return f;
}

export function composeFile(p: ComposeProject) {
  const f = p.file || "compose.yaml";
  return projectFile(f.startsWith("/") ? f : `${p.dir}/${f}`);
}

export const envFile = (p: ComposeProject) => projectFile(`${p.dir}/.env`, true);

/** forget the changes to a project's files that weren't saved */
export function forgetFiles(p: ComposeProject) {
  files.delete(key(composeFile(p).path));
  files.delete(key(envFile(p).path));
}
