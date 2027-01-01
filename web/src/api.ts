// Thin client for the desktop-ultra API. Every request goes to the daemon,
// which forwards session requests to the user's worker process.
import { hasText, pickTranslation, t, type Vars, locale } from "./i18n";
import { timeFormat } from "./clock";
import type { UploadItem, UploadPart } from "./upload";

export interface UserInfo {
  name: string;
  uid: string;
  gid: string;
  home: string;
  shell: string;
  fullName: string;
}

export interface SessionInfo {
  user: UserInfo;
  hostname: string;
  os: string;
  version: string;
  dev: boolean;
}

export interface Entry {
  name: string;
  path: string;
  dir: boolean;
  link: boolean;
  target?: string;
  broken?: boolean;
  size: number;
  mode: string;
  mtime: number;
}

/** no file: a folder */

export interface ServerClock {
  zone: string;
  abbr: string;
  offset: number;
  now: number;
  ntp?: boolean;
  synced?: boolean;
}

export interface Listing {
  path: string;
  parent: string;
  entries: Entry[];
}

export interface PackageUpdate {
  name: string;
  arch: string;
  from: string;
  to: string;
  origin: string;
  security: boolean;
  summary: string;
}

export interface PackageJob {
  /** refresh: check for updates; upgrade: update everything; update, install, remove: these packages */
  kind: "refresh" | "upgrade" | "update" | "install" | "remove";
  packages?: string[];
  running: boolean;
  success: boolean;
  exitCode: number;
  started: number;
  finished: number;
  phase: string;
  /** -1: unknown */
  percent: number;
  lines?: string[];
  since: number;
  total: number;
}

export interface Package {
  name: string;
  arch?: string;
  version?: string;
  summary: string;
  size?: number;
  installed: boolean;
  /** installed on purpose, not as a dependency */
  manual?: boolean;
}

export interface PackagePlan {
  install: { name: string; version?: string }[];
  upgrade: { name: string; version?: string }[];
  remove: { name: string; version?: string }[];
  warnings?: string[];
}

export interface UpdatesInfo {
  /** "apt", "dnf", or "" when the package manager isn't supported */
  manager: string;
  updates: PackageUpdate[];
  lastCheck: number;
  rebootRequired: boolean;
  rebootPackages?: string[];
  job?: PackageJob | null;
}

export interface DockerInfo {
  installed: boolean;
  /** false: installed, but the daemon isn't running */
  running?: boolean;
  /** direct: this account may use Docker; admin: through administrative access */
  access?: "direct" | "admin";
  /** administrative access is needed and locked */
  locked?: boolean;
  version?: string;
  error?: string;
}

export interface ContainerPort {
  ip?: string;
  private: number;
  public?: number;
  type: string;
}

export interface Container {
  id: string;
  name: string;
  image: string;
  imageId: string;
  command: string;
  created: number;
  /** running, exited, paused, restarting, created, dead */
  state: string;
  status: string;
  health?: string;
  ports: ContainerPort[];
  project?: string;
  service?: string;
  workingDir?: string;
  /** the project's compose files, comma-separated */
  configFiles?: string;
  /** stopped on an error, rather than by someone */
  failed?: boolean;
}

export interface ComposeProject {
  name: string;
  dir: string;
  /** absolute, or relative to dir (default compose.yaml) */
  file?: string;
}

export interface DuUpdateInfo {
  current: string;
  dev: boolean;
  latest?: { version: string; published: string; url: string; notes?: string };
  newer?: boolean;
  error?: string;
  checked?: number;
  job?: ComposeJob;
}

export interface ComposeJob {
  project: string;
  action: string;
  running: boolean;
  success: boolean;
  exitCode: number;
  started: number;
  finished?: number;
  lines: string[];
  since: number;
  total: number;
}

export interface RunSpec {
  image: string;
  name?: string;
  ports?: { host: number; container: number; proto?: "tcp" | "udp" }[];
  mounts?: { source: string; target: string; readOnly?: boolean }[];
  env?: string[];
  restart?: "no" | "always" | "unless-stopped" | "on-failure";
  network?: string;
}

export interface ContainerDetails {
  id: string;
  name: string;
  image: string;
  imageId: string;
  created: number;
  startedAt: number;
  finishedAt: number;
  state: string;
  exitCode: number;
  error: string;
  restartCount: number;
  restartPolicy: string;
  cmd: string[] | null;
  entrypoint: string[] | null;
  env: string[] | null;
  labels: Record<string, string> | null;
  tty: boolean;
  workingDir: string;
  user: string;
  health?: string;
  mounts: { type: string; name?: string; source: string; destination: string; readOnly: boolean }[];
  networks: { name: string; ip?: string }[];
  /** the image it ran before its update, when it's still there */
  previous?: { id: string; created: number; version?: string };
}

export interface ContainerStats {
  /** percent of all cores, 0-100 */
  cpu: number;
  mem: number;
  memLimit: number;
  rx: number;
  tx: number;
}

export interface LogLine {
  t: number;
  err?: boolean;
  text: string;
  /** in a project's logs */
  service?: string;
}

export interface ImageUpdates {
  /** Unix ms, 0 when never */
  checked: number;
  running: boolean;
  /** container id -> its state; one that isn't there wasn't checked */
  containers: Record<string, "update" | "current" | "unknown">;
  /** image -> why it couldn't be checked */
  errors?: Record<string, string>;
}

export type ComposeAction = "up" | "update" | "redeploy" | "down" | "pull" | "restart" | "stop";

export interface DockerImage {
  id: string;
  tags: string[];
  size: number;
  created: number;
  containers: number;
  /** the containers that can go back to it */
  keptFor?: string[];
}

export interface ImagePull {
  image: string;
  running: boolean;
  error?: string;
  started: number;
  finished?: number;
}

export interface DockerVolume {
  name: string;
  driver: string;
  mountpoint: string;
  created: number;
  /** -1: unknown */
  size: number;
  containers: number;
  project?: string;
  anonymous: boolean;
}

export interface NetworkMember {
  id: string;
  name: string;
  ip?: string;
  running: boolean;
  project?: string;
}

export interface DockerNetwork {
  id: string;
  name: string;
  driver: string;
  subnets: string[];
  gateways: string[];
  internal: boolean;
  /** Docker's own: it can't be removed */
  builtin: boolean;
  project?: string;
  /** running or stopped */
  containers: NetworkMember[];
}

