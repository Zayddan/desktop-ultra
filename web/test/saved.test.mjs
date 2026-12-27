// Preferences as each version saved them, and damaged ones.
import assert from "node:assert/strict";
import { test } from "node:test";
import { savedApps, savedDesktop, savedFolders, savedUi, savedWidgets, savedWindows } from "../src/saved.ts";

const defaults = {
  theme: "auto", accent: "violet", wallpaper: "aurora", customWallpapers: [], dockMagnify: true, dockSize: 50,
  clock24: true, clockSeconds: false, clockDate: true, weekStart: "auto", termFontSize: 13, language: "auto", restoreWindows: true,
};
const SIZES = ["small", "medium", "large"];

const v01 = {
  theme: "dark", accent: "#12ab34", wallpaper: "custom:/home/ada/a.jpg", customWallpapers: ["/home/ada/a.jpg"],
  dockMagnify: false, dockSize: 64, clock24: false, clockSeconds: true, clockDate: false,
};
const uiBy = {
  "0.1": v01,
  "0.3": { ...v01, weekStart: "saturday" },
  "0.5": { ...v01, weekStart: "saturday", termFontSize: 16, language: "fr" },
  "0.6": { ...v01, weekStart: "saturday", termFontSize: 16, language: "fr", restoreWindows: false },
};

for (const [version, ui] of Object.entries(uiBy))
  test(`ui saved by ${version}`, () => assert.deepEqual(savedUi(ui, defaults), { ...defaults, ...ui }));

test("ui: a bad value costs only itself, a newer key stays", () => {
  const ui = { ...v01, theme: "sepia", dockSize: "big", customWallpapers: ["/a.jpg", 3], clockDate: null, later: { a: 1 } };
  assert.deepEqual(savedUi(ui, defaults), { ...defaults, ...v01, theme: "auto", dockSize: 50, customWallpapers: ["/a.jpg"], clockDate: true, later: { a: 1 } });
  for (const none of [null, [], "x", {}]) assert.deepEqual(savedUi(none, defaults), defaults);
});

test("desktop", () => {
  const d = { positions: { "notes.txt": { x: 10, y: 20 }, "app:files": { x: 0, y: 0 } }, apps: ["files", "com.example.notes"] };
  assert.deepEqual(savedDesktop(d), d);
  assert.deepEqual(savedDesktop({ positions: { a: null, b: { x: null, y: 1 }, c: { x: 1, y: 2 } }, apps: "files" }), { positions: { c: { x: 1, y: 2 } }, apps: [] });
  assert.deepEqual(savedDesktop(null), { positions: {}, apps: [] });
});

test("apps", () => {
  // before phones had their own Dock
  assert.deepEqual(savedApps({ hidden: ["code"], dock: ["files", "terminal"] }), { hidden: ["code"], dock: ["files", "terminal"], phoneDock: null });
  assert.deepEqual(savedApps({ hidden: [], dock: null, phoneDock: ["files"] }), { hidden: [], dock: null, phoneDock: ["files"] });
  assert.deepEqual(savedApps({ hidden: 1, dock: [null, "files"] }), { hidden: [], dock: ["files"], phoneDock: null });
});

test("folders", () => {
  const f = { sections: [{ id: "favorites", name: "Favorites", items: ["/home/ada"], collapsed: true }, { id: "s1", name: "Work", items: [] }], looks: { "/home/ada/x": { color: "blue", icon: "music" } } };
  assert.deepEqual(savedFolders(f), f);
  assert.deepEqual(savedFolders({ sections: [null, { id: "a", name: "A" }], looks: { "/x": null } }), { sections: [{ id: "a", name: "A", items: [] }], looks: {} });
  assert.deepEqual(savedFolders({}), { sections: null, looks: {} });
});

test("widgets", () => {
  const items = [
    { id: "a1", kind: "note", size: "large", x: 24, y: 40, config: { text: "hi", color: "pink" } },
    { id: "a2", kind: "app:com.example.notes/recent", size: "small", x: 0, y: 0 },
  ];
  assert.deepEqual(savedWidgets({ items }, SIZES), items);
  assert.deepEqual(savedWidgets({ items: [] }, SIZES), []);
  assert.equal(savedWidgets({}, SIZES), null);
  assert.deepEqual(savedWidgets({ items: [null, { ...items[0], x: null }] }, SIZES), [items[0]]);
});

test("windows: an app this version doesn't have is left closed", () => {
  const w = { app: "files", title: "Files", props: { path: "/etc" }, x: 1, y: 2, w: 800, h: 500, z: 11, minimized: false, maximized: true };
  const knows = (a) => a === "files";
  assert.deepEqual(savedWindows([w, { ...w, app: "later" }, { ...w, w: null }, null], knows), [w]);
  assert.deepEqual(savedWindows(undefined, knows), []);
});
