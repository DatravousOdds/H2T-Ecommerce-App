"use strict";

// Checks the style-code lookup (services/verifiedCheck/catalog.js):
//   node scripts/testCatalogLookup.js
// The catalogue and the database are pretend ones in this process. No request
// leaves this computer and none of the monthly KicksDB allowance is used.

const assert = require("node:assert/strict");
const { createCatalog } = require("../services/verifiedCheck/catalog");

const DAY = 24 * 60 * 60 * 1000;

(async () => {
  // ---- A pretend database ----
  const saved = new Map();
  let saveFails = false;
  const db = {
    collection: (name) => ({
      doc: (id) => ({
        get: async () => ({ data: () => saved.get(`${name}/${id}`) }),
        set: async (value) => {
          if (saveFails) throw new Error("the database is down");
          saved.set(`${name}/${id}`, value);
        },
      }),
    }),
  };

  // ---- A pretend catalogue ----
  const asked = [];
  let answer = () => ({ status: 200, data: [] });
  globalThis.fetch = async (url, options) => {
    asked.push({ url, options });
    const { status, data, throws } = answer(url);
    if (throws) throw throws;
    return new Response(JSON.stringify({ data }), { status });
  };
  const dunk = { sku: "DD1391-100", brand: "Nike", title: "Nike Dunk Low Retro White Black Panda", model: "Dunk Low", image: "https://images.stockx.com/dunk.jpg" };

  // How long a lookup is waited on
  const waits = [];
  const timeout = AbortSignal.timeout;
  AbortSignal.timeout = (ms) => { waits.push(ms); return timeout(ms); };

  let clock = 1_800_000_000_000;
  const { findStyle } = createCatalog({ db, apiKey: "test-key", now: () => clock });
  const quiet = async (work) => {
    const original = console.error;
    console.error = () => {};
    try { return await work(); } finally { console.error = original; }
  };

  // Found: asked once, by the code as read, with the key and a time limit
  answer = () => ({ status: 200, data: [{ ...dunk, sku: "DD1391-101", title: "Another colourway" }, dunk] });
  const found = await findStyle("DD1391100", "DD1391-100");
  assert.deepEqual(found, { status: "found", sku: "DD1391-100", brand: "Nike", name: dunk.title, image: dunk.image, checkedAt: clock }, "the exact code wins, even below a near one");
  assert.equal(asked.length, 1);
  assert.equal(asked[0].url, "https://api.kicks.dev/v3/stockx/products?query=DD1391-100&limit=50");
  assert.equal(asked[0].options.headers.Authorization, "Bearer test-key");
  assert.ok(asked[0].options.signal instanceof AbortSignal);
  assert.deepEqual(waits, [15000], "a slow catalogue is waited on for 15 seconds at most");
  assert.deepEqual(saved.get("catalogSkus/DD1391100"), found, "the answer is kept");

  // Kept answers aren't paid for again, however old
  clock += 400 * DAY;
  assert.deepEqual(await findStyle("DD1391100", "DD1391-100"), found);
  assert.equal(asked.length, 1, "a found code is never asked about twice");

  // The code as the catalogue writes it doesn't have to look like the tag
  answer = () => ({ status: 200, data: [{ ...dunk, sku: "cw1590 1OO", image: "http://images.stockx.com/x.jpg", title: "", model: "Dunk Low Kids" }] });
  const kids = await findStyle("CW1590100", "CW1590-100");
  assert.equal(kids.status, "found", "case, spaces and O for zero don't count");
  assert.equal(kids.image, null, "only https pictures are kept");
  assert.equal(kids.name, "Dunk Low Kids", "the model name stands in for a missing title");

  // A product with two codes is found by either, as the real catalogue writes it
  answer = () => ({ status: 200, data: [{ ...dunk, sku: "BZ0057/B75806", brand: "adidas", title: "adidas Samba OG Cloud White Core Black" }] });
  for (const code of ["B75806", "BZ0057"]) {
    assert.equal((await findStyle(code, code)).sku, "BZ0057/B75806", `${code} is one of its codes`);
  }
  assert.equal((await findStyle("B7580", "B7580")).status, "unclear", "part of one of them is only near");

  // Long text from the catalogue is cut short, and only a whole https address is kept as its photo
  answer = () => ({ status: 200, data: [{ sku: "AB1234-001", brand: "B".repeat(100), title: "T".repeat(500), image: `https://x.test/${"i".repeat(900)}` }] });
  const long = await findStyle("AB1234001", "AB1234-001");
  assert.deepEqual([long.brand.length, long.name.length, long.image], [40, 120, null], "an address cut short would be a broken one");
  for (const [image, n] of [[["https://a.test/1.jpg", "https://b.test/2.jpg"], 1], ["https://", 2], ["javascript:alert(1)", 3], [42, 4]]) {
    answer = () => ({ status: 200, data: [{ ...dunk, sku: `AB1234-00${n + 1}`, image }] });
    assert.equal((await findStyle(`AB123400${n + 1}`, `AB1234-00${n + 1}`)).image, null, `no photo from ${JSON.stringify(image)}`);
  }

  // Not found, or only part of a code matched. Kept with the spelling searched for.
  answer = () => ({ status: 200, data: [dunk] });
  assert.deepEqual(await findStyle("ZZ9999999", "ZZ9999-999"), { status: "missing", query: "ZZ9999-999", checkedAt: clock });
  assert.equal((await findStyle("DD1391", "DD1391")).status, "unclear", "a code missing its colour part matches more than one shoe");
  assert.equal((await findStyle("DD1391100777", "DD1391-100-777")).status, "unclear", "a code with extra on the end");
  answer = () => ({ status: 200, data: [] });
  assert.equal((await findStyle("QQ3333333", "QQ3333-333")).status, "missing", "no results at all");
  // An answer that couldn't have shown the shoe proves nothing, so it isn't kept
  for (const [what, data] of [["no list", undefined], ["not a list", { items: [dunk] }], ["results without codes", [{ ...dunk, sku: null }, { ...dunk, sku: "N/A" }, { ...dunk, sku: "/" }, null]]]) {
    answer = () => ({ status: 200, data });
    assert.deepEqual(await quiet(() => findStyle("QQ1111111", "QQ1111-111")), { status: "unavailable" }, what);
    assert.equal(saved.has("catalogSkus/QQ1111111"), false, what);
  }

  // A miss is asked about again after a month, in case it's a new release
  const before = asked.length;
  clock += 29 * DAY;
  assert.equal((await findStyle("ZZ9999999", "ZZ9999-999")).status, "missing");
  assert.equal((await findStyle("DD1391", "DD1391")).status, "unclear");
  assert.equal(asked.length, before, "not within the month");
  answer = () => ({ status: 200, data: [{ ...dunk, sku: "ZZ9999-999" }] });
  clock += 2 * DAY;
  assert.equal((await findStyle("ZZ9999999", "ZZ9999-999")).status, "found", "but after it");

  // A miss for one way of reading a code says nothing about another
  answer = () => ({ status: 200, data: [] });
  assert.equal((await findStyle("D01234100", "D01234-100")).status, "missing", "a zero misread for the letter O");
  answer = () => ({ status: 200, data: [{ ...dunk, sku: "DO1234-100" }] });
  assert.equal((await findStyle("D01234100", "DO1234-100")).status, "found", "the right spelling is asked about, not given the miss");
  assert.equal((await findStyle("D01234100", "D01234-100")).status, "found", "and once found, any spelling is");

  // When the catalogue can't answer, nothing is kept, so the next check asks again
  for (const [what, reply] of [["an error", { status: 500 }], ["a network failure", { throws: new TypeError("fetch failed") }], ["a time-out", { throws: new DOMException("timed out", "TimeoutError") }]]) {
    answer = () => reply;
    assert.deepEqual(await quiet(() => findStyle("XX1000000", "XX1000-000")), { status: "unavailable" }, what);
    assert.equal(saved.has("catalogSkus/XX1000000"), false, `nothing is kept after ${what}`);
  }
  answer = () => ({ status: 200, data: [{ ...dunk, sku: "XX1000-000" }] });
  assert.equal((await findStyle("XX1000000", "XX1000-000")).status, "found");

  // An answer that can't be kept still counts for this check
  saveFails = true;
  answer = () => ({ status: 200, data: [{ ...dunk, sku: "YY1000-000" }] });
  assert.equal((await quiet(() => findStyle("YY1000000", "YY1000-000"))).status, "found");
  saveFails = false;

  // No key: nothing is asked
  const count = asked.length;
  assert.deepEqual(await createCatalog({ db, apiKey: undefined }).findStyle("WW1000000", "WW1000-000"), { status: "unavailable" });
  assert.equal(asked.length, count);

  // Out of allowance: the shared pause stops the next lookups going out at all
  answer = () => ({ status: 429, data: [] });
  assert.deepEqual(await quiet(() => findStyle("VV1000000", "VV1000-000")), { status: "unavailable" });
  const paused = asked.length;
  assert.deepEqual(await quiet(() => findStyle("VV2000000", "VV2000-000")), { status: "unavailable" });
  assert.equal(asked.length, paused, "paused calls never leave the server");
  assert.equal((await findStyle("DD1391100", "DD1391-100")).status, "found", "kept answers still work while paused");

  console.log("catalogue lookup self-check passed");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
