// The "Go" menu: well-known places, shared by the desktop and Files windows.
import type { MenuItem } from "../ui/overlays";
import { askText } from "../ui/overlays";
import { homeDir, session, trashDir } from "../state";

export function goItems(go: (path: string) => void, current?: string): MenuItem[] {
  const home = homeDir();
  const place = (label: string, path: string): MenuItem => ({ label, checked: current === path, action: () => go(path) });
  return [
    place(`Home (${session()?.user.name ?? "~"})`, home),
    place(session()?.hostname ?? "Computer", "/"),
    place("Configuration", "/etc"),
    place("Logs", "/var/log"),
    place("Temporary", "/tmp"),
    place("Trash", trashDir()),
    "separator",
    {
      label: "Go to Folder…",
      action: async () => {
        const p = await askText("Go to Folder", current ?? home, { confirm: "Go" });
        if (p) go(p.startsWith("/") ? p : p.startsWith("~") ? home + p.slice(1) : `${home}/${p}`);
      },
    },
  ];
}
