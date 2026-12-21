// Packages, shared by Software Update, Packages and the Dock badge: the
// available updates, and the package manager's job (one at a time on the
// server), followed from here so every window shows the same progress.
import { createSignal } from "solid-js";
import { api, type DuUpdateInfo, type PackageJob, type UpdatesInfo } from "./api";
import { withAdmin } from "./admin";
import { toast, toastError } from "./ui/overlays";

const [info, setInfo] = createSignal<UpdatesInfo | null>(null);
export const updatesInfo = info;

// a newer Desktop Ultra, counted with the packages
const [duNewer, setDuNewer] = createSignal(false);
export function setDuUpdate(d: DuUpdateInfo) {
  setDuNewer(!!d.newer);
}

/** what the Dock shows on Software Update's icon */
export const updatesBadge = () => (info()?.updates.length ?? 0) + (duNewer() ? 1 : 0);

function checkDu() {
  api.duUpdate().then(setDuUpdate, () => {});
}

const [job, setJob] = createSignal<PackageJob | null>(null);
const [log, setLog] = createSignal<string[]>([]);
const [shown, setShown] = createSignal(false);
/** the current or last job */
export const packageJob = job;
/** its output, as far as it's been read */
export const packageJobLog = log;
/** the job card shows while a job runs, and after it until dismissed */
export const jobCardShown = () => shown() && !!job();
export const dismissJobCard = () => setShown(false);
export const jobRunning = () => !!job()?.running;

let loading: Promise<UpdatesInfo | null> | null = null;

export function loadUpdates(): Promise<UpdatesInfo | null> {
  loading ??= api
    .updates()
    .then((d) => {
      setInfo(d);
      if (d.job?.running) {
        if (!timer) {
          setJob(d.job);
          setShown(true);
          follow();
        }
      } else if (!job() && d.job) {
        setJob(d.job);
        // a failure is worth showing even if it happened elsewhere
        if (!d.job.success) setShown(true);
      }
      return d;
    })
    .catch(() => null)
    .finally(() => (loading = null));
  return loading;
}

let watching: ReturnType<typeof setInterval> | undefined;

/** keep the count fresh while the desktop is open (every 30 minutes) */
export function watchUpdates() {
  if (watching) return;
  // after the desktop is up; each time the page opens, Desktop Ultra too
  setTimeout(() => {
    loadUpdates();
    checkDu();
  }, 4000);
  watching = setInterval(() => {
    loadUpdates();
    checkDu();
  }, 30 * 60 * 1000);
}

const doneListeners = new Set<(j: PackageJob) => void>();
/** called when a job ends; returns the unsubscribe */
export function onJobDone(fn: (j: PackageJob) => void) {
  doneListeners.add(fn);
  return () => doneListeners.delete(fn);
}

export function jobLabel(j: PackageJob) {
  const p = j.packages ?? [];
  return p.length <= 3 ? p.join(", ") : `${p.slice(0, 2).join(", ")} and ${p.length - 2} more`;
}

let timer: ReturnType<typeof setTimeout> | undefined;
let failures = 0;

function follow() {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    try {
      const { job: j } = await api.packageJob(log().length);
      failures = 0;
      if (!j) {
        timer = undefined;
        return;
      }
      setJob(j);
      if (j.lines?.length) setLog((l) => [...l.slice(0, j.since), ...j.lines!]);
      if (j.running) return follow();
      timer = undefined;
      await loadUpdates();
      announce(j);
      doneListeners.forEach((fn) => fn(j));
    } catch {
      // the server may be restarting (an update of its libraries…): try again
      if (++failures < 120) follow();
      else timer = undefined;
    }
  }, 900);
}

function announce(j: PackageJob) {
  const what = jobLabel(j);
  if (!j.success) {
    const msg = {
      refresh: "Checking for updates failed.",
      upgrade: "Some updates couldn't be installed.",
      update: "Some updates couldn't be installed.",
      install: `Couldn't install ${what}.`,
      remove: `Couldn't remove ${what}.`,
    }[j.kind];
    toast(msg, "error");
    return;
  }
  if (j.kind === "refresh") {
    const n = info()?.updates.length ?? 0;
    toast(n ? `${n} update${n > 1 ? "s" : ""} available.` : "Your server is up to date.");
  } else if (j.kind === "install") toast(`Installed ${what}.`);
  else if (j.kind === "remove") toast(`Removed ${what}.`);
  else toast("Updates installed.");
}

/** start a job (asks for administrative access if needed); false if it didn't start */
export async function startPackageJob(kind: PackageJob["kind"], packages?: string[]): Promise<boolean> {
  try {
    const j = await withAdmin(() => api.startPackageJob(kind, packages));
    if (!j) return false;
    setJob(j);
    setLog([]);
    setShown(true);
    failures = 0;
    follow();
    return true;
  } catch (e) {
    toastError(e);
    return false;
  }
}

/** the whole output of a job that's over (a running one is followed) */
export async function loadFullJobLog() {
  if (jobRunning()) return;
  try {
    const r = await api.packageJob(0);
    setLog(r.job?.lines ?? []);
  } catch {
    /* the card says there's nothing */
  }
}
