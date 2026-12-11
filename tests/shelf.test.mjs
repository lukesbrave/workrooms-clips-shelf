// node --test tests/*.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { shelf, parseMoves, mergeMoves, keep, parseFeed, body } from "../plugin.js";

const feed = {
  at: "2026-12-11T09:00:00Z",
  folders: [
    { id: "set:a", title: "Long A", brand: "bravebrand", kind: "long", keyword: "HUMAN", keyword_live: true },
    { id: "none:bravebrand", title: "No long video yet", brand: "bravebrand", kind: "none" },
  ],
  clips: [
    { id: "c1", folder: "set:a", brand: "bravebrand", title: "One", status: "published", at: "2026-12-01" },
    { id: "c2", folder: "set:a", brand: "bravebrand", title: "Two", status: "scheduled", at: "2026-12-12" },
    { id: "c3", folder: "none:bravebrand", brand: "bravebrand", title: "Three", status: "draft", at: "2026-12-10" },
  ],
};

test("files clips by the feed and counts statuses; open work first", () => {
  const s = shelf(feed, parseMoves("{}"));
  const a = s.find((f) => f.id === "set:a");
  assert.deepEqual(a.counts, { draft: 0, scheduled: 1, published: 1 });
  assert.equal(a.clips[0].id, "c2"); // scheduled before published
  assert.equal(s.length, 2);
});

test("a hand move wins, into a hand-made folder too; null goes back", () => {
  let m = parseMoves(JSON.stringify({ moves: { c3: { folder: "mine:x", t: 5 } }, folders: { "mine:x": { title: "Steph", brand: "bravebrand", t: 5 } } }));
  let s = shelf(feed, m);
  assert.equal(s.find((f) => f.id === "mine:x").clips[0].id, "c3");
  assert.ok(s.find((f) => f.id === "mine:x").clips[0].moved);
  m = mergeMoves(m, parseMoves(JSON.stringify({ moves: { c3: { folder: null, t: 9 } } })));
  s = shelf(feed, m);
  assert.equal(s.find((f) => f.id === "none:bravebrand").clips[0].id, "c3");
});

test("a move to a folder that no longer exists is ignored", () => {
  const s = shelf(feed, parseMoves(JSON.stringify({ moves: { c1: { folder: "set:gone", t: 1 } } })));
  assert.equal(s.find((f) => f.id === "set:a").clips.length, 2);
});

test("merge keeps the newer change per clip", () => {
  const a = parseMoves(JSON.stringify({ moves: { c1: { folder: "x", t: 2 } } }));
  const b = parseMoves(JSON.stringify({ moves: { c1: { folder: "y", t: 1 } } }));
  assert.equal(mergeMoves(a, b).moves.c1.folder, "x");
  assert.equal(mergeMoves(b, a).moves.c1.folder, "x");
});

test("filters", () => {
  const c = feed.clips[0];
  assert.ok(keep(c, "all", "all", ""));
  assert.ok(!keep(c, "paul-counsel", "all", ""));
  assert.ok(!keep(c, "all", "draft", ""));
  assert.ok(keep(c, "all", "published", "on"));
});

test("a re-run with a new timestamp only is not a change", () => {
  assert.equal(body(feed), body({ ...feed, at: "later" }));
  assert.equal(parseFeed("nope"), null);
  assert.ok(parseFeed("```json\n" + JSON.stringify(feed) + "\n```"));
});

test("the real feed loads, every clip lands in a folder", () => {
  let real;
  try { real = parseFeed(readFileSync("/Users/Shared/BraveBrand/Agents/Simon/content-workshop/.cache/clips-feed.json", "utf8")); } catch { return; }
  const s = shelf(real, parseMoves("{}"));
  assert.equal(s.reduce((n, f) => n + f.clips.length, 0), real.clips.length);
});