export interface SysInfo {
  hostname: string;
  os: string;
  kernel: string;
  arch: string;
  cpu: string;
  cpus: number;
  uptime: number;
  load: number[] | null;
  memTotal: number;
  memAvailable: number;
  diskTotal: number;
  diskFree: number;
}

export interface Service {
  name: string;
  description: string;
  load: string;
  active: string;
  sub: string;
  state: string;
  preset: string;
}

/** something the server runs on a schedule: a task made in Desktop Ultra,
 *  another systemd timer, or a cron job */
export interface Task {
  id: string;
  kind: "task" | "timer" | "cron";
  name: string;
  command: string;
  user: string;
  /** as cron writes it */
  schedule?: string;
  /** as systemd writes it */
  timers?: string;
  enabled: boolean;
  canToggle: boolean;
  next?: number;
  last?: number;
  finished?: number;
  running?: boolean;
  /** "success", "stopped", or systemd's word for the failure; none when unknown */
  result?: string;
  exitCode?: number;
  unit?: string;
  /** the account whose crontab it is in */
  crontab?: string;
  file?: string;
  line?: number;
  version?: string;
  /** a cron job's command, to run it outside cron */
  script?: string;
}

export interface TaskList {
  tasks: Task[];
  zone: string;
  me: string;
  allCrontabs: boolean;
  systemd: boolean;
}

export interface CronChange {
  account: string;
  version: string;
  line: number;
  delete?: boolean;
  name?: string;
  schedule?: string;
  command?: string;
  enabled?: boolean;
}

/** `systemctl show` properties (plus UnitFile, the unit's text). */
export type ServiceDetail = Record<string, string | number | undefined> & {
  Id: string;
  ActiveState: string;
  SubState: string;
  UnitFileState?: string;
  UnitFile?: string;
  /** how it is changed: its own file, or an override beside a package's */
  Editing?: "file" | "override";
  EditText?: string;
  EditVersion?: string;
};

export interface JournalEntry {
  cursor: string;
  time: number;
  priority: number;
  unit?: string;
  ident?: string;
  pid?: string;
  message: string;
}

export interface JournalResult {
  entries: JournalEntry[];
  cursor: string;
  limited: boolean;
}

export interface JournalQuery {
  unit?: string;
  priority?: number;
  since?: string;
  cursor?: string;
  lines?: number;
  grep?: string;
  boot?: boolean;
}

export interface Process {
  pid: number;
  ppid: number;
  uid: number;
  user: string;
  name: string;
  command: string;
  state: string;
  /** percent of all cores, 0-100 */
  cpu: number;
  rss: number;
  threads: number;
  start: number;
}

export interface ProcessDetails {
  process: Process;
  /** from the oldest ancestor down to its parent */
  parents: Process[];
  children: Process[];
  /** its systemd service; userUnit: one of the user's own, not the system's */
  unit?: string;
  userUnit?: boolean;
  /** the id of the Docker container it runs in */
  container?: string;
  /** only for one's own processes */
  exe?: string;
  cwd?: string;
}

export interface ProcSnapshot {
  time: number;
  cpu: number;
  cpus: number;
  memTotal: number;
  memUsed: number;
  swapTotal: number;
  swapUsed: number;
  load: number[] | null;
  processes: Process[];
}

/** in °C; what the server has no sensor for is missing */
export interface Temps {
  cpu?: number;
  gpus: { name: string; temp: number }[];
}

export interface AdminStatus {
  unlocked: boolean;
  root: boolean;
  likely: boolean;
  /** only when probed: sudo works without a password */
  nopasswd?: boolean;
}

/** message is in the interface's language when the server gave a code it has a text for */
export class ApiError extends Error {
  /** the server's own words, in English */
  english: string;
  constructor(public status: number, message: string, public code?: string, public args?: Vars) {
    super(code && hasText(`errors.${code}`) ? t(`errors.${code}`, args) : message);
    this.english = message;
  }
}

function form(items: UploadItem[]) {
  const fd = new FormData();
  for (const it of items) {
    fd.append(it.file ? "path" : "dir", it.path);
    if (it.file) fd.append("file", it.file, it.file.name);
  }
  return fd;
}

// Required by the daemon on every state-changing request (CSRF guard).
const CSRF = { "X-Desktop-Ultra": "1" };

/** an editor window's unsaved text */
export interface Draft {
  path: string | null;
  text: string;
  /** version of the file on disk the text started from */
  version: string;
}

let unauthorized: () => void = () => {};
export function onUnauthorized(cb: () => void) {
  unauthorized = cb;
}

export interface Passkey {
  id: string;
  name: string;
  rpId: string;
  created: string;
  lastUsed?: string;
  /** stored in a password manager or cloud keychain (backup eligible) */
  synced: boolean;
}

export interface SysUser {
  name: string;
  uid: number;
  gid: number;
  fullName: string;
  home: string;
  shell: string;
  group: string;
  groups: string[];
  system: boolean;
  admin: boolean;
  canLogin: boolean;
  /** only with administrative access */
  shadow?: { password: "set" | "none" | "locked"; disabled: boolean; lastChanged?: string };
}

export interface SysGroup {
  name: string;
  gid: number;
  members: string[];
  primary: string[];
  system: boolean;
}

export interface Accounts {
  users: SysUser[];
  groups: SysGroup[];
  shells: string[];
  adminGroup: string;
  me: string;
}

export interface UserChange {
  fullName?: string;
  shell?: string;
  groups?: string[];
  password?: string;
  disabled?: boolean;
}

export interface NetIface {
  name: string;
  kind: string;
  state: string;
  mac?: string;
  mtu: number;
  speed?: number;
  addrs: string[];
  rxBytes: number;
  txBytes: number;
}

export interface ListeningPort {
  proto: string;
  addr: string;
  port: number;
  pid?: number;
  process?: string;
  user?: string;
}

export interface NetworkInfo {
  info: {
    hostname: string;
    interfaces: NetIface[];
    gateways: { iface: string; gateway: string; family: string }[];
    dns: string[];
    search?: string[];
    resolver?: string;
  };
  ports: ListeningPort[];
  admin: boolean;
  firewall?: Firewall;
}

export interface Filesystem {
  device: string;
  mount: string;
  type: string;
  readOnly: boolean;
  size: number;
  used: number;
  avail: number;
  inodes: number;
  inodesFree: number;
  /** the server needs it: it can't be unmounted */
  system?: boolean;
  network?: boolean;
  /** a network share whose server doesn't answer */
  offline?: boolean;
}

