import assert from "node:assert/strict";
import { test } from "node:test";
import { persist, sendInParts, TooBig } from "../src/upload.ts";

const MB = 1024 * 1024;
const file = (size) => ({ size, slice: (a, b) => ({ size: Math.min(b, size) - a }) });
const fail = (status) => Object.assign(new Error(String(status)), { status });
const noWait = async () => {};

/** a server behind a proxy that takes `limit` bytes; checks the chunks follow each other */
function server(limit = Infinity, before = () => {}) {
  const got = { requests: 0, files: {}, biggest: 0 };
  got.send = async (p, onSent) => {
    got.requests++;
    if (p.bytes > limit) throw fail(413);
    before(got.requests, onSent);
    if (p.chunk) {
      assert.equal(p.chunk.offset, got.files[p.chunk.path] ?? 0);
      got.files[p.chunk.path] = p.chunk.offset + p.bytes;
    } else for (const it of p.items) got.files[it.path] = it.file?.size ?? "folder";
    got.biggest = Math.max(got.biggest, p.bytes);
    onSent(p.bytes);
  };
  return got;
}

test("a 5 GB file through proxies", async () => {
  for (const [limit, biggest] of [[Infinity, 64 * MB], [100 * MB, 64 * MB], [20 * MB, 16 * MB], [1 * MB, 1 * MB]]) {
    const s = server(limit);
    let loaded = 0;
    await sendInParts([{ path: "x.iso", file: file(5120 * MB + 7) }], s.send, (n) => (loaded = n), noWait);
    assert.deepEqual(s.files, { "x.iso": 5120 * MB + 7 });
    assert.equal(loaded, 5120 * MB + 7);
    assert.equal(s.biggest, biggest);
  }
  await assert.rejects(sendInParts([{ path: "x", file: file(MB) }], server(1000).send, () => {}, noWait), TooBig);
});

test("small files go together, big ones apart, folders and empty files too", async () => {
  const s = server();
  const items = [{ path: "d" }, { path: "d/empty", file: file(0) }];
  for (let i = 0; i < 700; i++) items.push({ path: `d/${i}`, file: file(1000) });
  items.push({ path: "d/big", file: file(100 * MB) }, { path: "last", file: file(3) });
  await sendInParts(items, s.send, () => {}, noWait);
  assert.equal(Object.keys(s.files).length, 704);
  assert.equal(s.files["d/big"], 100 * MB);
  assert.ok(s.requests < 15, `${s.requests} requests`);
});

test("files of the same name are all kept", async () => {
  const s = server();
  await sendInParts(["a.txt", "a.txt", ".env", ".env", "d/b", "d/b"].map((path, i) => ({ path, file: file(i + 1) })), s.send, () => {}, noWait);
  assert.deepEqual(s.files, { "a.txt": 1, "a (2).txt": 2, ".env": 3, ".env (2)": 4, "d/b": 5, "d/b (2)": 6 });
});

test("a cut connection starts the same chunk again", async () => {
  const s = server(Infinity, (n, onSent) => {
    if (n === 2 || n === 3 || n === 9) {
      onSent(1000);
      throw fail(n === 3 ? 504 : 0);
    }
  });
  await sendInParts([{ path: "x", file: file(500 * MB) }], s.send, () => {}, noWait);
  assert.equal(s.files.x, 500 * MB);

  let tries = 0;
  await assert.rejects(persist(async () => { tries++; throw fail(0); }, noWait));
  assert.equal(tries, 11);
  tries = 0;
  await assert.rejects(persist(async () => { tries++; throw fail(507); }, noWait), "a full disk is final");
  assert.equal(tries, 1);
});
