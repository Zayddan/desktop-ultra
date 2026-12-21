import type { JSX } from "@solidjs/web";
import { activateApp, openWindow, setWindowProps, windowsOf, type AppId } from "../wm/store";
import { AppsAppIcon, GenericAppIcon, CodeAppIcon, DisksAppIcon, NetworkAppIcon, SettingsAppIcon, UsersAppIcon, PreviewAppIcon, AboutAppIcon, ActivityAppIcon, EditorAppIcon, FilesAppIcon, LogsAppIcon, ServicesAppIcon, TerminalAppIcon, UpdatesAppIcon, PackagesAppIcon, ContainersAppIcon } from "../ui/icons";
import { baseName } from "../api";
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
    name: "Files",
    description: "Browse, open and organize the files on this server.",
    icon: FilesAppIcon,
    size: { w: 960, h: 600 },
    title: (p) => baseName(p.path ?? homeDir()),
    chrome: "sidebar",
  },
  terminal: {
    name: "Terminal",
    description: "A shell on this server, as you.",
    icon: TerminalAppIcon,
    size: { w: 820, h: 520 },
    title: () => "Terminal",
    chrome: "dark",
  },
  editor: {
    name: "Text Editor",
    description: "Edit text and configuration files.",
    icon: EditorAppIcon,
    size: { w: 780, h: 600 },
    title: (p) => (p.path ? baseName(p.path) : "Untitled"),
    chrome: "standard",
  },
  code: {
    name: "Code",
    description: "A code editor for projects: a file tree, tabs and search.",
    icon: CodeAppIcon,
    size: { w: 1180, h: 760 },
    title: (p) => (p.path || p.file ? `${baseName(p.path || p.file)} — Code` : "Code"),
    chrome: "dark",
  },
  app: {
    name: "App",
    icon: GenericAppIcon,
    size: { w: 720, h: 520 },
    title: (p) => p.name ?? "App",
    chrome: "standard",
    hidden: true,
  },
  apps: {
    name: "Apps",
    description: "Open, hide and install apps.",
    icon: AppsAppIcon,
    size: { w: 900, h: 620 },
    title: () => "Apps",
    chrome: "sidebar",
    single: true,
  },
  preview: {
    name: "Preview",
    description: "View images, PDFs and other documents.",
    icon: PreviewAppIcon,
    size: { w: 880, h: 620 },
    title: (p) => baseName(p.path ?? ""),
    chrome: "standard",
  },
  services: {
    name: "Services",
    description: "Start, stop and follow the server's systemd services.",
    uses: ["admin"],
    icon: ServicesAppIcon,
    size: { w: 1040, h: 640 },
    title: () => "Services",
    chrome: "sidebar",
    single: true,
  },
  activity: {
    name: "Activity",
    description: "The processes running now, and what they use.",
    uses: ["admin"],
    icon: ActivityAppIcon,
    size: { w: 900, h: 640 },
    title: () => "Activity",
    chrome: "toolbar",
    single: true,
  },
  logs: {
    name: "Logs",
    description: "Read the system journal, and see who signed in and what was done with administrative access.",
    uses: ["admin"],
    icon: LogsAppIcon,
    size: { w: 1060, h: 620 },
    title: () => "Logs",
    chrome: "sidebar",
  },
  users: {
    name: "Users & Groups",
    description: "Accounts and groups on this server.",
    uses: ["admin"],
    icon: UsersAppIcon,
    size: { w: 900, h: 600 },
    title: () => "Users & Groups",
    chrome: "sidebar",
    single: true,
  },
  network: {
    name: "Network",
    description: "Interfaces, open ports, firewall and the server's name.",
    uses: ["admin"],
    icon: NetworkAppIcon,
    size: { w: 900, h: 620 },
    title: () => "Network",
    chrome: "sidebar",
    single: true,
  },
  disks: {
    name: "Disks",
    description: "File systems, devices and what takes up space.",
    icon: DisksAppIcon,
    size: { w: 820, h: 620 },
    title: () => "Disks",
    chrome: "toolbar",
    single: true,
  },
  updates: {
    name: "Software Update",
    description: "Install the system's updates.",
    uses: ["admin"],
    icon: UpdatesAppIcon,
    size: { w: 780, h: 620 },
    title: () => "Software Update",
    chrome: "toolbar",
    single: true,
    badge: () => updatesBadge(),
  },
  packages: {
    name: "Packages",
    description: "Find, install and remove the system's packages.",
    uses: ["admin"],
    icon: PackagesAppIcon,
    size: { w: 820, h: 620 },
    title: () => "Packages",
    chrome: "toolbar",
    single: true,
  },
  containers: {
    name: "Containers",
    description: "Docker containers, images, volumes and Compose projects.",
    uses: ["admin","docker"],
    icon: ContainersAppIcon,
    size: { w: 1120, h: 680 },
    title: () => "Containers",
    chrome: "sidebar",
    single: true,
  },
  settings: {
    name: "Settings",
    description: "Appearance, desktop, server and account settings.",
    icon: SettingsAppIcon,
    size: { w: 900, h: 660 },
    title: () => "Settings",
    chrome: "sidebar",
    single: true,
  },
  about: {
    name: "About This Server",
    description: "What this server is, and how busy.",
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