export interface UsageItem {
  name: string;
  path: string;
  dir: boolean;
  /** bytes really used on the disk, everything under it included */
  size: number;
  files: number;
  /** another filesystem mounted there, not counted */
  mount?: boolean;
}

export interface DiskUsage {
  path: string;
  size: number;
  items: UsageItem[];
  others: number;
  othersSize: number;
  unreadable: number;
  partial: boolean;
}

export interface FwRule {
  id: string;
  action: "allow" | "deny" | "reject" | "limit";
  port: string;
  proto: string;
  from: string;
  service?: string;
  out?: boolean;
  /** the last rule letting in a port the server is reached on */
  keeps?: boolean;
  /** removing it closes SSH */
  ssh?: boolean;
}

export interface Firewall {
  tool: string;
  active: boolean;
  rules: string;
  /** ufw and firewalld: rules can be changed here */
  managed: boolean;
  list: FwRule[] | null;
  protected: number[] | null;
  /** SSH's ports, when they can be closed */
  ssh: number[] | null;
}

export interface FwChange {
  port: string;
  proto: "" | "tcp" | "udp";
  from: string;
  action: "allow" | "deny";
}

/** the port this page came through: a reverse proxy's, or the server's */
const browserPort = () => location.port || (location.protocol === "https:" ? "443" : "80");

/** opened on this computer's own address: most likely an SSH tunnel to the server */
const tunnel = () => /^(localhost|127\.[\d.]+|\[::1\])$/.test(location.hostname);

const wayIn = () => ({ browserPort: browserPort(), tunnel: tunnel() });

export type HistorySpan = "1h" | "24h" | "7d";

export interface HistoryPoint {
  t: number;
  /** per metric, in the order of HistoryRange.metrics */
  avg: number[];
  max: number[];
}

export interface HistoryRange {
  from: number;
  to: number;
  step: number;
  /** the oldest sample kept, 0 when none yet */
  since: number;
  metrics: string[];
  memTotal: number;
  points: HistoryPoint[];
}

export type WebhookFormat = "json" | "slack" | "discord" | "ntfy";

export type AuditKind = "signin" | "signin-failed" | "unlock" | "action";

export interface AuditEntry {
  time: number;
  kind: AuditKind;
  user?: string;
  action?: string;
  code?: string;
  args?: Record<string, unknown>;
  method?: string;
  from?: string;
  error?: string;
}

export interface SSHLogin {
  time: number;
  user: string;
  from: string;
  method: string;
}

export interface SSHFailures {
  from: string;
  count: number;
  last: number;
  users: string[];
}

export interface SSHReport {
  logins: SSHLogin[];
  failures: SSHFailures[];
  failed: number;
  days: number;
}

export interface WebhookStatus {
  set: boolean;
  host?: string;
  format?: WebhookFormat;
  resolved?: boolean;
  /** a message of its own (json format) */
  custom?: boolean;
  lastSent?: number;
  lastError?: string;
}

export interface ServerAlert {
  id: string;
  text: string;
  app: string;
  props?: Record<string, unknown>;
  critical?: boolean;
  code?: string;
  args?: Record<string, string | number>;
}

export interface AlertRule {
  on: boolean;
  /** a percentage for cpu, memory and disk, °C for temp */
  threshold?: number;
  /** for cpu, memory and temp */
  minutes?: number;
}

export type AlertRuleKey = "cpu" | "memory" | "temp" | "disk" | "drives" | "pools" | "services" | "tasks" | "containers" | "images" | "security" | "updates" | "reboot";
export type AlertRules = Record<AlertRuleKey, AlertRule>;

export interface AlertsState {
  alerts: ServerAlert[];
  checked: boolean;
  checkedAt: number;
  rules: AlertRules;
  webhook: WebhookStatus;
}

/** a physical disk and what it says of its own health (SMART) */
export interface Drive {
  path: string;
  name: string;
  model?: string;
  serial?: string;
  tran?: string;
  rotational: boolean;
  size: number;
  asleep?: boolean;
  /** missing when the drive never gave it */
  health?: {
    state: "ok" | "worn" | "errors" | "failing";
    temp?: number;
    hours?: number;
    /** % of an SSD's rated life */
    used?: number;
    badSectors?: number;
  };
}

/** what /etc/fstab mounts at startup */
export interface BootMount {
  source: string;
  mount: string;
  type: string;
  /** added by Desktop Ultra: only these can be removed */
  ours: boolean;
  mounted: boolean;
}

/** several drives working as one: a RAID array, a ZFS pool or a Btrfs file system */
export interface Pool {
  kind: "raid" | "zfs" | "btrfs";
  name: string;
  mount?: string;
  level?: string;
  size?: number;
  state: "ok" | "errors" | "degraded" | "failed";
  action?: "sync" | "rebuild" | "check" | "reshape";
  progress?: number;
  /** ZFS: data it couldn't repair */
  damaged?: number;
  devices: { name: string; state: "ok" | "failed" | "missing" | "rebuilding" | "spare" | "offline"; errors?: number }[];
}

export interface BlockDev {
  name: string;
  path: string;
  size: number;
  type: string;
  model?: string;
  vendor?: string;
  serial?: string;
  tran?: string;
  rotational: boolean;
  removable: boolean;
  readOnly: boolean;
  fstype?: string;
  label?: string;
  mounts: string[];
  children?: BlockDev[];
}

/** Desktop Ultra's own settings (/etc/desktop-ultra/config.json) */
export interface DuSettings {
  listen?: string;
  publicUrl?: string;
  behindProxy?: boolean;
  trustedProxies?: string;
  tlsCert?: string;
  tlsKey?: string;
  idleTimeoutMinutes?: number;
  allowRoot?: boolean;
  noSignInLinks?: boolean;
  /** absent: as SSH allows it for the account */
  passwordSignIn?: "always" | "never";
  appCatalog?: string;
}

export interface DuSettingsState {
  settings: DuSettings;
  /** whether SSH accepts a password from you: "none" without an SSH server,
   * "unknown" when its configuration can't be read */
  sshPassword: "yes" | "no" | "none" | "unknown";
  /** fields set by command-line flags (they override the file) */
  locked: string[];
  configPath: string;
  unit: string;
  /** seconds left to confirm a change, 0 when none is pending */
  pendingSeconds: number;
  /** who made the pending change */
  pendingBy?: string;
  dockerBridge: string;
  version: string;
  dev: boolean;
}

