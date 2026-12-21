// The "Go" menu: well-known places, shared by the desktop and Files windows.
import type { MenuItem } from "../ui/overlays";
import { askText } from "../ui/overlays";
import { homeDir, session, trashDir } from "../state";
import { t } from "../i18n";

export function goItems(go: (path: string) => void, current?: string): MenuItem[] {
  const home = homeDir();
  const place = (label: string, path: string): MenuItem => ({ label, checked: current === path, action: () => go(path) });
  return [
    place(t("go.home", { user: session()?.user.name ?? "~" }), home),
    place(session()?.hostname ?? t("go.computer"), "/"),
    place(t("go.config"), "/etc"),
    place(t("go.logs"), "/var/log"),
    place(t("go.temp"), "/tmp"),
    place(t("dock.trash"), trashDir()),
    "separator",
    {
      label: t("go.toFolder"),
      action: async () => {
        const p = await askText(t("go.toFolderTitle"), current ?? home, { confirm: t("go.go") });
        if (p) go(p.startsWith("/") ? p : p.startsWith("~") ? home + p.slice(1) : `${home}/${p}`);
      },
    },
  ];
}
