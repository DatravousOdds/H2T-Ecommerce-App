"use strict";

// Checks starting, cancelling and counting a sort in services/bulkUpload/index.js:
//   node scripts/checkBulkSort.js
// The AI, catalogue, database and photo store are stand-ins, so nothing real is used or paid for.

const assert = require("node:assert/strict");
const express = require("express");
const sharp = require("sharp");
const { createBulkUpload, registerBulkRoutes } = require("../services/bulkUpload");
const { createSorter } = require("../services/bulkUpload/sorter");

const MINUTE = 60_000;
const id = (name) => name.padEnd(20, "0");
const later = () => { let done; const promise = new Promise((resolve, reject) => { done = { resolve, reject }; }); return { promise, ...done }; };
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };

// Something that waits forever ends the script early, and that isn't a pass
process.exitCode = 1;

(async () => {
  const store = new Map();
  let newIds = 0;
  let saveFails = false;
  let loseReply = false;
  const version = (path) => store.get(path)?.version ?? 0;
  const read = (path) => ({ exists: store.has(path), data: () => structuredClone(store.get(path)?.data) });
  const put = (path, data) => {
    const refuse = (value) => { assert.notEqual(value, undefined, "Firestore refuses undefined"); if (value && typeof value === "object") Object.values(value).forEach(refuse); };
    refuse(data);
    store.set(path, { data: structuredClone(data), version: version(path) + 1 });
  };
  const db = {
    collection: (name) => ({ doc: (key = id(`new${++newIds}x`)) => ({ id: key, path: `${name}/${key}`, get: async () => read(`${name}/${key}`) }) }),
    // Like Firestore: runs again when the record changed under it
    async runTransaction(work) {
      for (;;) {
        const seen = [], writes = [];
        const answer = await work({
          get: async (ref) => { seen.push([ref.path, version(ref.path)]); const found = read(ref.path); await new Promise(setImmediate); return found; },
          set: (ref, data) => writes.push([ref.path, data]),
        });
        if (saveFails) throw new Error("the database is down");
        if (seen.some(([path, was]) => version(path) !== was)) continue;
        writes.forEach(([path, data]) => put(path, data));
        if (loseReply) { loseReply = false; continue; } // saved, but nobody heard
        return answer;
      }
    },
  };
  const jpeg = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#888" } }).jpeg().toBuffer();
  const opened = [];
  const bucket = { name: "photos", file: (path) => ({ download: async () => { opened.push(path); return [jpeg]; } }) };

  let clock = Date.UTC(2026, 11, 27, 20);
  const sorts = [];
  const sortPhotos = (photos, beforeAsking) => { const sort = { ids: photos.map((photo) => photo.id), beforeAsking, ...later() }; sorts.push(sort); return sort.promise; };
  const group = (photoIds) => ({ photoIds, title: "Tee", brand: "Nike", productName: "", category: "men-apparel", color: "black", size: "", description: "A tee.", tagSizes: [], styleCode: "", proof: null, mixedCodes: false });
  const bulk = createBulkUpload({ db, bucket, sortPhotos, catalog: { findStyle: async (key) => { looked.push(key); clock += catalogueTakes; return { status: "missing" }; } }, now: () => clock });
  const looked = [];
  let catalogueTakes = 0;
  const desk = (uid) => store.get(`bulkDesks/${uid}`)?.data;
  const tray = [id("one"), id("two"), id("three")];
  const seed = (uid, changes) => put(`bulkDesks/${uid}`, { rev: 1, ship: "own", unsorted: tray, items: [], updatedAt: 1, ...changes });
  const finish = async (sort, answer = { groups: [group([id("one"), id("two")])], unsorted: [id("three")] }) => { answer instanceof Error ? sort.reject(answer) : sort.resolve(answer); await settle(); };
  const old = (n) => ({ id: id(`old${n}x`), photoIds: [], title: "", brand: "", category: "", color: "", size: "", condition: "", price: null, quantity: 1, description: "", ship: "", answer: null, sizeOk: false, checked: false, match: null, filled: {}, why: "" });
  const errors = [], logs = [];
  const say = console.log;
  console.error = (...parts) => errors.push(parts.join(" "));
  console.log = (...parts) => logs.push(parts.join(" "));
  const escaped = [];
  process.on("unhandledRejection", (error) => escaped.push(error));

  // ---- One sort, start to finish ----
  seed("ann", { items: [old(1)] });
  let answer = await bulk.startSort("ann");
  assert.deepEqual([answer.ok, answer.desk.sorting, answer.desk.freeLeft, answer.desk.rev], [true, true, 3, 2], "answers before the AI does");
  assert.equal("photoIds" in answer, false);
  assert.deepEqual(sorts[0].ids, tray);
  // A double click and another tab join it
  answer = await bulk.startSort("ann");
  assert.deepEqual([answer.ok, answer.desk.sorting, sorts.length], [true, true, 1]);
  // The photos being sorted can't be moved
  const edits = { rev: 2, ship: "own", unsorted: [], items: [] };
  answer = await bulk.save("ann", edits);
  assert.deepEqual([answer.status, answer.code, answer.desk.unsorted.length], [409, "sorting", 3]);
  await finish(sorts[0]);
  answer = { desk: await bulk.open("ann") };
  assert.deepEqual([answer.desk.sorting, answer.desk.sortFailed, answer.desk.freeLeft, answer.desk.rev], [false, false, 2, 3]);
  assert.deepEqual(answer.desk.unsorted.map((photo) => photo.id), [id("three")]);
  assert.deepEqual(answer.desk.items.map((item) => [item.title, item.photoIds.length]), [["", 0], ["Tee", 2]], "added after what was there");
  assert.match(answer.desk.items[1].id, /^[A-Za-z0-9]{20}$/);
  assert.deepEqual(desk("ann").free, { month: "2026-12", used: 1 });
  assert.equal((await bulk.save("ann", { ...edits, rev: 2 })).code, "stale", "an older page can't undo it");
  assert.match(logs[0], /sorted 3 photos into 1 items/);

  // ---- Two at the same moment ----
  seed("two");
  const pair = await Promise.all([bulk.startSort("two"), bulk.startSort("two")]);
  assert.deepEqual([pair.every((one) => one.ok && one.desk.sorting), sorts.length], [true, 2], "one sort");
  assert.equal(desk("two").starts.count, 1);

  // ---- Cancelled ----
  answer = await bulk.cancelSort("two");
  assert.deepEqual([answer.cancelled, answer.desk.sorting, answer.desk.sortFailed, answer.desk.unsorted.length], [true, false, false, 3]);
  await finish(sorts[1]);
  assert.deepEqual([desk("two").items.length, desk("two").unsorted.length, desk("two").free.used], [0, 3, 0], "a late answer isn't used or counted");
  // Cancelled and started again: the first answer isn't taken for the second
  await bulk.startSort("two");
  await bulk.cancelSort("two");
  await bulk.startSort("two");
  await finish(sorts[2]);
  assert.equal(desk("two").items.length, 0);
  await finish(sorts[3]);
  assert.deepEqual([desk("two").items.length, desk("two").free.used], [1, 1]);
  const rev = desk("two").rev;
  answer = await bulk.cancelSort("two");
  assert.deepEqual([answer.ok, answer.cancelled, answer.desk.items.length, answer.desk.rev], [true, false, 1, rev], "too late to cancel");

  // Nothing more is paid for after a cancel
  seed("quit");
  await bulk.startSort("quit");
  await sorts.at(-1).beforeAsking();
  await bulk.cancelSort("quit");
  await assert.rejects(sorts.at(-1).beforeAsking(), /cancelled/);
  await finish(sorts.at(-1), { groups: [{ ...group([id("one")]), styleCode: "DD1391-100", proof: id("one") }], unsorted: [] });
  assert.deepEqual(looked, [], "no lookups for a cancelled sort");

  // Saved, but Firestore's answer got lost and it runs the start again
  seed("twice");
  loseReply = true;
  const asked = sorts.length;
  assert.equal((await bulk.startSort("twice")).desk.sorting, true);
  assert.deepEqual([sorts.length, desk("twice").starts.count], [asked + 1, 1], "the sort still starts, once");
  loseReply = true;
  await finish(sorts.at(-1));
  assert.deepEqual([desk("twice").items.length, desk("twice").free.used], [1, 1], "and finishes once");

  // Only so many at once, because each holds its photos in memory
  const first = sorts.length;
  seed("cat");
  await bulk.startSort("cat");
  await bulk.cancelSort("cat");
  assert.equal((await bulk.startSort("cat")).ok, true, "a new one right after a cancel");
  await bulk.cancelSort("cat");
  answer = await bulk.startSort("cat");
  assert.deepEqual([answer.status, answer.code, desk("cat").starts.count], [409, "busy", 2], "but they can't pile up, and a refusal isn't counted");
  for (const uid of ["dan", "eve", "fay"]) seed(uid);
  assert.deepEqual([(await bulk.startSort("dan")).ok, (await bulk.startSort("eve")).ok, (await bulk.startSort("fay")).code], [true, true, "busy"]);
  assert.equal((await bulk.startSort("dan")).ok, true, "joining your own still works");
  await finish(sorts[first], new Error("Google is down"));
  assert.equal((await bulk.startSort("fay")).ok, true, "a finished one makes room, even a failed one");
  for (const sort of sorts.slice(first)) await finish(sort);

  // Sellers who start at the same moment count too, and a start that wasn't saved takes no place
  const together = ["gus", "hal", "ivy", "jan", "kim", "lee"];
  together.forEach((uid) => seed(uid));
  saveFails = true;
  await Promise.all(together.map((uid) => assert.rejects(bulk.startSort(uid))));
  saveFails = false;
  const before = sorts.length;
  const answers = await Promise.all(together.map((uid) => bulk.startSort(uid)));
  assert.deepEqual([answers.filter(({ ok }) => ok).length, answers.filter(({ code }) => code === "busy").length, sorts.length - before], [4, 2, 4]);
  for (const sort of sorts.slice(before)) await finish(sort);

  // One that never ends gives its place back when the seller is told it failed
  const { setTimeout: real } = globalThis;
  globalThis.setTimeout = (run, ms, ...rest) => real(run, ms === 3 * MINUTE ? 5 : ms, ...rest);
  for (const uid of ["mia", "ned", "oli", "pam"]) seed(uid);
  for (const uid of ["mia", "ned", "oli", "pam"]) assert.equal((await bulk.startSort(uid)).ok, true);
  globalThis.setTimeout = real;
  await new Promise((done) => real(done, 50));
  assert.deepEqual([desk("mia").sortFailed, desk("mia").free?.used ?? 0], [true, 0]);
  seed("quin");
  assert.equal((await bulk.startSort("quin")).ok, true, "there is room again");
  await finish(sorts.at(-1));

  // ---- Failed ----
  seed("bad");
  await bulk.startSort("bad");
  await finish(sorts.at(-1), new Error("Google is down"));
  answer = { desk: await bulk.open("bad") };
  assert.deepEqual([answer.desk.sorting, answer.desk.sortFailed, answer.desk.freeLeft, answer.desk.unsorted.length], [false, true, 3, 3], "not counted, and the photos are safe");
  await bulk.startSort("bad");
  assert.equal((await bulk.open("bad")).sortFailed, false, "trying again clears it");
  await finish(sorts.at(-1), new Error("Google is down"));
  answer = await bulk.save("bad", { rev: desk("bad").rev, ship: "own", unsorted: [], items: [] });
  assert.deepEqual([answer.ok, answer.desk.sortFailed], [true, false], "so does sorting by hand");

  // ---- The server restarted in the middle, or the answer is very late ----
  seed("slow");
  await bulk.startSort("slow");
  clock += 3 * MINUTE - 1;
  assert.equal((await bulk.open("slow")).sorting, true);
  clock += 1;
  answer = { desk: await bulk.open("slow") };
  assert.deepEqual([answer.desk.sorting, answer.desk.sortFailed], [false, true], "given up on after 3 minutes");
  await assert.rejects(sorts.at(-1).beforeAsking(), /too long/);
  answer = await bulk.cancelSort("slow");
  assert.deepEqual([answer.cancelled, answer.desk.sortFailed], [false, true], "it had failed before the cancel");
  await finish(sorts.at(-1));
  assert.deepEqual([desk("slow").items.length, desk("slow").free.used], [0, 0], "the seller was told it failed, so it isn't counted");
  assert.equal((await bulk.save("slow", { rev: desk("slow").rev, ship: "own", unsorted: tray, items: [old(1)] })).ok, true, "and the desk isn't locked");
  assert.equal(desk("slow").sort, null);
  await bulk.startSort("slow");
  clock += 39_999;
  await sorts.at(-1).beforeAsking();
  clock += 1;
  await assert.rejects(sorts.at(-1).beforeAsking(), /too long/, "photos that load slowly would make it too late, so Google isn't paid");
  clock += 5 * MINUTE;
  assert.equal((await bulk.startSort("slow")).desk.sorting, true, "nor is sorting");
  for (const sort of sorts.slice(-2)) await finish(sort);

  // Late only because the catalogue was slow: the seller was still told it failed
  seed("edge");
  await bulk.startSort("edge");
  catalogueTakes = 3 * MINUTE;
  await finish(sorts.at(-1), { groups: [{ ...group([id("one")]), styleCode: "DD1391-100", proof: id("one") }], unsorted: [] });
  catalogueTakes = 0;
  assert.deepEqual([looked.length, desk("edge").items.length, desk("edge").free.used], [1, 0, 0]);

  // ---- Limits ----
  const sortsBefore = sorts.length;
  const clear = () => Promise.all(sorts.map((sort) => finish(sort)));
  const refused = async (uid, code) => {
    const before = version(`bulkDesks/${uid}`);
    const no = await bulk.startSort(uid);
    assert.deepEqual([no.ok, no.status, no.code, no.desk.sorting, version(`bulkDesks/${uid}`)], [false, 409, code, false, before]);
    return no;
  };
  await refused("nobody", "nothing_to_sort");
  seed("eleven", { items: Array.from({ length: 11 }, (_, i) => old(i)) });
  assert.match((await refused("eleven", "too_many_items")).message, /11 items waiting/);
  seed("ten", { items: Array.from({ length: 10 }, (_, i) => old(i)) });
  assert.equal((await bulk.startSort("ten")).ok, true);
  seed("used", { free: { month: "2026-12", used: 3 } });
  answer = await refused("used", "no_free_batches");
  assert.equal(answer.message, "You've used your 3 free batches this month. You get 3 more on January 1.");
  assert.deepEqual([answer.desk.freeLeft, answer.desk.moreOn], [0, "January 1"]);
  seed("busy", { starts: { day: "2026-12-27", count: 9 } });
  assert.equal((await bulk.startSort("busy")).ok, true, "the tenth of the day");
  await bulk.cancelSort("busy");
  await refused("busy", "too_many_starts");
  assert.equal(sorts.length, sortsBefore + 2, "a refused sort never reaches the AI");

  // The day and the month end at midnight Pacific, wherever the server is
  await clear();
  clock = Date.UTC(2027, 0, 1, 7, 59);
  await refused("used", "no_free_batches");
  clock = Date.UTC(2027, 0, 1, 8);
  answer = await bulk.startSort("used");
  assert.deepEqual([answer.ok, answer.desk.freeLeft, answer.desk.moreOn], [true, 3, "February 1"]);
  await finish(sorts.at(-1));
  assert.deepEqual(desk("used").free, { month: "2027-01", used: 1 });
  assert.equal((await bulk.startSort("busy")).ok, true);
  clock = Date.UTC(2027, 11, 15);
  assert.equal((await bulk.open("used")).moreOn, "January 1");

  // ---- Through the real sorter and matcher, with only Google and KicksDB pretended ----
  const askGemini = async () => ({ usage: { totalTokenCount: 9 }, reply: {
    photos: [
      { photo: "p1", item: 1, shows: "whole", styleCode: "", mensSize: "", womensSize: "", size: "" },
      { photo: "p2", item: 1, shows: "tag", styleCode: "DD1391-100", mensSize: "10", womensSize: "", size: "" },
      { photo: "p3", item: 2, shows: "whole", styleCode: "", mensSize: "", womensSize: "", size: "" },
    ],
    items: [{ item: 1, title: "White sneakers", brand: "", productName: "", category: "men-sneakers", color: "white", description: "A pair." }],
  } });
  const findStyle = async () => ({ status: "found", sku: "DD1391-100", brand: "Nike", name: "Nike Dunk Low Panda", image: null });
  const whole = createBulkUpload({ db, bucket, sortPhotos: createSorter({ askGemini }), catalog: { findStyle }, now: () => clock });
  seed("real");
  await whole.startSort("real");
  for (let i = 0; i < 200 && desk("real").sort; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(opened.slice(-3).sort(), tray.map((one) => `bulkUploads/real/${one}.jpg`).sort(), "their own photos");
  const items = desk("real").items;
  assert.deepEqual(items.map((item) => [item.title, item.match?.proof ?? null]), [["Nike Dunk Low Panda", id("two")], ["", null]]);
  // The page sends back what it got, and nothing is refused or lost
  answer = await whole.save("real", { rev: desk("real").rev, ship: "own", unsorted: [], items: items.map(({ match, filled, why, ...item }) => ({ ...item, price: 90 })) });
  assert.equal(answer.ok, true, answer.message);
  assert.deepEqual(desk("real").items, items.map((item) => ({ ...item, price: 90 })));

  // A cancel while photos load stops before Google is asked
  let paid = 0;
  let release;
  const slowBucket = { name: "photos", file: () => ({ download: () => new Promise((resolve) => { release = () => resolve([jpeg]); }) }) };
  const careful = createBulkUpload({ db, bucket: slowBucket, sortPhotos: createSorter({ askGemini: async () => { paid++; throw new Error("no"); } }), catalog: {}, now: () => clock });
  seed("halt", { unsorted: [id("one")] });
  await careful.startSort("halt");
  while (!release) await new Promise((resolve) => setTimeout(resolve, 5));
  await careful.cancelSort("halt");
  release();
  for (let i = 0; i < 200 && !errors.some((line) => line.includes("cancelled") && line.includes("sort a batch") && i > 5); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(paid, 0);
  await clear();

  // ---- Over the web ----
  const app = express();
  registerBulkRoutes(app, bulk, (req, res, next) => {
    if (!req.headers.authorization) return res.status(401).json({});
    req.token = { uid: req.headers.authorization };
    next();
  });
  const server = app.listen(0);
  const call = async (method, uid) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/bulk/sort`, { method, headers: uid ? { Authorization: uid } : {} });
    return [res.status, await res.json()];
  };
  seed("web");
  assert.equal((await call("POST"))[0], 401);
  assert.equal((await call("DELETE"))[0], 401);
  let [status, body] = await call("POST", "web");
  assert.deepEqual([status, body.desk.sorting], [200, true]);
  [status, body] = await call("DELETE", "web");
  assert.deepEqual([status, body.desk.sorting], [200, false]);
  [status, body] = await call("POST", "nobody");
  assert.deepEqual([status, body.code], [409, "nothing_to_sort"]);
  server.close();

  // The database goes down before the answer is saved: logged, and the server keeps running
  seed("lost");
  await bulk.startSort("lost");
  saveFails = true;
  await finish(sorts.at(-1));
  saveFails = false;
  assert.ok(errors.some((line) => line.includes("couldn't save a sort")));
  assert.deepEqual(escaped, []);
  assert.equal(desk("lost").items.length, 0);

  process.exitCode = 0;
  say("bulk sort self-check passed");
})().catch((error) => {
  process.stderr.write(`${error.stack}\n`);
  process.exit(1);
});
