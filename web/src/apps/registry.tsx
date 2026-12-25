import type { JSX } from "@solidjs/web";
import { activateApp, openWindow, setWindowProps, windowsOf, type AppId } from "../wm/store";
import { AppsAppIcon, GenericAppIcon, CodeAppIcon, DisksAppIcon, NetworkAppIcon, SettingsAppIcon, UsersAppIcon, PreviewAppIcon, AboutAppIcon, ActivityAppIcon, EditorAppIcon, FilesAppIcon, LogsAppIcon, ServicesAppIcon, TasksAppIcon, TerminalAppIcon, UpdatesAppIcon, PackagesAppIcon, ContainersAppIcon } from "../ui/icons";
import { baseName } from "../api";
import { t } from "../i18n";
import { homeDir } from "../state";
import { updatesBadge } from "../packages";

export interface AppDef {
  name: string;
  icon: (p: { size?: number; class?: string }) => JSX.Element;
  size: { w: number; h: number };
  title: (props: Record<string, any>) => string;
  /** window chrome (docs/design.md): "sidebar" = a see-through sidebar and the
   *  app's toolbar; "toolbar" = the app's toolbar is its title bar; "standard"
   *  = a title bar naming the document (editors, viewers, installed apps);
   *  "dark" = the Terminal */
  chrome: "standard" | "sidebar" | "toolbar" | "dark";
  /** only one window (About) */
  single?: boolean;
  /** not listed on its own (windows of installed apps) */
  hidden?: boolean;
  /** a count on its Dock icon (0: none) */
  badge?: () => number;
  /** one line for the Apps app's Built-in list */
  description?: string;
  /** what it needs beyond the user's own rights: shown in Apps */
  uses?: ("admin" | "docker")[];
}

export const apps: Record<AppId, AppDef> = {
  files: {
    name: t("apps.files.name"),
    description: t("apps.files.description"),
    icon: FilesAppIcon,
    size: { w: 960, h: 600 },
    title: (p) => baseName(p.path ?? homeDir()),
    chrome: "sidebar",
  },
  terminal: {
    name: t("apps.terminal.name"),
    description: t("apps.terminal.description"),
    icon: TerminalAppIcon,
    size: { w: 820, h: 520 },
    title: () => "Terminal",
    chrome: "dark",
  },
  editor: {
    name: t("apps.editor.name"),
    description: t("apps.editor.description"),
    icon: EditorAppIcon,
    size: { w: 780, h: 600 },
    title: (p) => (p.path ? baseName(p.path) : "Untitled"),
    chrome: "standard",
  },
  code: {
    name: t("apps.code.name"),
    description: t("apps.code.description"),
    icon: CodeAppIcon,
    size: { w: 1180, h: 760 },
    title: (p) => (p.path || p.file ? `${baseName(p.path || p.file)} — Code` : "Code"),
    chrome: "dark",
  },
  app: {
    name: t("apps.app.name"),
    icon: GenericAppIcon,
    size: { w: 720, h: 520 },
    title: (p) => p.name ?? "App",
    chrome: "standard",
    hidden: true,
  },
  apps: {
    name: t("apps.apps.name"),
    description: t("apps.apps.description"),
    icon: AppsAppIcon,
    size: { w: 900, h: 620 },
    title: () => "Apps",
    chrome: "sidebar",
    single: true,
  },
  preview: {
    name: t("apps.preview.name"),
    description: t("apps.preview.description"),
    icon: PreviewAppIcon,
    size: { w: 880, h: 620 },
    title: (p) => baseName(p.path ?? ""),
    chrome: "standard",
  },
  services: {
    name: t("apps.services.name"),
    description: t("apps.services.description"),
    uses: ["admin"],
    icon: ServicesAppIcon,
    size: { w: 1040, h: 640 },
    title: () => "Services",
    chrome: "sidebar",
    single: true,
  },
  tasks: {
    name: t("apps.tasks.name"),
    description: t("apps.tasks.description"),
    uses: ["admin"],
    icon: TasksAppIcon,
    size: { w: 1000, h: 640 },
    title: () => "Scheduled Tasks",
    chrome: "sidebar",
    single: true,
  },
  activity: {
    name: t("apps.activity.name"),
    description: t("apps.activity.description"),
    uses: ["admin"],
    icon: ActivityAppIcon,
    size: { w: 900, h: 640 },
    title: () => "Activity",
    chrome: "toolbar",
    single: true,
  },
  logs: {
    name: t("apps.logs.name"),
    description: t("apps.logs.description"),
    uses: ["admin"],
    icon: LogsAppIcon,
    size: { w: 1060, h: 620 },
    title: () => "Logs",
    chrome: "sidebar",
  },
  users: {
    name: t("apps.users.name"),
    description: t("apps.users.description"),
    uses: ["admin"],
    icon: UsersAppIcon,
    size: { w: 900, h: 600 },
    title: () => "Users & Groups",
    chrome: "sidebar",
    single: true,
  },
  network: {
    name: t("apps.network.name"),
    description: t("apps.network.description"),
    uses: ["admin"],
    icon: NetworkAppIcon,
    size: { w: 900, h: 620 },
    title: () => "Network",
    chrome: "sidebar",
    single: true,
  },
  disks: {
    name: t("apps.disks.name"),
    description: t("apps.disks.description"),
    icon: DisksAppIcon,
    size: { w: 820, h: 620 },
    title: () => "Disks",
    chrome: "toolbar",
    single: true,
  },
  updates: {
    name: t("apps.updates.name"),
    description: t("apps.updates.description"),
    uses: ["admin"],
    icon: UpdatesAppIcon,
    size: { w: 780, h: 620 },
    title: () => "Software Update",
    chrome: "toolbar",
    single: true,
    badge: () => updatesBadge(),
  },
  packages: {
    name: t("apps.packages.name"),
    description: t("apps.packages.description"),
    uses: ["admin"],
    icon: PackagesAppIcon,
    size: { w: 820, h: 620 },
    title: () => "Packages",
    chrome: "toolbar",
    single: true,
  },
  containers: {
    name: t("apps.containers.name"),
    description: t("apps.containers.description"),
    uses: ["admin","docker"],
    icon: ContainersAppIcon,
    size: { w: 1120, h: 680 },
    title: () => "Containers",
    chrome: "sidebar",
    single: true,
  },
  settings: {
    name: t("apps.settings.name"),
    description: t("apps.settings.description"),
    icon: SettingsAppIcon,
    size: { w: 900, h: 660 },
    title: () => "Settings",
    chrome: "sidebar",
    single: true,
  },
  about: {
    name: t("apps.about.name"),
    description: t("apps.about.description"),
    icon: AboutAppIcon,
    size: { w: 400, h: 560 },
    title: () => "About This Server",
    chrome: "toolbar",
    single: true,
  },
};

/** Open a window of this app (or bring the existing one, for single-window apps). */
export function launch(app: AppId, props: Record<string, any> = {}) {
  const def = apps[app];
  if (def.single && activateApp(app)) {
    const w = windowsOf(app)[0];
    if (w && Object.keys(props).length) setWindowProps(w.id, props);
    return;
  }
  return openWindow(app, def.title(props), props, def.size);
}

/** Dock / Spotlight / desktop shortcut: focus the app, or open it. */
export function openApp(app: AppId) {
  if (!activateApp(app)) launch(app, app === "files" ? { path: homeDir() } : {});
}
