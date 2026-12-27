// Shortcuts as the keyboard in use names them: written "Ctrl Shift Z", shown
// ⇧⌘Z on a Mac.

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

export const macKeys = (keys: string) =>
  keys.replace(/Ctrl Shift /g, "⇧⌘").replace(/Ctrl /g, "⌘").replace(/Alt /g, "⌥").replace(/Shift /g, "⇧").replace(/\bEnter\b/g, "↩");

/** mac: when it isn't the same key there */
export const keys = (text: string, mac = macKeys(text)) => (isMac ? mac : text);