export interface AppManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  homepage?: string;
  license?: string;
  icon?: string;
  app?: { entry: string; width?: number; height?: number; dock?: boolean };
  backend?: { command: string[] };
  permissions?: string[];
  opens?: { extensions?: string[]; folders?: boolean; label?: string }[];
  widgets?: { id: string; name: string; description?: string; entry: string; sizes: ("small" | "medium" | "large")[] }[];
  /** by language code: name, description and widgets' texts in that language */
  translations?: Record<string, AppTexts>;
}

export interface AppTexts {
  name?: string;
  description?: string;
  widgets?: Record<string, { name?: string; description?: string }>;
}

/** an app's manifest with its texts in the interface's language, where it has them */
export function localizeApp<T extends AppManifest>(m: T): T {
  const tr = pickTranslation(m.translations);
  if (!tr) return m;
  return {
    ...m,
    name: tr.name || m.name,
    description: tr.description || m.description,
    widgets: m.widgets?.map((w) => ({ ...w, name: tr.widgets?.[w.id]?.name || w.name, description: tr.widgets?.[w.id]?.description || w.description })),
  };
}

export interface AppInfo extends AppManifest {
  scope: "system" | "user";
  overrides?: boolean;
  permissionText: Record<string, string>;
  /** withdrawn from the catalog: turned off and can't be opened */
  revoked?: { reason: string };
  /** its program runs with the user's rights */
  fullAccount?: boolean;
}

export interface CatalogEntry {
  id: string;
  name: string;
  version: string;
  requires?: string;
  description?: string;
  author?: string;
  homepage?: string;
  license?: string;
  icon?: string;
  permissions?: string[];
  source?: { repo: string; tag: string; path?: string };
  maintainers?: string[];
  download: string;
  sha256: string;
  translations?: Record<string, { name?: string; description?: string }>;
}

export interface StagedApp {
  stage: string;
  manifest: AppManifest;
  sha256: string;
  permissionText: Record<string, string>;
  installed?: { version: string; scope: string; permissions?: string[]; fullAccount?: boolean };
  /** what this server can hold the app's program to */
  sandbox?: { files: boolean; connect: boolean };
  /** its program runs with the user's rights: it asks for account, or was written before the sandbox */
  fullAccount?: boolean;
}

async function request(method: string, url: string, body?: unknown, extra?: Record<string, string>, signal?: AbortSignal): Promise<Response> {
  const headers: Record<string, string> = { ...CSRF, ...extra };
  let payload: BodyInit | undefined;
  if (body !== undefined) {
    if (typeof body === "string") {
      payload = body;
      headers["Content-Type"] = "text/plain; charset=utf-8";
    } else {
      payload = JSON.stringify(body);
      headers["Content-Type"] = "application/json";
    }
  }
  const res = await fetch(url, { method, headers, body: payload, credentials: "same-origin", signal });
  if (res.status === 401 && !url.startsWith("/api/login")) unauthorized();
  if (!res.ok || res.status === 207) {
    let msg = res.statusText;
    let code: string | undefined;
    let args: Vars | undefined;
    try {
      const j = await res.json();
      if (j.error) msg = j.error;
      code = j.code;
      args = j.args;
    } catch {}
    throw new ApiError(res.status, msg, code, args);
  }
  return res;
}

async function json<T>(method: string, url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await request(method, url, body, undefined, signal);
  if (res.status === 204) return undefined as T;
  return res.json();
}

const q = (path: string) => encodeURIComponent(path);

// Preferences are saved whole: saving over those that couldn't be read would
// replace them with the defaults.
const unreadPrefs = new Set<string>();

