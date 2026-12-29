"use strict";

// Checks bulk upload's catalogue step: the monthly limit and the name search in
// services/verifiedCheck/catalog.js, and services/bulkUpload/matcher.js.
//   node scripts/checkBulkCatalog.js
// The catalogue and the database are pretend ones. None of the monthly KicksDB
// allowance is used. scripts/testCatalogLookup.js covers looking up a code.

const assert = require("node:assert/strict");
const { createCatalog, createSpend, printed } = require("../services/verifiedCheck/catalog");
const { matchGroups } = require("../services/bulkUpload/matcher");

const DAY = 24 * 60 * 60 * 1000;

(async () => {
  const { kindOf, needs } = await import("../public/js/core/bulkItem.js");
  const saved = new Map();
  let down = false;
  let open = 0;
  const doc = (path) => ({
    path,
    get: async () => { if (down) throw new Error("the database is down"); return { data: () => saved.get(path) }; },
    set: async (value) => { if (Object.values(value).includes(undefined)) throw new Error("undefined can't be saved"); saved.set(path, value); },
  });
  const db = {
    collection: (name) => ({ doc: (id) => { assert.ok(!id.includes("/"), "a slash would point somewhere else"); return doc(`${name}/${id}`); } }),
    runTransaction: async (work) => {
      if (down) throw new Error("the database is down");
      assert.equal(++open, 1, "counts are never fought over");
      await new Promise(setImmediate);
      const answer = await work({ get: (ref) => ref.get(), set: (ref, value) => { saved.set(ref.path, value); } });
      open--;
      return answer;
    },
  };
  const asked = [];
  let answer = () => ({ data: [] });
  globalThis.fetch = async (url) => {
    const query = new URL(url).searchParams.get("query");
    asked.push(query);
    const { status = 200, data } = answer(query);
    return new Response(JSON.stringify({ data }), { status });
  };
  const errors = [];
  console.error = (...parts) => errors.push(parts.join(" "));

  const panda = { sku: "DD1391-100", brand: "Nike", title: "Nike Dunk Low Retro White Black Panda", model: "Dunk Low", gender: "men", image: "https://images.stockx.com/dunk.jpg" };
  const pandaWomens = { ...panda, sku: "DD1503-101", title: "Nike Dunk Low White Black (Women's)", gender: "women" };
  let clock = Date.UTC(2026, 11, 30);
  const now = () => clock;

  // ---- The monthly limit ----
  const count = () => saved.get("apiBudgets/kicksdb");
  const spend = createSpend({ db, now, limits: { code: 5, name: 3 } });
  assert.deepEqual(await Promise.all(Array.from({ length: 4 }, () => spend("name"))), [true, true, true, false], "names stop first");
  assert.deepEqual(await Promise.all([spend("code"), spend("code"), spend("code")]), [true, true, false], "codes go on, on the same count");
  assert.deepEqual(count(), { month: "2026-12", used: 5 });
  assert.equal(await spend("nonsense"), false, "a kind without a limit gets nothing");
  down = true;
  await assert.rejects(spend("code"));
  down = false;
  clock += 3 * DAY;
  assert.equal(await spend("name"), true, "one failure doesn't block the next, and a new month starts again");
  assert.deepEqual(count(), { month: "2027-01", used: 1 });

  const catalog = createCatalog({ db, apiKey: "test-key", now, spend });
  let usedWhenAsked;
  answer = () => { usedWhenAsked = count().used; return { data: [panda] }; };
  assert.equal((await catalog.findStyle("DD1391100", "DD1391-100")).gender, "men", "whose shoe it is gets kept");
  assert.equal(usedWhenAsked, 2, "a request is counted before it is made");
  await catalog.findStyle("DD1391100", "DD1391-100");
  assert.equal(count().used, 2, "a kept answer costs nothing");
  saved.set("apiBudgets/kicksdb", { month: "2027-01", used: 3 });
  assert.deepEqual(await catalog.findByName("Nike Dunk Low"), { status: "unavailable" }, "a name search stops at its own, lower limit");
  saved.set("apiBudgets/kicksdb", { month: "2027-01", used: 5 });
  assert.deepEqual(await catalog.findStyle("ZZ1000000", "ZZ1000-000"), { status: "unavailable" });
  assert.deepEqual(asked, ["DD1391-100"], "nothing is asked past the limit");
  assert.equal(saved.has("catalogSkus/ZZ1000000"), false, "and nothing is remembered as missing");
  assert.equal((await catalog.findStyle("DD1391100", "DD1391-100")).status, "found", "kept answers still work past it");
  saved.delete("apiBudgets/kicksdb");
  const broken = createCatalog({ db, apiKey: "test-key", now, spend: async () => { throw new Error("no count"); } });
  assert.deepEqual(await broken.findStyle("ZZ1000000", "ZZ1000-000"), { status: "unavailable" }, "without a count, nothing is asked");
  assert.equal(asked.length, 1);

  // Words aren't codes, though an O reads as a 0
  assert.deepEqual(["COTTON", "POLYESTER", "UNKNOWN", "N/A", "DD1391-1OO"].map(printed), ["", "", "", "", "DD1391100"]);

  // ---- Searching by name ----
  const free = createCatalog({ db, apiKey: "test-key", now });
  saved.clear();
  asked.length = 0;
  answer = () => ({ data: [{ ...panda, sku: null }, { ...panda, sku: "HM1-1", title: "Nike Air Max 90 Black" }, pandaWomens, panda, { ...panda, sku: "DD1391-999" }, null] });
  const byName = await free.findByName("Nike Dunk Low Retro White/Black “Panda”");
  assert.equal(byName.sku, "DD1391-100", "the closest title, and the first of equals");
  assert.deepEqual(saved.get("catalogSkus/DD1391100"), byName, "kept under its own code");
  assert.equal((await free.findStyle("DD1391100", "DD1391-100")).status, "found");
  assert.equal((await free.findByName("nike dunk low  retro white black panda")).status, "found", "capitals and spaces don't count");
  assert.equal(asked.length, 1, "so neither is paid for again");
  // Two products with one code: each name keeps its own, and the code keeps the first
  answer = (query) => ({ data: [{ ...panda, sku: "FW21-1", title: query }] });
  for (const name of ["Supreme Logo Tee", "Supreme Skateboard Deck", "Supreme Logo Tee"]) assert.equal((await free.findByName(name)).name, name);
  assert.equal(saved.get("catalogSkus/FW211").name, "Supreme Logo Tee");
  asked.length = 2;

  answer = () => ({ data: [panda] });
  assert.equal((await free.findByName("Supreme Box Logo Hoodie Black")).status, "missing", "one word in five isn't a match");
  await free.findByName("Supreme Box Logo Hoodie Black");
  assert.equal(asked.length, 3, "a miss is kept");
  clock += 31 * DAY;
  await free.findByName("Supreme Box Logo Hoodie Black");
  assert.equal(asked.length, 4, "for a month");
  assert.equal((await free.findByName("Air / ../ Dunk Low Nike")).status, "found", "half the words or more, and no slashes in the record's id");
  assert.equal((await free.findByName("!!!")).status, "missing");
  assert.equal(asked.length, 5, "nothing to search for");
  // Products we can't use are still an answer
  answer = () => ({ data: [{ ...panda, sku: null }] });
  for (let i = 0; i < 2; i++) assert.equal((await free.findByName("Kaws Holiday Figure")).status, "missing");
  assert.equal(asked.length, 6, "so it isn't paid for twice");
  answer = () => ({ status: 500 });
  assert.equal((await free.findByName("Bape Shark Hoodie")).status, "unavailable");
  answer = () => ({ data: [{ ...panda, sku: "AB1-234", title: "BAPE Shark Hoodie", gender: null }] });
  const bape = await free.findByName("Bape Shark Hoodie");
  assert.equal(bape.status, "found", "a failure isn't kept");
  assert.equal("gender" in bape, false);

  // ---- From groups to items ----
  const group = (changes) => ({
    photoIds: ["front", "tag"], title: "White and black sneakers", brand: "Nike", productName: "Nike Dunk Low Panda", category: "men-sneakers", color: "white", description: "A pair of sneakers.",
    size: "10", tagSizes: [{ mensSize: "10", womensSize: "11.5", size: "" }], styleCode: "DD1391-100", proof: "tag", mixedCodes: false, ...changes,
  });
  const calls = [];
  let answers = {};
  const standIn = {
    findStyle: async (key, code) => { calls.push(`${key} ${code}`); return answers.code; },
    findByName: async (name) => { calls.push(name); return answers.name; },
  };
  const one = async (changes) => { calls.length = 0; return (await matchGroups([group(changes)], standIn))[0]; };
  const product = { status: "found", sku: "DD1391-100", brand: "Nike", name: panda.title, image: panda.image, gender: "men", checkedAt: 1 };
  answers = { code: product, name: product };

  const facts = { title: panda.title, brand: "Nike", category: "men-sneakers", size: "10", description: `${panda.title}. Main color: white. Style code DD1391-100.` };
  const sure = await one();
  assert.deepEqual(sure, {
    photoIds: ["front", "tag"], ...facts, color: "white", condition: "", price: null, quantity: 1, ship: "", answer: null, sizeOk: false, checked: false,
    match: { sku: "DD1391-100", proof: "tag", image: panda.image, facts },
    filled: {
      title: { from: "catalog", value: facts.title }, brand: { from: "catalog", value: "Nike" }, category: { from: "ai", value: "men-sneakers" },
      color: { from: "ai", value: "white" }, size: { from: "tag", value: "10" }, description: { from: "catalog", value: facts.description },
    }, why: "",
  });
  assert.equal(kindOf(sure), "found");
  assert.deepEqual(needs(sure), ["confirm size", "condition", "price"], "price, condition and size are always the seller's to say");
  assert.deepEqual(calls, ["DD1391100 DD1391-100"], "one request, though it has a name too");

  // The catalogue knows whose shoe it is, so the size is read again for them
  answers.code = { ...product, gender: "women" };
  const womens = await one();
  assert.deepEqual([womens.category, womens.size, womens.filled.category.from, womens.filled.size.from], ["women-sneakers", "11.5", "catalog", "tag"]);
  const noWomensSize = await one({ tagSizes: [{ mensSize: "10", womensSize: "", size: "" }] });
  assert.deepEqual([noWomensSize.size, "size" in noWomensSize.filled], ["", false], "a men's 10 isn't a women's 10");
  for (const [gender, category] of [["child", "men-sneakers"], ["unisex", "men-sneakers"], [undefined, "men-sneakers"], ["men", "women-bags"], ["women", "other"], ["women", ""]]) {
    answers.code = { ...product, gender };
    const item = await one({ category });
    assert.equal(item.category, category, `${gender} leaves ${category || "nothing"} alone`);
    assert.equal(item.size, "10");
  }
  answers.code = { ...product, brand: "", name: "N".repeat(120) };
  const gaps = await one({ color: "multi" });
  assert.deepEqual([gaps.brand, gaps.filled.brand.from, gaps.title.length], ["Nike", "ai", 80], "a gap in the catalogue keeps the AI's answer");
  assert.ok(!gaps.description.includes("multi"));
  answers.code = { ...product, name: "" };
  const untitled = await one();
  assert.deepEqual([untitled.title, untitled.description, untitled.filled.description.from], ["White and black sneakers", "A pair of sneakers.", "ai"]);

  // Recognised by sight: a question, with the AI's words until the answer
  const maybe = await one({ styleCode: "", proof: null });
  assert.equal(kindOf(maybe), "maybe");
  assert.deepEqual([maybe.title, maybe.filled.title.from, maybe.match.proof, maybe.match.facts.title], ["White and black sneakers", "ai", null, panda.title]);
  assert.deepEqual(calls, ["Nike Dunk Low Panda"]);
  answers.name = { ...product, gender: "women" };
  const hers = await one({ styleCode: "", proof: null });
  assert.deepEqual([hers.size, hers.match.facts.category, hers.match.facts.size], ["10", "women-sneakers", "11.5"], "a yes brings the size that goes with it");

  // No match: the seller has to look, and is told why
  const reason = async (changes) => { const item = await one(changes); assert.equal(kindOf(item), "review"); assert.ok(needs(item).includes("your review")); assert.equal(item.match, null); return item.why; };
  answers = { code: { status: "missing" }, name: { status: "missing" } };
  assert.equal(await reason(), "We read style code DD1391-100, but couldn't find that product.");
  assert.deepEqual(calls, ["DD1391100 DD1391-100"], "a code that isn't found isn't followed by a second search");
  assert.equal(await reason({ styleCode: "", proof: null }), "It looks like Nike, but we couldn't tell which product.");
  assert.equal(await reason({ styleCode: "", proof: null, productName: "", brand: "" }), "We couldn't read a brand or style code.");
  assert.deepEqual(calls, [], "nothing read, nothing asked");
  assert.match(await reason({ styleCode: "", proof: null, mixedCodes: true }), /two different style codes/);
  assert.deepEqual(calls, [], "two codes, nothing asked");
  answers.code = { status: "unavailable" };
  assert.equal(await reason(), "We couldn't check the catalog this time.");
  standIn.findStyle = async () => { throw new Error("the database is down"); };
  assert.equal(await reason(), "We couldn't check the catalog this time.", "a broken catalogue never stops the batch");

  // Two items of one product are one request
  calls.length = 0;
  standIn.findStyle = async (key) => { calls.push(key); return product; };
  const pair = await matchGroups([group(), group({ photoIds: ["b"], styleCode: "DD1391 1OO", proof: "b" }), group({ photoIds: ["c"], styleCode: "", proof: null, productName: "" })], standIn);
  assert.deepEqual(calls, ["DD1391100"]);
  assert.deepEqual(pair.map((item) => [item.photoIds[0], kindOf(item)]), [["front", "found"], ["b", "found"], ["c", "review"]], "in the order they came");

  calls.length = 0;
  answers.name = product;
  await matchGroups(["Air Max 90 Bred", 'AIR MAX 90 "Bred"'].map((productName) => group({ styleCode: "", proof: null, productName })), standIn);
  assert.equal(calls.length, 1, "however the name is written");

  // Half an emoji can't be sent, so it isn't counted
  const before = count()?.used;
  assert.equal((await createCatalog({ db, apiKey: "test-key", now, spend }).findByName("Dunk \ud83d")).status, "unavailable");
  assert.equal(count()?.used, before);

  // Last, because it pauses this process: a refused key stops the counting too
  const paused = createCatalog({ db, apiKey: "test-key", now, spend });
  answer = () => ({ status: 401 });
  await paused.findStyle("PP1000000", "PP1000-000");
  const usedBefore = count().used;
  await paused.findStyle("PP2000000", "PP2000-000");
  assert.equal(count().used, usedBefore, "a request that isn't sent isn't counted");

  assert.ok(errors.some((line) => line.includes("used up")), "the log says when the month's requests run out");
  console.log("bulk catalogue self-check passed");
})().catch((error) => {
  console.log(error);
  process.exit(1);
});
