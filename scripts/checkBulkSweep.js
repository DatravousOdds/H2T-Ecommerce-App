// Self-check for sweep() in services/bulkUpload/index.js: node scripts/checkBulkSweep.js
// It deletes sellers' photos, so Google's own library runs here, against a pretend Storage on
// this computer. The database is a stand-in. Nothing real is read or deleted.
const assert = require("node:assert/strict");
const http = require("node:http");
const { Storage } = require("@google-cloud/storage");
const { createBulkUpload } = require("../services/bulkUpload");

const HOUR = 60 * 60 * 1000, DAY = 24 * HOUR, NOW = Date.parse("2027-01-31T12:00:00Z");
const id = (name) => name.padEnd(20, "0");
const photo = (uid, name) => `bulkUploads/${uid}/${id(name)}.jpg`;

(async () => {
  const files = new Map(); // name -> when it was stored
  const deleted = [], pages = [], generations = new Map(); // name -> a newer one than was listed
  let duringList = null, listing = true;
  const failing = new Set();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost"), name = decodeURIComponent(url.pathname.split("/o/")[1] ?? "");
    const answer = (status, body) => res.writeHead(status, { "Content-Type": "application/json" }).end(body && JSON.stringify(body));
    if (req.method === "DELETE") {
      if (failing.has(name)) return answer(403, { error: { code: 403, message: "not allowed" } });
      const asked = url.searchParams.get("ifGenerationMatch");
      if (asked !== (generations.get(name) ?? "7")) return answer(412, { error: { code: 412, message: "Precondition Failed" } });
      deleted.push(name);
      return files.delete(name) ? answer(204) : answer(404, { error: { code: 404, message: "Not Found" } });
    }
    assert.equal(req.method, "GET");
    if (!listing) return answer(403, { error: { code: 403, message: "may not list" } });
    pages.push(url.searchParams.get("fields"));
    // Two at a time, as a long folder comes in pages
    const all = [...files].filter(([one]) => one.startsWith(url.searchParams.get("prefix") ?? "")), from = Number(url.searchParams.get("pageToken") ?? 0);
    const items = all.slice(from, from + 2).map(([one, stored]) => ({ name: one, generation: "7", ...(stored && { timeCreated: new Date(stored).toISOString() }) }));
    if (from + 2 >= all.length) await duringList?.();
    answer(200, { items, ...(from + 2 < all.length && { nextPageToken: String(from + 2) }) });
  }).listen(0);
  const storage = new Storage({ apiEndpoint: `http://127.0.0.1:${server.address().port}`, projectId: "pretend" });
  storage.retryOptions.maxRetries = 0;
  const bucket = storage.bucket("photos");

  const desks = new Map(), unreadable = new Set();
  let beforeClear = null;
  const db = {
    collection: (collection) => {
      assert.equal(collection, "bulkDesks");
      return {
        doc: (uid) => ({ uid, get: async () => { if (unreadable.has(uid)) throw new Error("database is down"); return { data: () => structuredClone(desks.get(uid)) }; } }),
        // Like Firestore: a record without the field is never found
        where: (field, sign, value) => {
          assert.deepEqual([field, sign], ["updatedAt", "<="]);
          return { select: () => ({ get: async () => ({ docs: [...desks].filter(([, desk]) => desk.updatedAt <= value).map(([uid]) => ({ id: uid })) }) }) };
        },
      };
    },
    runTransaction: async (body) => { beforeClear?.(); return body({ get: (ref) => ref.get(), set: (ref, data) => desks.set(ref.uid, structuredClone(data)) }); },
  };
  let clock = NOW;
  const bulk = createBulkUpload({ db, bucket, now: () => clock });
  const desk = (age, unsorted, items = []) => ({ rev: 4, ship: "own", unsorted: unsorted.map(id), items: items.map((names, i) => ({ id: id(`i${i}`), photoIds: names.map(id) })), removed: [{ id: id("gone") }], sort: null, sortFailed: true, free: { month: "2027-01", used: 2 }, starts: { day: "2027-01-01", count: 3 }, updatedAt: NOW - age });
  const store = (age, ...names) => names.forEach((name) => files.set(name, NOW - age));
  const errors = [], { log, error } = console;
  console.log = () => {};
  console.error = (...parts) => errors.push(parts.join(" "));

  // A normal day
  desks.set("ann", desk(2 * DAY, ["tray"], [["front", "tag"]]));
  store(8 * DAY, photo("ann", "tray"), photo("ann", "front"), photo("ann", "tag"), photo("ann", "removed"));
  store(7 * DAY - 1000, photo("ann", "new"));
  store(8 * DAY, photo("nobody", "left")); // uploaded, and never saved
  store(8 * DAY, photo("bob", "tray")); // the same id as Ann's, but nobody uses this one
  store(90 * DAY, `listings/ann/${id("i0")}/${id("front")}.jpg`, "bulkUploads/readme.txt", `bulkUploads/ann/${id("front")}.png`, `bulkUploads/ann/deeper/${id("x")}.jpg`);
  files.set(photo("ann", "undated"), 0);
  await bulk.sweep();
  assert.deepEqual(deleted.sort(), [photo("ann", "removed"), photo("bob", "tray"), photo("nobody", "left")].sort(), "only old photos that no batch of theirs has");
  assert.ok(pages.length > 3 && pages.every((fields) => fields.includes("nextPageToken")), "every page was read");
  assert.deepEqual(desks.get("ann"), desk(2 * DAY, ["tray"], [["front", "tag"]]), "a batch in use isn't touched");

  // 30 days: a moment before, and on the dot
  deleted.length = 0;
  files.clear();
  desks.clear();
  desks.set("almost", desk(30 * DAY + 25 * HOUR - 1, ["a"]));
  desks.set("over", desk(30 * DAY + 25 * HOUR, ["a"], [["b", "c"]]));
  store(31 * DAY, photo("almost", "a"), photo("over", "a"), photo("over", "b"), photo("over", "c"));
  await bulk.sweep();
  assert.deepEqual(deleted.sort(), ["a", "b", "c"].map((name) => photo("over", name)));
  const { updatedAt, ...before } = desk(30 * DAY + 25 * HOUR, []);
  assert.deepEqual(desks.get("over"), { ...before, removed: [], sortFailed: false, rev: 5 }, "emptied, and the free batches used still count");
  assert.equal(desks.get("almost").unsorted.length, 1);
  await bulk.sweep();
  assert.equal(desks.get("over").rev, 5, "not cleared again every day");
  const late = await bulk.save("over", { rev: 4, ship: "own", unsorted: [id("a")], items: [] });
  assert.deepEqual([late.code, late.message, late.desk.unsorted, late.desk.keptUntil], ["stale", "You hadn't changed these for 30 days, so we cleared them.", [], null], "a page left open says why");
  const back = await bulk.save("over", { rev: 5, ship: "own", unsorted: [id("fresh")], items: [] });
  assert.deepEqual([back.ok, back.desk.unsorted.length, desks.get("over").updatedAt, back.desk.keptUntil], [true, 1, NOW, "March 2"], "they can come back");

  // Whatever time of day it was saved, it is there until that whole Pacific day is over.
  // November 7, 2027 has 25 hours.
  for (const saved of ["2026-12-27T08:30:00Z", "2026-12-28T07:59:00Z", "2027-10-08T07:00:30Z"].map(Date.parse)) {
    desks.set("day", { ...desk(0, ["a"]), updatedAt: saved });
    const { keptUntil } = await bulk.open("day");
    const day = (time) => new Date(time).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "America/Los_Angeles" });
    let cleared = false;
    for (clock = saved + 29 * DAY; !cleared; clock += HOUR / 2) {
      await bulk.sweep();
      cleared = !desks.get("day").unsorted.length;
      if (day(clock) === keptUntil) assert.equal(cleared, false, `cleared during ${keptUntil}`);
    }
    assert.ok(clock - saved < 32 * DAY);
    clock = NOW;
  }
  desks.delete("day");

  // The seller comes back just as it is cleared
  desks.set("over", desk(40 * DAY, ["a"]));
  beforeClear = () => { desks.set("over", { ...desk(0, ["a"]), rev: 5 }); };
  store(41 * DAY, photo("over", "a"));
  deleted.length = 0;
  await bulk.sweep();
  beforeClear = null;
  assert.deepEqual([desks.get("over").unsorted.length, deleted], [1, []]);

  // Active in the last hour: Undo could still bring a photo back. An hour later it goes.
  desks.clear();
  files.clear();
  desks.set("ann", desk(HOUR - 1, ["kept"]));
  store(8 * DAY, photo("ann", "kept"), photo("ann", "undo"));
  await bulk.sweep();
  assert.deepEqual(deleted, []);
  clock += 1;
  // Saved with an old photo in it while the files are being listed
  duringList = () => { desks.set("ann", { ...desk(2 * HOUR, ["kept", "undo"]) }); };
  await bulk.sweep();
  assert.deepEqual(deleted, [], "the batches are read after the files");
  duringList = null;
  desks.set("ann", desk(HOUR, ["kept"]));
  await bulk.sweep();
  assert.deepEqual(deleted, [photo("ann", "undo")]);

  // One seller's record can't be read, or a file won't delete: theirs stay, the others go on
  deleted.length = 0;
  store(8 * DAY, photo("bad", "x"), photo("locked", "x"), photo("zoe", "x"));
  unreadable.add("bad");
  failing.add(photo("locked", "x"));
  errors.length = 0;
  await bulk.sweep();
  assert.deepEqual([deleted, files.has(photo("bad", "x")), errors.length], [[photo("zoe", "x")], true, 2]);
  desks.set("bad", desk(50 * DAY, ["x"]));
  desks.set("zoe", desk(50 * DAY, ["y"]));
  await bulk.sweep();
  assert.deepEqual([desks.get("bad").unsorted.length, desks.get("zoe").unsorted.length], [1, 0]);

  // Only the very file that was listed, and the library's retries stay on for the rest of the site
  deleted.length = 0;
  store(8 * DAY, photo("newer", "x"), photo("many", "a"), photo("many", "b"));
  generations.set(photo("newer", "x"), "8");
  await bulk.sweep();
  await new Promise(setImmediate);
  assert.deepEqual([files.has(photo("newer", "x")), deleted.length, storage.retryOptions.autoRetry], [true, 2, true]);

  // Already gone, as when two servers clean up at once: the rest still go
  deleted.length = 0;
  store(8 * DAY, photo("two", "a"), photo("two", "b"));
  duringList = () => { files.delete(photo("two", "a")); };
  await bulk.sweep();
  duringList = null;
  assert.equal(files.has(photo("two", "b")), false);

  // Every day, and a bad day doesn't stop the site or the next one
  const { setTimeout: real } = global;
  const timers = [];
  global.setTimeout = (run, ms, ...rest) => (ms === DAY ? (timers.push(run), { unref: () => timers.push("unref") }) : real(run, ms, ...rest));
  listing = false;
  errors.length = 0;
  await bulk.sweepDaily();
  assert.equal(timers.length, 2, "tomorrow is planned, and doesn't keep the server from closing");
  assert.match(errors.at(-1), /will retry tomorrow/);
  listing = true;
  unreadable.clear();
  deleted.length = 0;
  store(8 * DAY, photo("later", "x"));
  await timers[0]();
  global.setTimeout = real;
  assert.ok(deleted.includes(photo("later", "x")));
  assert.equal(timers.length, 4);

  Object.assign(console, { log, error });
  server.close();
  server.closeAllConnections();
  console.log("bulk sweep self-check passed");
})().catch((error) => {
  process.stderr.write(`${error.stack}\n`);
  process.exit(1);
});
