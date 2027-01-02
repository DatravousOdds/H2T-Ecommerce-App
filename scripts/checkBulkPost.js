// Self-check for postItem in services/bulkUpload/index.js: node scripts/checkBulkPost.js
// Stand-ins for the database and Storage. Nothing real is read or written.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const express = require("express");
const { createBulkUpload, registerBulkRoutes } = require("../services/bulkUpload");
const { renderProductPage } = require("../services/productPage");
const { renderShopPage } = require("../services/shopPage");

// Like Firestore: all or nothing, runs again when something it read has changed, and create() never overwrites
function fakeDb() {
  const store = new Map();
  const read = (path) => ({ exists: store.has(path), data: () => structuredClone(store.get(path)) });
  return {
    store,
    collection: (name) => ({
      doc: (id) => {
        if (!id || id.includes("/")) throw new Error(`Not a document id: ${id}`);
        return { path: `${name}/${id}`, get: async () => read(`${name}/${id}`) };
      },
    }),
    async runTransaction(body) {
      for (;;) {
        const seen = [], pending = [];
        const result = await body({
          get: async (ref) => {
            const found = read(ref.path);
            seen.push([ref.path, found.data()]);
            await new Promise(setImmediate);
            return found;
          },
          set: (ref, data) => pending.push([ref.path, data, false]),
          create: (ref, data) => pending.push([ref.path, data, true]),
        });
        if (seen.some(([path, data]) => !isDeepStrictEqual(store.get(path), data))) continue;
        for (const [path, , isNew] of pending) if (isNew && store.has(path)) throw Object.assign(new Error("ALREADY_EXISTS"), { code: 6 });
        for (const [path, data] of pending) {
          assert.ok(Object.values(data).every((value) => value !== undefined), "undefined is not a Firestore value");
          store.set(path, structuredClone(data));
        }
        return result;
      }
    },
  };
}

const id = (name) => name.padEnd(20, "0");
const address = { address: "1 Main St", city: "Austin", state: "TX", zipCode: "78701", country: "US" };
const phone = { firstName: "Ann", lastName: "Lee", shipping: { phoneNumber: "+1 (415) 555-0142", ...address } };
const item = (name, changes) => ({
  id: id(name), photoIds: [id(`${name}Front`), id(`${name}Tag`)], title: " Dunk Low ", brand: "Nike ", category: "men-sneakers", color: "black",
  size: "10", condition: "good", price: 120, quantity: 1, description: "Worn twice.\n", ship: "", answer: null, sizeOk: false, checked: true,
  match: null, filled: {}, why: "", ...changes,
});

// A fresh shop: ann's items on her desk, and their photos in Storage
function setup(items, { ship = "own", profile = phone } = {}) {
  const db = fakeDb();
  const files = new Map(items.flatMap((one) => one.photoIds).map((photo) => [`bulkUploads/ann/${photo}.jpg`, `picture ${photo}`]));
  const hooks = {};
  const bucket = {
    name: "photos-bucket",
    file: (name) => ({
      name,
      async copy(to, options) {
        await hooks.copy?.(name);
        if (!files.has(name)) throw Object.assign(new Error("No such object"), { code: 404 });
        if (files.has(to.name) && options?.preconditionOpts?.ifGenerationMatch === 0) throw Object.assign(new Error("Precondition Failed"), { code: 412 });
        files.set(to.name, files.get(name));
      },
      async getMetadata() {
        if (!files.has(name)) throw Object.assign(new Error("No such object"), { code: 404 });
        return [{ generation: "7" }];
      },
      async delete(options) {
        assert.equal(options.ifGenerationMatch, "7");
        if (hooks.delete) throw new Error("Storage is down");
        files.delete(name);
      },
    }),
  };
  db.store.set("bulkDesks/ann", { rev: 3, ship, unsorted: [id("loose")], items, updatedAt: 1, free: { month: "2026-12", used: 2 } });
  if (profile) db.store.set("userProfiles/ann", profile);
  const clock = { now: Date.UTC(2026, 11, 26) };
  const quotes = [];
  const quoteRates = async (details, options) => {
    assert.deepEqual(options, { everyCarrier: true }, "nobody checks the price, so every carrier must answer");
    quotes.push(details);
    return hooks.quote ? hooks.quote(details) : [
      { carrierCode: "ups_walleted", serviceCode: "ups_ground", serviceName: "UPS Ground", shipmentCost: 8, otherCost: 0.784 },
      { carrierCode: "stamps_com", serviceCode: "usps_priority_mail", serviceName: "USPS Priority Mail", shipmentCost: 11, otherCost: 0 },
    ];
  };
  const real = createBulkUpload({ db, bucket, quoteRates, now: () => clock.now });
  // The seller agreed to $99, unless a check says otherwise
  const bulk = { ...real, postItem: (uid, itemId, ...cost) => real.postItem(uid, itemId, ...(cost.length ? cost : [99])) };
  return { clock, quotes, db, files, hooks, bulk, desk: () => db.store.get("bulkDesks/ann"), listing: (name) => db.store.get(`listings/${id(name)}`), listings: () => [...db.store.keys()].filter((key) => key.startsWith("listings/")) };
}

