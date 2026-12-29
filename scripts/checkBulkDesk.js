// Self-check for services/bulkUpload/index.js: node scripts/checkBulkDesk.js
// Uses a stand-in database, so nothing real is read or written.
const assert = require("node:assert/strict");
const express = require("express");
const { createBulkUpload, registerBulkRoutes } = require("../services/bulkUpload");

// Like Firestore: a transaction whose document changed under it runs again, and undefined is refused
function fakeDb() {
  const store = new Map();
  let writes = 0;
  const refuseUndefined = (value) => {
    if (value === undefined) throw new Error("undefined is not a Firestore value");
    if (value && typeof value === "object") Object.values(value).forEach(refuseUndefined);
  };
  const read = (path) => {
    const entry = store.get(path);
    return { exists: !!entry, version: entry?.version ?? 0, data: () => structuredClone(entry?.data) };
  };
  const put = (path, data) => {
    refuseUndefined(data);
    writes += 1;
    store.set(path, { data: structuredClone(data), version: read(path).version + 1 });
  };
  return {
    store,
    put,
    get writes() { return writes; },
    collection: (name) => ({ doc: (id) => ({ path: `${name}/${id}`, get: async () => read(`${name}/${id}`) }) }),
    async runTransaction(body) {
      for (;;) {
        const seen = [], pending = [];
        const result = await body({
          get: async (ref) => {
            const found = read(ref.path);
            seen.push([ref.path, found.version]);
            await new Promise(setImmediate); // lets another save get in between
            return found;
          },
          set: (ref, data) => pending.push([ref.path, data]),
        });
        if (seen.some(([path, version]) => read(path).version !== version)) continue;
        for (const [path, data] of pending) put(path, data);
        return result;
      }
    },
  };
}

const id = (name) => name.padEnd(20, "0");
const item = (name, changes) => ({
  id: id(name), photoIds: [id(`${name}Front`), id(`${name}Tag`)], title: "Dunk Low", brand: "Nike", category: "men-sneakers", color: "black",
  size: "10", condition: "good", price: 120, quantity: 1, description: "Worn twice.", ship: "", answer: null, sizeOk: false, checked: false, ...changes,
});
const edits = (rev, items = [], unsorted = [], ship = "prepaid") => ({ rev, ship, unsorted, items });