async function getPref<T>(name: string): Promise<T> {
  for (let wait = 300; ; wait *= 3) {
    try {
      const value = await json<T>("GET", `/api/prefs/${name}`);
      unreadPrefs.delete(name);
      return value;
    } catch (e) {
      unreadPrefs.add(name);
      if (wait > 3000 || (e instanceof ApiError && e.status < 500)) throw e;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

export const api = {
  /** passwords, links: whether they can sign in; missing from an older server */
  hello: () => json<{ dev: boolean; passwords?: boolean; links?: boolean }>("GET", "/api/hello"),
  session: () => json<SessionInfo>("GET", "/api/session"),
  build: () => json<{ build: string }>("GET", "/api/build"),
  login: (username: string, password: string) => json<SessionInfo>("POST", "/api/login", { username, password }),
  logout: () => request("POST", "/api/logout"),
  /** sign-in link from `desktop-ultra login`; peek only tells whose link it is */
  loginLink: <P extends boolean>(token: string, peek: P) =>
    json<P extends true ? { user: string; fullName: string } : SessionInfo>("POST", "/api/login/link", { token, peek }),

  /** passkeys: begin returns WebAuthn options (JSON encoding), finish sends the browser's answer */
  passkeyLoginBegin: () => json<{ id: string; options: { publicKey: any } }>("POST", "/api/login/passkey/begin", {}),
  passkeyLogin: (id: string, credential: unknown) => json<SessionInfo>("POST", "/api/login/passkey", { id, credential }),
  passkeys: () => json<{ passkeys: Passkey[]; available: boolean }>("GET", "/api/passkeys"),
  passkeyRegisterBegin: () => json<{ id: string; options: { publicKey: any } }>("POST", "/api/passkeys/begin", {}),
  passkeyRegister: (id: string, name: string, credential: unknown) => json<Passkey>("POST", "/api/passkeys", { id, name, credential }),
  passkeyRename: (id: string, name: string) => json<Passkey>("PATCH", `/api/passkeys/${encodeURIComponent(id)}`, { name }),
  passkeyRemove: (id: string) => json<void>("DELETE", `/api/passkeys/${encodeURIComponent(id)}`),

  list: (path: string) => json<Listing>("GET", `/api/fs/list?path=${q(path)}`),
  stat: (path: string) => json<Entry>("GET", `/api/fs/stat?path=${q(path)}`),
  /** where a path really is, links followed */
  realPath: (path: string) => json<{ path: string }>("GET", `/api/fs/realpath?path=${q(path)}`),
  read: async (path: string) => (await request("GET", `/api/fs/read?path=${q(path)}`)).text(),
  /** the text and its version, to save it back with writeVersion */
  readVersion: async (path: string, opts: { keepBom?: boolean } = {}) => {
    const res = await request("GET", `/api/fs/read?path=${q(path)}`);
    const text = opts.keepBom ? new TextDecoder("utf-8", { ignoreBOM: true }).decode(await res.arrayBuffer()) : await res.text();
    return { text, version: res.headers.get("ETag") ?? "" };
  },
  write: (path: string, text: string, mode: "overwrite" | "create" | "unique" = "overwrite") =>
    json<Entry>("PUT", `/api/fs/write?path=${q(path)}${mode === "create" ? "&create=1" : mode === "unique" ? "&unique=1" : ""}`, text),
  /** replaces the file only if it is still at version (else ApiError 412, code
   *  "changed" or "deleted"); no version: unconditional. Returns the new version. */
  writeVersion: async (path: string, text: string, version?: string) => {
    const res = await request("PUT", `/api/fs/write?path=${q(path)}`, text, version ? { "If-Match": version } : undefined);
    return { entry: (await res.json()) as Entry, version: res.headers.get("ETag") ?? "" };
  },
  mkdir: (path: string, opts: { unique?: boolean; parents?: boolean } = {}) =>
    json<Entry>("POST", "/api/fs/mkdir", { path, ...opts }),
  rename: (from: string, to: string) => json<Entry>("POST", "/api/fs/rename", { from, to }),
  move: (paths: string[], dest: string) => json("POST", "/api/fs/move", { paths, dest }),
  copy: (paths: string[], dest: string) => json("POST", "/api/fs/copy", { paths, dest }),
  compress: (paths: string[]) => json<Entry & { skipped?: number }>("POST", "/api/fs/compress", { paths }),
  extract: (path: string) => json<Entry>("POST", "/api/fs/extract", { path }),
  trash: (paths: string[]) => json("POST", "/api/fs/trash", { paths }),
  restore: (paths: string[]) => json("POST", "/api/fs/restore", { paths }),
  deleteTrashed: (paths: string[]) => json("POST", "/api/fs/trash/delete", { paths }),
  emptyTrash: () => json("POST", "/api/fs/trash/empty", {}),
  trashInfo: () => json<{ path: string; count: number }>("GET", "/api/fs/trash"),
  /** how many items each folder in path holds */
  folderCounts: (path: string, signal?: AbortSignal) => json<Record<string, number>>("GET", `/api/fs/counts?path=${q(path)}`, undefined, signal),
  search: (query: string, root?: string) =>
    json<{ results: Entry[]; truncated: boolean }>("GET", `/api/fs/search?q=${q(query)}${root ? `&root=${q(root)}` : ""}`),
  /** inline, for Preview (images, video, audio, PDF) */
  rawUrl: (path: string) => `/api/fs/raw?path=${q(path)}`,
  downloadUrl: (path: string) => `/api/fs/download?path=${q(path)}`,
  thumbUrl: (e: Entry) => `/api/fs/thumb?path=${q(e.path)}&v=${e.mtime}`,

  getPref,
  putPref: async (name: string, value: unknown) => {
    if (!unreadPrefs.has(name)) await json("PUT", `/api/prefs/${name}`, value);
  },
  /** sent while the page closes */
  putPrefNow: (name: string, value: unknown) =>
    unreadPrefs.has(name) ? undefined : fetch(`/api/prefs/${name}`, { method: "PUT", keepalive: true, headers: { ...CSRF, "Content-Type": "application/json" }, body: JSON.stringify(value) }).catch(() => {}),
  getDraft: (id: string) => json<Draft>("GET", `/api/drafts/${id}`),
  putDraft: (id: string, d: Draft) => json("PUT", `/api/drafts/${id}`, d),
  deleteDraft: (id: string) => json("DELETE", `/api/drafts/${id}`),

  sysInfo: () => json<SysInfo>("GET", "/api/sys/info"),

  services: () => json<{ services: Service[] }>("GET", "/api/sys/services"),
  service: (name: string) => json<ServiceDetail>("GET", `/api/sys/services/${q(name)}`),
  serviceAction: (name: string, action: string) =>
    json<ServiceDetail>("POST", `/api/sys/services/${q(name)}/${q(action)}`, {}),
  saveUnit: ({ name, ...e }: { name: string; text: string; new?: boolean; version?: string; force?: boolean; start?: boolean }) =>
    json<{ problems: string[] | null }>("PUT", `/api/sys/services/${q(name)}/file`, e),
  deleteUnit: (name: string) => json<void>("DELETE", `/api/sys/services/${q(name)}`),
  tasks: () => json<TaskList>("GET", "/api/sys/tasks"),
  previewSchedule: (schedule: string) => json<{ next: number[] }>("GET", `/api/sys/tasks/preview?schedule=${q(schedule)}`),
  saveTask: (d: { id: string; name: string; user: string; schedule: string; command: string; replaces?: CronChange }) => json<{ id: string }>("POST", "/api/sys/tasks", d),
  taskAction: (id: string, action: "run" | "stop" | "on" | "off" | "delete") => json<void>("POST", `/api/sys/tasks/${q(id)}/${action}`, {}),
  changeCron: (c: CronChange) => json<void>("POST", "/api/sys/tasks/cron", c),
  journal(query: JournalQuery) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === "" || v === false) continue;
      p.set(k, v === true ? "1" : String(v));
    }
    return json<JournalResult>("GET", `/api/sys/journal?${p}`);
  },
  temps: () => json<Temps>("GET", "/api/sys/temps"),
  processes: (all: boolean) => json<ProcSnapshot>("GET", `/api/sys/processes${all ? "?all=1" : ""}`),
  process: (pid: number) => json<ProcessDetails>("GET", `/api/sys/processes/${pid}`),
  signal: (pid: number, signal: string) => json("POST", `/api/sys/processes/${pid}/signal`, { signal }),

  accounts: () => json<Accounts>("GET", "/api/sys/accounts"),
  createUser: (u: { name: string; fullName: string; shell: string; password: string; admin: boolean }) =>
    json<void>("POST", "/api/sys/users", u),
  changeUser: (name: string, c: UserChange) => json<void>("PATCH", `/api/sys/users/${q(name)}`, c),
  deleteUser: (name: string, removeHome: boolean) =>
    json<void>("DELETE", `/api/sys/users/${q(name)}${removeHome ? "?removeHome=1" : ""}`),
  createGroup: (name: string) => json<void>("POST", "/api/sys/groups", { name }),
  deleteGroup: (name: string) => json<void>("DELETE", `/api/sys/groups/${q(name)}`),
  setGroupMembers: (name: string, members: string[]) => json<void>("PUT", `/api/sys/groups/${q(name)}/members`, { members }),
  network: () => json<NetworkInfo>("GET", `/api/sys/network?port=${browserPort()}&tunnel=${tunnel()}`),
  firewallAdd: (rule: FwChange) => json<void>("POST", "/api/sys/firewall/rules", { ...rule, ...wayIn() }),
  firewallRemove: (id: string) => json<void>("POST", "/api/sys/firewall/remove", { id, ...wayIn() }),
  firewallEnable: (on: boolean) => json<void>("POST", "/api/sys/firewall/enable", { on, ...wayIn() }),
  setHostname: (name: string) => json<void>("POST", "/api/sys/hostname", { name }),
  serverClock: () => json<ServerClock>("GET", "/api/sys/clock"),
  timeZones: () => json<{ zones: string[] }>("GET", "/api/sys/timezones"),
  setTimeZone: (zone: string) => json<void>("POST", "/api/sys/timezone", { zone }),
  mountDrive: (m: { device: string; mount: string; boot: boolean }) => json<void>("POST", "/api/sys/mounts/drive", m),
  mountShare: (s: { kind: "smb" | "nfs"; server: string; path: string; user: string; password: string; mount: string; boot: boolean }) => json<void>("POST", "/api/sys/mounts/share", s),
  mountAction: (action: "mount" | "unmount" | "boot", a: { mount: string; forget?: boolean; boot?: boolean }) => json<void>("POST", `/api/sys/mounts/${action}`, a),
  drives: () => json<{ drives: Drive[]; installed: boolean; pools: Pool[] }>("GET", "/api/du/drives"),
  disks: () => json<{ filesystems: Filesystem[]; devices: BlockDev[]; boot: BootMount[]; shares: { smb: string; nfs: string } }>("GET", "/api/sys/disks"),
  usage: (path: string, signal?: AbortSignal) => json<DiskUsage>("GET", `/api/sys/usage?path=${q(path)}`, undefined, signal),
  history: (span: HistorySpan) => json<HistoryRange>("GET", `/api/du/history?range=${span}`),
  alertsState: () => json<AlertsState>("GET", "/api/du/alerts"),
  setAlertWebhook: (w: { url: string; format: WebhookFormat; resolved: boolean; template?: string; headers?: string; clear?: boolean; lang?: string }) =>
    json<void>("PUT", "/api/sys/alerts/webhook", w),
  auditLog: () => json<AuditEntry[]>("GET", "/api/sys/audit"),
  sshLogins: () => json<SSHReport>("GET", "/api/sys/ssh-logins"),
  alertWebhookSecrets: () => json<{ template: string; headers: string }>("GET", "/api/sys/alerts/webhook"),
  setAlertRules: (rules: AlertRules) => json<void>("PUT", "/api/sys/alerts/rules", rules),
  testAlertWebhook: (w: { url: string; format: WebhookFormat; template?: string; headers?: string; lang?: string }) => json<void>("POST", "/api/sys/alerts/test", w),
  updates: () => json<UpdatesInfo>("GET", "/api/sys/updates"),
  installedPackages: () => json<{ manager: string; packages: Package[] }>("GET", "/api/sys/packages"),
  searchPackages: (q: string) => json<{ packages: Package[] }>("GET", `/api/sys/packages/search?q=${encodeURIComponent(q)}`),
  planPackages: (action: "install" | "remove", packages: string[]) => json<PackagePlan>("POST", "/api/sys/packages/plan", { action, packages }),
  startPackageJob: (kind: PackageJob["kind"], packages?: string[]) => json<PackageJob>("POST", "/api/sys/packages/jobs", { kind, packages }),
  packageJob: (since: number) => json<{ job: PackageJob | null }>("GET", `/api/sys/packages/job?since=${since}`),
  reboot: () => json<void>("POST", "/api/sys/reboot", {}),
  duUpdate: (refresh = false) => json<DuUpdateInfo>("GET", `/api/sys/du-update${refresh ? "?refresh=1" : ""}`),
  startDuUpdate: (version: string) => json<void>("POST", "/api/sys/du-update", { version }),

  dockerInfo: () => json<DockerInfo>("GET", "/api/docker"),
  containers: () => json<{ containers: Container[] }>("GET", "/api/docker/containers"),
  container: (id: string) => json<ContainerDetails>("GET", `/api/docker/containers/${q(id)}`),
  containerLogs: (id: string, after?: string) =>
    json<{ lines: LogLine[]; cursor: string }>("GET", `/api/docker/containers/${q(id)}/logs${after ? `?after=${q(after)}` : "?tail=500"}`),
  containerAction: (id: string, action: "start" | "stop" | "restart" | "kill" | "pause" | "unpause") =>
    json<void>("POST", `/api/docker/containers/${q(id)}/${action}`, {}),
  removeContainer: (id: string, volumes = false) => json<void>("DELETE", `/api/docker/containers/${q(id)}${volumes ? "?volumes=1" : ""}`),
  projectAction: (name: string, action: "start" | "stop" | "restart" | "remove") => json<void>("POST", `/api/docker/projects/${q(name)}/${action}`, {}),
  projectLogs: (name: string, after?: string) =>
    json<{ lines: LogLine[]; cursor: string }>("GET", `/api/docker/projects/${q(name)}/logs${after ? `?after=${q(after)}` : "?tail=500"}`),
  imageUpdates: () => json<ImageUpdates>("GET", "/api/docker/updates"),
  checkImageUpdates: () => json<ImageUpdates>("POST", "/api/docker/updates", {}),
  containerStats: () => json<{ stats: Record<string, ContainerStats> }>("GET", "/api/docker/stats"),
  images: () => json<{ images: DockerImage[] }>("GET", "/api/docker/images"),
  removeImage: (id: string, force = false) => json<void>("DELETE", `/api/docker/images/${q(id)}${force ? "?force=1" : ""}`),
  pullImage: (image: string) => json<ImagePull>("POST", "/api/docker/images/pull", { image }),
  pulls: () => json<{ pulls: ImagePull[] }>("GET", "/api/docker/pulls"),
  volumes: () => json<{ volumes: DockerVolume[] }>("GET", "/api/docker/volumes"),
  removeVolume: (name: string) => json<void>("DELETE", `/api/docker/volumes/${q(name)}`),
  dockerNetworks: () => json<{ networks: DockerNetwork[] }>("GET", "/api/docker/networks"),
  createDockerNetwork: (n: { name: string; subnet?: string; gateway?: string; internal?: boolean }) => json<void>("POST", "/api/docker/networks", n),
  removeDockerNetwork: (id: string) => json<void>("DELETE", `/api/docker/networks/${q(id)}`),
  connectNetwork: (id: string, container: string) => json<void>("POST", `/api/docker/networks/${q(id)}/connect`, { container }),
  disconnectNetwork: (id: string, container: string) => json<void>("POST", `/api/docker/networks/${q(id)}/disconnect`, { container }),
  dockerPrune: (kind: "containers" | "images" | "volumes", all = false) =>
    json<{ removed: number; space: number }>("POST", `/api/docker/prune/${kind}${all ? "?all=1" : ""}`, {}),
  rollbackContainer: (id: string) => json<{ id: string; warning?: string }>("POST", `/api/docker/containers/${q(id)}/rollback`, {}),
  updateContainer: (id: string) => json<{ id: string; warning?: string }>("POST", `/api/docker/containers/${q(id)}/update`, {}),
  runContainer: (spec: RunSpec) => json<{ id: string; warning?: string }>("POST", "/api/docker/run", spec),
  composeValidate: (project: ComposeProject, content?: string) =>
    json<{ ok: boolean; error?: string; warnings?: string }>("POST", "/api/docker/compose/validate", { project, content }),
  composeAction: (project: ComposeProject, action: ComposeAction) =>
    json<ComposeJob>("POST", `/api/docker/compose/${action}`, { project }),
  composeJob: (project: string, since: number) => json<{ job: ComposeJob | null }>("GET", `/api/docker/compose/job?project=${q(project)}&since=${since}`),
  duSettings: () => json<DuSettingsState>("GET", "/api/du/settings"),
  applyDuSettings: (s: DuSettings) => json<{ restartIn: number; confirmWithin: number }>("POST", "/api/sys/du-settings", s),
  confirmDuSettings: (keep: boolean) => json<void>("POST", `/api/du/settings/${keep ? "confirm" : "revert"}`, {}),

  installedApps: async () => {
    const r = await json<{ apps: AppInfo[]; broken: { folder: string; scope: string; error: string }[]; catalog: boolean; systemDir: string; userDir: string; permission: Record<string, string> }>("GET", "/api/apps");
    return { ...r, apps: r.apps.map(localizeApp) };
  },
  appCatalog: async (refresh = false) => {
    const r = await json<{ apps: CatalogEntry[] }>("GET", `/api/apps/catalog${refresh ? "?refresh=1" : ""}`);
    return { ...r, apps: r.apps?.map((e) => { const tr = pickTranslation(e.translations); return tr ? { ...e, name: tr.name || e.name, description: tr.description || e.description } : e; }) };
  },
  appStage: async (src: { url?: string; sha256?: string; id?: string; path?: string }) => {
    const r = await json<StagedApp>("POST", "/api/apps/stage", src);
    return { ...r, manifest: localizeApp(r.manifest) };
  },
  appInstall: async (stage: string, scope: "user" | "system") => localizeApp(await json<AppInfo>("POST", "/api/apps/install", { stage, scope })),
  appRemove: (id: string, scope: string) => json<void>("DELETE", `/api/apps/${q(id)}?scope=${scope}`),
  appFrame: (id: string) => json<{ base: string }>("POST", "/api/du/app-frame", { id }),
  appLog: (id: string) => json<{ running: boolean; log: string }>("GET", `/api/apps/${q(id)}/log`),
  appIconUrl: (p: { id: string; version: string }) => `/api/apps/${q(p.id)}/icon?v=${q(p.version)}`,
  /** a catalog app's icon, fetched by the server (the page only loads its own images) */
  catalogIconUrl: (c: { id: string; version: string }) => `/api/apps/catalog/icon?id=${q(c.id)}&v=${q(c.version)}`,
  stageIconUrl: (stage: string) => `/api/apps/stage-icon?stage=${q(stage)}`,

  codeStatus: () => json<{ installed: boolean; running: boolean; path?: string; version?: string; error?: string }>("GET", "/api/code"),
  codeStart: () => json<void>("POST", "/api/code/start", {}),
  codeStop: () => json<void>("POST", "/api/code/stop", {}),
  /** code-server: on a folder, on a file (in an empty window), or empty */
  codeUrl(target: { folder?: string; file?: string }) {
    if (target.folder) return `/code/?folder=${q(target.folder)}`;
    if (target.file) {
      // VS Code's own "open this file" hand-off: a payload in the URL
      const payload = JSON.stringify([["openFile", `vscode-remote://${location.host}${encodeURI(target.file)}`]]);
      return `/code/?ew=true&payload=${q(payload)}`;
    }
    return "/code/?ew=true";
  },

  adminStatus: (probe = false) => json<AdminStatus>("GET", `/api/admin${probe ? "?probe=1" : ""}`),
  adminUnlock: (password: string) => json<{ unlocked: boolean }>("POST", "/api/admin/unlock", { password }),
  adminLock: () => json<{ unlocked: boolean }>("POST", "/api/admin/lock", {}),

  uploadBegin: (dir: string) => json<{ id: string }>("POST", `/api/fs/uploads?dir=${q(dir)}`, {}),
  uploadFinish: (id: string) => json<{ saved: Entry[] }>("POST", `/api/fs/uploads/${q(id)}/finish`, {}),
  /** leaving: the page is closing, the request outlives it */
  uploadDrop: (id: string, leaving = false) => fetch(`/api/fs/uploads/${q(id)}`, { method: "DELETE", headers: CSRF, keepalive: leaving }),
  /** One request of an upload (see upload.ts), with its progress, which fetch doesn't give. */
  uploadPart(id: string, part: UploadPart, onSent: (bytes: number) => void, stop: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      if (stop.aborted) return reject(stop.reason);
      const xhr = new XMLHttpRequest();
      const cancel = () => {
        reject(stop.reason);
        xhr.abort();
      };
      stop.addEventListener("abort", cancel);
      const at = part.chunk;
      if (at) xhr.open("PUT", `/api/fs/uploads/${q(id)}/chunk?path=${q(at.path)}&offset=${at.offset}&length=${part.bytes}&size=${at.size}`);
      else xhr.open("POST", `/api/fs/uploads/${q(id)}/files`);
      xhr.setRequestHeader("X-Desktop-Ultra", "1");
      // a connection can die without an error: give up when nothing moves
      let stalled = 0;
      const alive = () => {
        clearTimeout(stalled);
        stalled = window.setTimeout(() => xhr.abort(), 120_000);
      };
      alive();
      xhr.upload.onprogress = (e) => {
        alive();
        onSent(e.loaded);
      };
      xhr.onloadend = () => {
        clearTimeout(stalled);
        stop.removeEventListener("abort", cancel);
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) return resolve();
        let body: any = {};
        try {
          body = JSON.parse(xhr.responseText);
        } catch {}
        if (xhr.status === 401) unauthorized();
        reject(new ApiError(xhr.status, body.error ?? (xhr.statusText || `HTTP ${xhr.status}`), body.code, body.args));
      };
      xhr.onerror = xhr.onabort = () => reject(new ApiError(0, "network error", "network"));
      xhr.send(at ? at.blob : form(part.items));
    });
  },

  terminalUrl(opts: { cols: number; rows: number; cwd?: string; key?: string; container?: string }) {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const p = new URLSearchParams({ cols: String(opts.cols), rows: String(opts.rows) });
    if (opts.cwd) p.set("cwd", opts.cwd);
    if (opts.key) p.set("key", opts.key);
    if (opts.container) p.set("container", opts.container);
    return `${proto}//${location.host}/api/term?${p}`;
  },
};

