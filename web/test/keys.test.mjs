import assert from "node:assert/strict";
import { test } from "node:test";
import { macKeys } from "../src/ui/keys.ts";

test("shortcuts on a Mac", () => {
  for (const [other, mac] of [["Ctrl C", "⌘C"], ["Ctrl Shift Z", "⇧⌘Z"], ["Ctrl C / X / V", "⌘C / X / V"], ["Alt ← / Alt →", "⌥← / ⌥→"], ["Shift F10", "⇧F10"], ["Enter", "↩"], ["F2", "F2"]])
    assert.equal(macKeys(other), mac);
});