(async () => {
  const { kindOf, LIMITS } = await import("../public/js/core/bulkItem.js");
  const db = fakeDb();
  let clock = 1_000;
  const bulk = createBulkUpload({ db, bucket: { name: "photos-bucket" }, now: () => clock });
  const stored = (uid) => db.store.get(`bulkDesks/${uid}`)?.data;

  // Never used: empty, and looking writes nothing
  assert.deepEqual(await bulk.open("ann"), { rev: 0, ship: "prepaid", unsorted: [], items: [], sorting: false, sortFailed: false, freeLeft: 3, moreOn: "January 1", keptUntil: null });
  assert.equal(db.writes, 0);

  // What was saved comes back, in the same order, with a link for each photo
  let result = await bulk.save("ann", edits(0, [item("a"), item("b", { title: "", price: null })], [id("loose2"), id("loose1")], "own"));
  assert.equal(result.ok, true);
  const opened = await bulk.open("ann");
  assert.deepEqual(result.desk, opened);
  assert.deepEqual([opened.rev, opened.ship], [1, "own"]);
  assert.deepEqual(opened.unsorted.map((photo) => photo.id), [id("loose2"), id("loose1")]);
  assert.deepEqual(opened.items.map((one) => one.id), [id("a"), id("b")]);
  assert.equal(opened.unsorted[0].url, `https://firebasestorage.googleapis.com/v0/b/photos-bucket/o/bulkUploads%2Fann%2F${id("loose2")}.jpg?alt=media&token=${id("loose2")}`);
  assert.deepEqual(opened.items[0], { ...item("a"), photos: opened.items[0].photos, match: null, filled: {}, why: "" });
  assert.deepEqual(opened.items[0].photos.map((photo) => photo.id), item("a").photoIds);
  assert.equal(stored("ann").updatedAt, 1_000);

  // One seller never sees or touches another's
  assert.equal((await bulk.open("bob")).items.length, 0);

  // An older tab is refused, gets the current desk, and changes nothing
  result = await bulk.save("ann", edits(0, [], []));
  assert.deepEqual([result.ok, result.status, result.code, result.desk.items.length], [false, 409, "stale", 2]);
  assert.equal(stored("ann").items.length, 2);

  // The answer to a save got lost and the page sends it again: fine, and not written twice
  const again = edits(0, [item("a"), item("b", { title: "", price: null })], [id("loose2"), id("loose1")], "own");
  let before = db.writes;
  result = await bulk.save("ann", again);
  assert.deepEqual([result.ok, result.desk.rev, db.writes], [true, 1, before]);

  // Two tabs save different things at the same moment: one wins, the other is told
  const race = await Promise.all([bulk.save("ann", edits(1, [item("a")])), bulk.save("ann", edits(1, [item("b")]))]);
  assert.deepEqual(race.map((one) => one.code ?? "ok").sort(), ["ok", "stale"]);
  assert.equal(stored("ann").rev, 2);

  // Only the server says what an item was matched to
  const match = { sku: "DD1391-100", proof: id("aTag"), image: null, facts: {} };
  result = await bulk.save("cat", edits(0, [item("a", { match, filled: { size: { from: "catalog", value: "10" } }, why: "trust me" })]));
  assert.deepEqual([result.desk.items[0].match, result.desk.items[0].filled, result.desk.items[0].why], [null, {}, ""]);

  const sorted = { ...item("a"), match, filled: { title: { from: "catalog", value: "Dunk Low" }, size: { from: "tag", value: "10" } }, why: "Two codes." };
  db.put("bulkDesks/dee", { rev: 5, ship: "prepaid", unsorted: [], items: [sorted], updatedAt: 1, free: { month: "2026-12", used: 2 } });
  result = await bulk.save("dee", edits(5, [item("a", { title: "My Dunks", match: null })]));
  assert.deepEqual(result.desk.items[0].match, match, "kept through a save");
  assert.equal(result.desk.items[0].why, "Two codes.");
  assert.deepEqual(result.desk.items[0].filled, sorted.filled, "what was suggested, whatever the seller wrote since");
  assert.deepEqual(stored("dee").free, { month: "2026-12", used: 2 }, "a save can't reset the month's count");
  // Splitting the tag photo into a new item doesn't carry the match over
  result = await bulk.save("dee", edits(6, [item("a", { photoIds: [id("aFront")] }), item("n", { photoIds: [id("aTag")] })]));
  assert.deepEqual(stored("dee").items.map(kindOf), ["review", "review"]);
  // Removed, then brought back with Undo: we still know what it is
  result = await bulk.save("dee", edits(7, [item("n", { photoIds: [id("aTag")] })], [id("aFront")]));
  assert.deepEqual([result.desk.items.length, "removed" in result.desk], [1, false]);
  result = await bulk.save("dee", edits(8, [item("a"), item("n", { photoIds: [id("aTag2")] })]));
  assert.deepEqual([result.desk.items[0].match, result.desk.items[0].filled, result.desk.items[0].why], [match, sorted.filled, "Two codes."]);
  assert.deepEqual([result.desk.items[1].match, stored("dee").removed], [null, []]);
  for (let i = 0; i < 25; i++) await bulk.save("dee", edits(9 + i, [item(`gone${i}x`)]));
  assert.equal(stored("dee").removed.length, 20, "only the latest are kept");
  assert.equal(stored("dee").removed.at(-1).id, id("gone23x"));

  // A size that isn't offered for the category is dropped, so none is left over on a bag
  const sizeOf = async (uid, changes) => (await bulk.save(uid, edits(0, [item("a", changes)]))).desk.items[0].size;
  assert.equal(await sizeOf("s1", { category: "women-bags" }), "");
  assert.equal(await sizeOf("s2", { category: "men-apparel" }), "");
  assert.equal(await sizeOf("s3", { size: "10.5" }), "10.5");

  // The most a desk can hold is allowed
  const photos = (count, name) => Array.from({ length: count }, (_, i) => id(`${name}${String(i).padStart(3, "0")}x`));
  const many = (count) => Array.from({ length: count }, (_, i) => item(`i${String(i).padStart(2, "0")}x`, { photoIds: photos(LIMITS.photosPerItem, `p${String(i).padStart(2, "0")}y`), title: "é".repeat(LIMITS.title), description: "é".repeat(LIMITS.description) }));
  const full = edits(0, many(LIMITS.items), photos(LIMITS.unsorted, "u"));
  assert.equal((await bulk.save("full", full)).ok, true);

  // Everything else is refused, and saves nothing
  before = db.writes;
  for (const [why, bad] of [
    ["no body", undefined], ["a list", []], ["no rev", { ...edits(0), rev: undefined }], ["rev as text", edits("0")],
    ["unknown shipping", edits(0, [], [], "pigeon")], ["no items", { ...edits(0), items: undefined }], ["unsorted as text", edits(0, [], "abc")],
    ["41 unsorted", edits(0, [], photos(LIMITS.unsorted + 1, "u"))], ["21 items", edits(0, many(LIMITS.items + 1))],
    ["9 photos", edits(0, [item("a", { photoIds: photos(9, "p") })])],
    ["a photo in two items", edits(0, [item("a"), item("b", { photoIds: item("a").photoIds })])],
    ["a photo sorted and unsorted", edits(0, [item("a")], [id("aFront")])],
    ["a photo twice in one item", edits(0, [item("a", { photoIds: [id("x"), id("x")] })])],
    ["the same item twice", edits(0, [item("a"), item("a", { photoIds: [] })])],
    ["a path as a photo", edits(0, [], ["../../listings/bob/x"])], ["a path as an item", edits(0, [item("a", { id: "../x" })])],
    ["a photo id that isn't text", edits(0, [], [[id("x")]])], ["an empty item", edits(0, [null])],
    ["long title", edits(0, [item("a", { title: "x".repeat(81) })])], ["title as a number", edits(0, [item("a", { title: 5 })])],
    ["long brand", edits(0, [item("a", { brand: "x".repeat(61) })])], ["long description", edits(0, [item("a", { description: "x".repeat(1001) })])],
    ["unknown category", edits(0, [item("a", { category: "men-hoodies" })])], ["unknown color", edits(0, [item("a", { color: "teal" })])],
    ["unknown condition", edits(0, [item("a", { condition: "mint" })])], ["size as a number", edits(0, [item("a", { size: 10 })])],
    ["price as text", edits(0, [item("a", { price: "120" })])], ["negative price", edits(0, [item("a", { price: -1 })])], ["endless price", edits(0, [item("a", { price: Infinity })])],
    ...[undefined, 0, -1, 1.5, "2", 2 ** 53].map((quantity) => [`quantity ${quantity}`, edits(0, [item("a", { quantity })])]),
    ["missing price", edits(0, [item("a", { price: undefined })])], ["unknown item shipping", edits(0, [item("a", { ship: "pigeon" })])],
    ["unknown answer", edits(0, [item("a", { answer: "maybe" })])], ["a tick as text", edits(0, [item("a", { checked: "yes" })])], ["size tick as text", edits(0, [item("a", { sizeOk: 1 })])],
  ]) {
    result = await bulk.save("eve", bad);
    assert.deepEqual([result.ok, result.status, result.code], [false, 400, "invalid"], why);
    assert.ok(result.message, why);
  }
  assert.equal(db.writes, before);

  // Over the web
  const app = express();
  app.use(express.json());
  const verifyAuth = (req, res, next) => {
    if (!req.headers.authorization) return res.status(401).json({ message: "Missing headers" });
    req.token = { uid: req.headers.authorization.split(" ")[1] };
    next();
  };
  registerBulkRoutes(app, bulk, verifyAuth);
  const server = app.listen(0);
  const call = async (method, body, uid = "web") => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/bulk`, {
      method, headers: { "Content-Type": "application/json", ...(uid && { Authorization: `Bearer ${uid}` }) }, body: body && JSON.stringify(body),
    });
    return { status: res.status, cache: res.headers.get("cache-control"), body: await res.json() };
  };
  try {
    assert.equal((await call("GET", undefined, null)).status, 401);
    assert.equal((await call("PUT", edits(0), null)).status, 401);
    let answer = await call("GET");
    assert.deepEqual([answer.status, answer.body.desk.rev, answer.cache], [200, 0, "no-store"]);
    answer = await call("PUT", { ...edits(0, [item("a")]), uid: "ann" });
    assert.deepEqual([answer.status, answer.body.desk.rev, stored("web").items.length], [200, 1, 1], "the login decides whose desk it is");
    answer = await call("PUT", edits(0));
    assert.deepEqual([answer.status, answer.body.code, answer.body.desk.rev], [409, "stale", 1]);
    assert.equal((await call("PUT", { rev: 1 })).status, 400);
    assert.equal((await call("PUT", full, "full2")).status, 200, "a full desk fits in one request");

    // The database is down: a plain answer, and the server keeps running
    const log = console.error;
    console.error = () => {};
    const working = db.runTransaction;
    db.runTransaction = async () => { throw new Error("secret database detail"); };
    answer = await call("PUT", edits(1));
    db.runTransaction = working;
    console.error = log;
    assert.equal(answer.status, 500);
    assert.ok(!JSON.stringify(answer.body).includes("secret"));
    assert.equal((await call("GET")).status, 200);
  } finally {
    server.close();
  }

  console.log("bulk desk self-check passed");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