// Files, disks and network speeds count by 1000, memory by 1024: the way both
// are sold, so 16 GB of RAM reads 16 GB and a 2 TB drive reads 2 TB.
export const formatSize = (n: number) => sizeText(n, 1000, 10);
export const formatMemory = (n: number) => sizeText(n, 1024, n < 2 ** 30 ? 10 : Infinity);

/** one decimal under `decimalsUnder`, none above */
function sizeText(n: number, base: number, decimalsUnder: number): string {
  if (n < base) return t("units.bytes", { count: n });
  const units = ["kb", "mb", "gb", "tb"];
  let i = -1;
  do {
    n /= base;
    i++;
  } while (n >= base && i < units.length - 1);
  const digits = n < decimalsUnder ? 1 : 0;
  return t(`units.${units[i]}`, { n: new Intl.NumberFormat(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n) });
}

const dateFmt = timeFormat({ dateStyle: "medium", timeStyle: "short" });
const timeFmt = timeFormat({ timeStyle: "short" });

export function formatDate(ms: number): string {
  if (!ms) return "—";
  const d = new Date(ms);
  const now = new Date();
  const days = Math.floor((now.setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86400000);
  if (days === 0) return t("time.todayAt", { time: timeFmt.format(d) });
  if (days === 1) return t("time.yesterdayAt", { time: timeFmt.format(d) });
  return dateFmt.format(d);
}

export function formatDuration(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d) return t("time.daysHours", { days: t("time.days", { count: d }), hours: t("time.hours", { count: h }) });
  if (h) return t("time.hoursMin", { hours: t("time.hours", { count: h }), min: m });
  return t("time.min", { min: m });
}