(async () => {
  // Posted: the same listing the one-item form saves (checkSellerForm.cjs), and off the desk
  let shop = setup([item("a"), item("b")]);
  let result = await shop.bulk.postItem("ann", id("a"));
  const link = (photo) => `https://firebasestorage.googleapis.com/v0/b/photos-bucket/o/listings%2Fann%2F${id("a")}%2F${id(photo)}.jpg?alt=media&token=${id(photo)}`;
  assert.deepEqual(shop.listing("a"), {
    listingId: id("a"), userId: "ann", productName: "Dunk Low", listingPrice: 120, description: "Worn twice.", brand: "Nike", condition: "good",
    size: "10", color: "black", category: "sneakers", categoryMeta: "men", quantity: 1, listingType: "standard", status: "active", shipping: "",
    images: [
      { url: link("aFront"), path: `listings/ann/${id("a")}/${id("aFront")}.jpg`, isPrimary: true, index: 0 },
      { url: link("aTag"), path: `listings/ann/${id("a")}/${id("aTag")}.jpg`, isPrimary: false, index: 1 },
    ],
    createdAt: new Date(Date.UTC(2026, 11, 26)),
  });
  assert.deepEqual([result.ok, result.listing, result.desk.items.map((one) => one.id)], [true, { id: id("a"), coverUrl: link("aFront") }, [id("b")]]);
  assert.deepEqual([shop.desk().rev, shop.desk().unsorted, shop.desk().free.used], [4, [id("loose")], 2], "the rest of the desk is left alone");
  assert.deepEqual([...shop.files.keys()].sort(), [`bulkUploads/ann/${id("bFront")}.jpg`, `bulkUploads/ann/${id("bTag")}.jpg`, shop.listing("a").images[0].path, shop.listing("a").images[1].path].sort());

  // The real shop pages can show it
  const page = (name) => fs.readFileSync(path.join(__dirname, "../public", name), "utf8");
  const saved = shop.listing("a");
  const product = renderProductPage(page("shop/product.html"), saved.listingId, saved);
  assert.ok(product.includes("<title>Dunk Low | Hexxo</title>") && product.includes("$120.00"));
  assert.ok(renderShopPage(page("shop/shop.html"), [{ id: saved.listingId, ...saved }]).includes(link("aFront").replace(/&/g, "&amp;")));

  // Asked again after a lost answer: still posted, still one listing
  result = await shop.bulk.postItem("ann", id("a"));
  assert.deepEqual([result.ok, result.listing.coverUrl, shop.listings().length, shop.desk().rev], [true, link("aFront"), 1, 4]);
  // Someone else asking about it, or an item that never was
  for (const [uid, which] of [["bob", id("a")], ["bob", id("b")], ["ann", id("zz")], ["ann", "../x"]]) {
    result = await shop.bulk.postItem(uid, which);
    assert.deepEqual([result.ok, result.status, result.code], [false, 404, "gone"]);
  }
  assert.equal(shop.listings().length, 1);

  // Details by kind of item
  const posted = async (changes, options) => {
    const one = setup([item("a", changes)], options);
    const answer = await one.bulk.postItem("ann", id("a"));
    assert.equal(answer.ok, true, JSON.stringify(answer));
    return one.listing("a");
  };
  assert.equal((await posted({ color: "" })).color, null);
  assert.equal((await posted({ price: 19.999 })).listingPrice, 20);
  assert.equal((await posted({ quantity: 5 })).quantity, 5);
  let bag = await posted({ category: "women-bags", size: "" });
  assert.deepEqual([bag.category, bag.categoryMeta, bag.size], ["bags", "women", ""]);
  bag = await posted({ category: "other", size: "" });
  assert.deepEqual([bag.category, bag.categoryMeta], ["other", "other"]);
  const match = { sku: "DD1391-100", proof: id("aTag"), image: null, facts: {} };
  assert.equal((await posted({ match, checked: false })).styleCode, "DD1391-100");
  assert.ok(!("styleCode" in await posted({ match, answer: "no" })), "the seller said it isn't that product");
  assert.equal((await posted({ ship: "own" }, { ship: "prepaid" })).shipping, "");

  // Refused: nothing is listed, copied or taken off the desk
  const refused = async (code, changes, options, message) => {
    const one = setup([item("a", changes)], options);
    const [before, stored] = [structuredClone(one.desk()), one.files.size];
    const answer = await one.bulk.postItem("ann", id("a"));
    assert.deepEqual([answer.ok, answer.status, answer.code, answer.desk.items.length], [false, 409, code, 1], JSON.stringify([changes, options]));
    if (message) assert.match(answer.message, message);
    assert.deepEqual([one.listings().length, one.files.size, one.desk()], [0, stored, before]);
  };
  await refused("not_ready", { checked: false }, {}, /your review/);
  await refused("not_ready", { quantity: null }, {}, /quantity/);
  await refused("not_ready", { price: null, title: " " }, {}, /title, price/);
  await refused("not_ready", { match: { ...match, proof: null } }, {}, /confirm the product/);
  await refused("not_ready", { photoIds: [] });
  // A prepaid label needs somewhere to ship from; shipping it yourself doesn't
  for (const field of Object.keys(address)) await refused("address", {}, { ship: "prepaid", profile: { ...phone, shipping: { ...phone.shipping, [field]: "" } } });
  await posted({}, { profile: { ...phone, shipping: { phoneNumber: "4155550142" } } });
  for (const profile of [null, {}, { ...phone, firstName: " " }, { ...phone, lastName: undefined }, { ...phone, shipping: undefined }, { ...phone, shipping: { phoneNumber: "555-0142" } },
    { ...phone, shipping: {}, phoneNumber: "4155550142" }, { ...phone, shipping: { phoneNumber: 5 } }]) await refused("contact", {}, { profile });

  // Prepaid: the shipping the one-item form saves, with the usual box and the cheapest price
  const ask = (length, width, height, weight) => ({
    fromPostalCode: "78701", toState: "MO", toCountry: "US", toPostalCode: "64101",
    weight: { value: weight, units: "pounds" }, dimensions: { units: "inches", length, width, height }, packageCode: "package",
  });
  for (const [category, size, kind, ...box] of [["men-sneakers", "10", "sneakers", 14, 10, 6, 2.5], ["women-shoes", "8", "shoes", 14, 10, 6, 3],
    ["men-apparel", "M", "apparel", 14, 12, 4, 1.5], ["women-bags", "", "bags", 14, 12, 6, 3], ["other", "", "other", 12, 9, 4, 1]]) {
    shop = setup([item("a", { category, size })], { ship: "prepaid" });
    assert.equal((await shop.bulk.postItem("ann", id("a"))).ok, true);
    const [length, width, height, weight] = box.map(String);
    assert.deepEqual(shop.listing("a").shipping, {
      carrierCode: "ups_walleted", serviceCode: "ups_ground", service_name: "UPS Ground", estimateRate: 8.78,
      parcel: { length, width, height, weight, category: kind },
    });
    // "other" asks for a box too: that is the label that gets bought
    assert.deepEqual(shop.quotes, [ask(...box)]);
  }
  shop = setup([item("a", { ship: "prepaid" })]);
  await shop.bulk.postItem("ann", id("a"));
  assert.equal(shop.listing("a").shipping.carrierCode, "ups_walleted", "one prepaid item in a ship-it-yourself batch");
  shop = setup([item("a")]);
  await shop.bulk.postItem("ann", id("a"));
  assert.equal(shop.quotes.length, 0, "no price is asked for when the seller ships");

  // ShipStation allows few price checks a minute, so the same box from the same place is asked once, for 10 minutes
  shop = setup(["a", "b", "c", "d", "e"].map((name) => item(name, name === "c" ? { category: "women-bags", size: "" } : {})), { ship: "prepaid" });
  await Promise.all(["a", "b", "c"].map((name) => shop.bulk.postItem("ann", id(name))));
  assert.equal(shop.quotes.length, 2);
  shop.clock.now += 11 * 60 * 1000;
  await shop.bulk.postItem("ann", id("d"));
  assert.equal(shop.quotes.length, 3);
  shop.db.store.set("userProfiles/ann", { ...phone, shipping: { ...phone.shipping, zipCode: "10001" } });
  await shop.bulk.postItem("ann", id("e"));
  assert.deepEqual([shop.quotes.length, shop.quotes[3].fromPostalCode, shop.listings().length], [4, "10001", 5]);

  // A label dearer than the seller agreed to isn't used; the same or cheaper is
  for (const [seen, code] of [[8.77, "label_price"], [0, "label_price"], [undefined, "label_price"], ["abc", "label_price"], [8.78, undefined], [12, undefined]]) {
    shop = setup([item("a")], { ship: "prepaid" });
    result = await shop.bulk.postItem("ann", id("a"), seen);
    assert.deepEqual([result.code, shop.listings().length], [code, code ? 0 : 1], String(seen));
    if (code) assert.match(result.message, /\$8\.78/);
  }

  // Label prices before posting: once per kind, and posting then uses the same price
  shop = setup([item("a")], { ship: "prepaid" });
  assert.deepEqual(await shop.bulk.labelPrices("ann", ["sneakers", "bags", "sneakers"]), { ok: true, prices: { sneakers: 8.78, bags: 8.78 } });
  assert.deepEqual(shop.quotes, [ask(14, 10, 6, 2.5), ask(14, 12, 6, 3)]);
  await shop.bulk.postItem("ann", id("a"));
  assert.deepEqual([shop.quotes.length, shop.listing("a").shipping.estimateRate], [2, 8.78]);
  for (const kinds of [[], [""], ["sneakers", "sofas"], ["constructor"], ["men-sneakers"]]) assert.equal((await shop.bulk.labelPrices("ann", kinds)).code, "invalid", String(kinds));
  shop.hooks.quote = async ({ weight }) => { if (weight.value === 1.5) throw new Error("ShipStation is down"); return [{ carrierCode: "x", shipmentCost: 5, otherCost: 0 }]; };
  assert.deepEqual((await shop.bulk.labelPrices("ann", ["apparel", "hats"])).prices, { apparel: null, hats: 5 }, "one that fails doesn't lose the others");
  for (const profile of [null, {}, { ...phone, shipping: { ...phone.shipping, zipCode: "" } }]) {
    shop = setup([item("a")], { profile });
    result = await shop.bulk.labelPrices("ann", ["sneakers"]);
    assert.deepEqual([result.ok, result.status, result.code, shop.quotes.length], [false, 409, "address", 0]);
  }

  // No price: the item stays, and trying again asks again
  const free = { carrierCode: "x", serviceCode: "x", serviceName: "X", shipmentCost: 0, otherCost: 0 };
  for (const quote of [async () => { throw new Error("ShipStation is down"); }, async () => [], async () => [free, { ...free, shipmentCost: undefined }]]) {
    shop = setup([item("a")], { ship: "prepaid" });
    const [before, stored] = [structuredClone(shop.desk()), shop.files.size];
    shop.hooks.quote = quote;
    result = await shop.bulk.postItem("ann", id("a"));
    assert.deepEqual([result.ok, result.status, result.code, result.desk.items.length, shop.listings().length, shop.files.size, shop.desk()], [false, 409, "rates", 1, 0, stored, before]);
    shop.hooks.quote = null;
    assert.equal((await shop.bulk.postItem("ann", id("a"))).ok, true);
  }

  // A photo is gone
  shop = setup([item("a")]);
  shop.files.delete(`bulkUploads/ann/${id("aTag")}.jpg`);
  result = await shop.bulk.postItem("ann", id("a"));
  assert.deepEqual([result.ok, result.code, shop.listings().length, shop.desk().items.length], [false, "photo_missing", 0, 1]);

  // Two requests at the same moment: one listing, and both hear it was posted
  for (const slow of ["aFront", "aTag"]) {
    shop = setup([item("a"), item("b")]);
    let calls = 0;
    shop.hooks.copy = async (name) => { if (name.includes(slow) && ++calls === 2) await new Promise((resolve) => setTimeout(resolve, 20)); };
    const both = await Promise.all([shop.bulk.postItem("ann", id("a")), shop.bulk.postItem("ann", id("a"))]);
    assert.deepEqual([both.map((one) => one.ok), both.map((one) => one.listing?.id), shop.listings().length, shop.desk().items.length, shop.desk().rev], [[true, true], [id("a"), id("a")], 1, 1, 4]);
  }
  // Two different items at the same moment
  shop = setup([item("a"), item("b")]);
  await Promise.all([shop.bulk.postItem("ann", id("a")), shop.bulk.postItem("ann", id("b"))]);
  assert.deepEqual([shop.listings().length, shop.desk().items.length], [2, 0]);

  // Edited in another tab while its photos were being copied: the old version isn't posted
  for (const edit of [(desk) => ({ ...desk, items: [item("a", { price: 5 })] }), (desk) => ({ ...desk, ship: "prepaid" })]) {
    shop = setup([item("a")]);
    shop.hooks.copy = async () => { shop.hooks.copy = null; shop.db.store.set("bulkDesks/ann", edit(shop.desk())); };
    result = await shop.bulk.postItem("ann", id("a"));
    assert.deepEqual([result.ok, result.status, result.code, shop.listings().length, shop.desk().items.length], [false, 409, "changed", 0, 1]);
  }
  shop = setup([item("a")]);
  shop.hooks.copy = async () => { shop.hooks.copy = null; shop.db.store.set("bulkDesks/ann", { ...shop.desk(), items: [] }); };
  assert.equal((await shop.bulk.postItem("ann", id("a"))).code, "gone", "deleted meanwhile");

  // An id that is already someone's listing never replaces it
  shop = setup([item("a")]);
  shop.db.store.set(`listings/${id("a")}`, { userId: "bob", productName: "Bob's" });
  result = await shop.bulk.postItem("ann", id("a"));
  assert.deepEqual([result.code, shop.listing("a").productName, shop.desk().items.length], ["taken", "Bob's", 1]);
  // Even when it appears while the photos are being copied
  shop = setup([item("a")]);
  shop.hooks.copy = async () => { shop.db.store.set(`listings/${id("a")}`, { userId: "bob", productName: "Bob's" }); };
  result = await shop.bulk.postItem("ann", id("a"));
  assert.deepEqual([result.code, shop.listing("a").productName, result.desk.items.length], ["taken", "Bob's", 1]);

  // Posted, then put back on the desk with a new price and another picture: the live listing and its photo stay as they are
  shop = setup([item("a")]);
  await shop.bulk.postItem("ann", id("a"));
  const live = shop.listing("a").images[0].path;
  shop.db.store.set("bulkDesks/ann", { ...shop.desk(), items: [item("a", { price: 80 })] });
  for (const photo of item("a").photoIds) shop.files.set(`bulkUploads/ann/${photo}.jpg`, "another picture");
  result = await shop.bulk.postItem("ann", id("a"));
  assert.deepEqual([result.ok, result.code, shop.listing("a").listingPrice, shop.files.get(live)], [false, "taken", 120, `picture ${id("aFront")}`]);
  // The same, but its listing was deleted: its photos are there from before, and that is fine
  shop = setup([item("a")]);
  shop.files.set(`listings/ann/${id("a")}/${id("aFront")}.jpg`, "already copied");
  assert.equal((await shop.bulk.postItem("ann", id("a"))).ok, true);
  assert.equal(shop.files.get(live), "already copied");

  // Asked again after the seller took the listing's photos off: still posted
  shop = setup([]);
  shop.db.store.set(`listings/${id("a")}`, { userId: "ann", images: [] });
  result = await shop.bulk.postItem("ann", id("a"));
  assert.deepEqual([result.ok, result.listing.coverUrl], [true, ""]);

  // Any other database trouble is passed on, not mistaken for that
  shop = setup([item("a")]);
  shop.db.runTransaction = async () => { throw Object.assign(new Error("down"), { code: 14 }); };
  await assert.rejects(shop.bulk.postItem("ann", id("a")), /down/);

  // Clearing up failed: it is posted all the same
  shop = setup([item("a")]);
  shop.hooks.delete = true;
  assert.equal((await shop.bulk.postItem("ann", id("a"))).ok, true);

  // Over the web
  shop = setup([item("a")]);
  const app = express();
  app.use(express.json());
  registerBulkRoutes(app, shop.bulk, (req, res, next) => {
    if (!req.headers.authorization) return res.status(401).json({ message: "Missing headers" });
    req.token = { uid: req.headers.authorization.split(" ")[1] };
    next();
  });
  const server = app.listen(0);
  const post = (uid) => fetch(`http://127.0.0.1:${server.address().port}/api/bulk/items/${id("a")}/post`, { method: "POST", headers: uid && { Authorization: `Bearer ${uid}` } });
  try {
    assert.equal((await post()).status, 401);
    const labels = (query, headers = { Authorization: "Bearer ann" }) => fetch(`http://127.0.0.1:${server.address().port}/api/bulk/labels${query}`, { headers });
    assert.deepEqual([(await labels("?kinds=sneakers", {})).status, (await labels("")).status, (await labels("?kinds=a&kinds=b")).status], [401, 400, 400]);
    assert.deepEqual(await (await labels("?kinds=sneakers,hats")).json(), { prices: { sneakers: 8.78, hats: 8.78 } });
    assert.equal((await post("bob")).status, 404);
    const answer = await post("ann");
    assert.deepEqual([answer.status, (await answer.json()).listing.id], [200, id("a")]);
  } finally {
    server.close();
  }

  console.log("bulk post self-check passed");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
