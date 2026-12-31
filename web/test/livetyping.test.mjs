import assert from "node:assert/strict";
import { test } from "node:test";
import { changes } from "../src/ui/livetyping.ts";

test("typing on a phone reaches the shell as it goes", () => {
  for (const [before, after, fixed, sent] of [
    ["", "l", 0, "l"],
    ["l", "ls", 0, "s"],
    ["ls", "l", 0, "\x7f"],
    ["cd dcos", "cd docs ", 0, "\x7f\x7f\x7focs "],
    ["é😀", "é", 0, "\x7f"],
    ["ls", "ls\n", 0, "\r"],
    ["ls", "ls", 0, ""],
    // after an arrow: typing and deleting still work, replacing a word would delete others
    ["helo", "helol", 4, "l"],
    ["helo", "hel", 4, "\x7f"],
    ["helo", "hello ", 4, "o "],
    ["ls dcos", "ls docs", 3, "\x7f\x7f\x7focs"],
  ])
    assert.equal(changes(before, after, fixed), sent, `${before} → ${after}`);
});