export function joinPath(dir: string, name: string) {
  return dir.endsWith("/") ? dir + name : `${dir}/${name}`;
}

export function baseName(p: string) {
  const parts = p.split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "/";
}

export function dirName(p: string) {
  const i = p.replace(/\/+$/, "").lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
}

/** what Files can extract: the same list as the server's */
export const isArchive = (name: string) => /.(\.zip|\.tar|\.tgz|\.tbz2?|\.txz|\.tzst|\.gz|\.tar\.(bz2|xz|zst))$/i.test(name);

export function extOf(name: string) {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp"]);
export const isImage = (e: Entry) => !e.dir && IMAGE_EXT.has(extOf(e.name));

const PREVIEW: Record<string, "image" | "video" | "audio" | "pdf"> = {};
for (const x of ["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "svg", "ico"]) PREVIEW[x] = "image";
for (const x of ["mp4", "m4v", "webm", "ogv", "mov", "mkv"]) PREVIEW[x] = "video";
for (const x of ["mp3", "m4a", "aac", "ogg", "oga", "opus", "wav", "flac"]) PREVIEW[x] = "audio";
PREVIEW.pdf = "pdf";
/** what Preview shows for this file name, if anything (same list as the server) */
export const previewKind = (name: string) => PREVIEW[extOf(name)] ?? null;

const KINDS: Record<string, string> = {
  txt: "text", md: "markdown", json: "json", yml: "yaml", yaml: "yaml", toml: "toml", xml: "xml",
  conf: "config", cfg: "config", ini: "config", log: "log", csv: "csv",
  sh: "shell", bash: "shell", py: "python", js: "javascript", ts: "typescript",
  go: "go", rs: "rust", c: "c", h: "cHeader", html: "html", css: "css",
  png: "png", jpg: "jpeg", jpeg: "jpeg", gif: "gif", webp: "webp", svg: "svg",
  pdf: "pdf", zip: "zip", gz: "gzip", tar: "tar", xz: "xz",
  deb: "deb", rpm: "rpm", iso: "iso", mp3: "mp3", mp4: "mp4",
};

export function kindOf(e: Entry): string {
  if (e.link) return t("kinds.alias");
  if (e.dir) return t("kinds.folder");
  const ext = extOf(e.name);
  return KINDS[ext] ? t(`kinds.${KINDS[ext]}`) : ext ? t("kinds.file", { ext: ext.toUpperCase() }) : t("kinds.document");
}

/** the name, and for an alias what it points to */
export function entryTitle(e: Entry) {
  if (!e.link) return e.name;
  return `${e.name} → ${e.target ?? "?"}${e.broken ? " " + t("kinds.notFound") : ""}`;
}

/** development builds run everything */
export function tooOld(requires: string | undefined, have: string | undefined) {
  if (!requires || !have || have === "dev" || have.endsWith("-dev")) return false;
  const num = (v: string) => v.split(/[-+]/)[0].split(".").map(Number);
  const [a, b] = [num(requires), num(have)];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}
