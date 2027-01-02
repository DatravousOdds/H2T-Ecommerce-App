// Self-check for public/js/core/bulkItem.js: node scripts/checkBulkItem.js
// It decides what may be posted, so every rule gets a case.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

(async () => {
  // How the server will load it
  const { kindOf, needs, noTo, sourceOf, yesTo } = await import("../public/js/core/bulkItem.js");
  const { CATEGORIES, CONDITIONS, sizeOptions } = await import("../public/js/core/listingShape.js");

  // The lists match the choices on the listing form
  const html = fs.readFileSync(path.join(__dirname, "../public/seller/seller.html"), "utf8");
  const options = (id) => [...html.match(new RegExp(`<select[^>]*id="${id}"[\\s\\S]*?</select>`))[0].matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(CATEGORIES, options("category"));
  assert.deepEqual(CONDITIONS, options("condition"));
  assert.deepEqual(CATEGORIES.filter((category) => !sizeOptions(category).length), ["women-bags", "other"]);
  assert.ok(sizeOptions("men-sneakers").includes("10.5"));
  for (const unknown of ["", "kids-sneakers", "constructor", "men-hoodies", undefined]) assert.deepEqual(sizeOptions(unknown), []);

  const sure = { sku: "DD1391-100", proof: "tag", image: null, facts: {} };
  const looksLike = { ...sure, proof: null };
  const ready = {
    id: "a", photoIds: ["front", "tag"], title: "Dunk Low", brand: "Nike", category: "men-sneakers", color: "", size: "10",
    condition: "good", price: 120, quantity: 1, description: "Worn twice.", ship: "", answer: null, sizeOk: false, checked: false,
    match: sure, filled: {}, why: "",
  };
  const kind = (changes) => kindOf({ ...ready, ...changes });
  const missing = (changes) => needs({ ...ready, ...changes });

  assert.equal(kind({}), "found");
  assert.equal(kind({ photoIds: ["front"] }), "review", "the tag photo moved to another item");
  assert.equal(kind({ answer: "no" }), "review", "the seller said it is wrong");
  assert.equal(kind({ match: looksLike }), "maybe");
  assert.equal(kind({ match: looksLike, answer: "yes" }), "found");
  assert.equal(kind({ match: looksLike, answer: "no" }), "review");
  assert.equal(kind({ match: null }), "review");
  assert.equal(kind({ match: null, answer: "yes" }), "review", "a yes with nothing to say yes to");

  assert.deepEqual(missing({}), []);
  for (const [changes, expected] of [
    [{ match: looksLike }, ["confirm the product"]],
    [{ match: null }, ["your review"]],
    [{ match: null, checked: true }, []],
    [{ title: "  " }, ["title"]],
    [{ brand: "" }, ["brand"]],
    [{ category: "" }, ["category"]],
    [{ category: "men-hoodies" }, ["category"]],
    [{ size: "" }, ["size"]],
    [{ category: "men-apparel" }, ["size"]], // still says 10, from when it was sneakers
    [{ category: "unisex-collectibles" }, ["type"]],
    [{ category: "women-bags", size: "" }, []],
    [{ filled: { size: { from: "tag", value: "10" } } }, ["confirm size"]],
    [{ filled: { size: { from: "tag", value: "10" } }, sizeOk: true }, []],
    [{ filled: { size: { from: "tag", value: "10" } }, size: "9" }, []],
    [{ filled: { size: { from: "tag", value: "10" } }, size: "" }, ["size"]],
    [{ condition: "mint" }, ["condition"]],
    [{ price: null }, ["price"]],
    [{ price: 0 }, ["price"]],
    [{ price: -5 }, ["price"]],
    [{ price: 0.001 }, ["price"]],
    [{ price: NaN }, ["price"]],
    [{ price: "120" }, ["price"]],
    ...[null, undefined, 0, -1, 1.5, NaN, Infinity, "2"].map((quantity) => [{ quantity }, ["quantity"]]),
    [{ quantity: 5 }, []],
    [{ description: "\n" }, ["description"]],
    [{ photoIds: [], match: null, checked: true }, ["a photo"]],
  ]) assert.deepEqual(missing(changes), expected, JSON.stringify(changes));

  assert.deepEqual(
    needs({ ...ready, photoIds: [], title: "", brand: "", category: "", size: "", condition: "", price: null, description: "", match: null }),
    ["title", "brand", "category", "condition", "price", "description", "a photo", "your review"],
  );

  // "Is this it?" The AI saw men's sneakers; the catalog says they are women's
  const from = (source, value) => ({ from: source, value });
  const facts = { title: "Nike Dunk Low Panda", brand: "Nike", category: "women-sneakers", size: "11.5", description: "Nike Dunk Low Panda. Style code DD1391-100." };
  const guess = { title: "White sneakers", brand: "Nike", category: "men-sneakers", size: "10", description: "Sneakers." };
  const maybe = {
    ...ready, ...guess, color: "white", match: { ...looksLike, facts }, sizeOk: true,
    filled: { ...Object.fromEntries(Object.entries(guess).map(([field, value]) => [field, from(field === "size" ? "tag" : "ai", value)])), color: from("ai", "white") },
  };
  const sources = (item) => ["title", "brand", "category", "size", "description", "color"].map((field) => sourceOf(item, field)).join(" ");
  const yes = (changes, facts) => { const item = { ...maybe, ...changes, ...(facts && { match: { ...looksLike, facts } }) }; return { ...item, ...yesTo(item) }; };
  const no = (item) => ({ ...item, ...noTo(item) });
  assert.equal(sources(maybe), "ai ai ai tag ai ai");
  const agreed = yes({});
  assert.deepEqual({ ...agreed }, { ...maybe, ...facts, answer: "yes", sizeOk: false }, "all of it, and the new size needs its own tick");
  assert.equal(sources(agreed), "catalog catalog catalog tag catalog ai");
  assert.deepEqual([kindOf(agreed), needs(agreed)], ["found", ["confirm size"]]);
  // What the seller wrote stays
  const mine = yes({ title: "My Dunks", description: "" });
  assert.deepEqual([mine.title, mine.description, sourceOf(mine, "title")], ["My Dunks", facts.description, ""]);
  assert.deepEqual([yes({ category: "women-sneakers", size: "8" }).size, yes({ size: "9" }).size], ["8", ""], "their men's 9 isn't a women's 9, and they didn't pick 11.5");
  assert.equal(yes({ size: "" }).size, "11.5");
  const sameKind = yes({}, { ...facts, category: guess.category, size: "10" });
  assert.deepEqual([sameKind.size, sameKind.sizeOk, sourceOf(sameKind, "category"), needs(sameKind)], ["10", true, "ai", []], "already ticked");
  assert.deepEqual([yes({}, { ...facts, brand: "", size: "" }).brand, yes({}, { ...facts, size: "" }).size], ["Nike", ""], "a gap changes nothing, but a men's 10 isn't a women's 10");
  // No: before a yes nothing but the answer changes, and after one the AI's words come back
  const refused = no(maybe);
  assert.deepEqual(refused, { ...maybe, answer: "no" });
  assert.deepEqual([kindOf(refused), needs({ ...refused, checked: true }), needs(no({ ...maybe, checked: true }))], ["review", [], ["your review"]]);
  assert.deepEqual(no(agreed), { ...maybe, answer: "no", sizeOk: false });
  assert.deepEqual([no({ ...agreed, size: "8", sizeOk: true }).size, no({ ...agreed, size: "8", sizeOk: true }).sizeOk], ["", false], "their women's 8 isn't a men's 8");
  assert.equal(no({ ...agreed, title: "My Dunks" }).title, "My Dunks");
  // Matched by a style code, but wrong: the catalog's details go, the AI's and the seller's stay
  const coded = { ...ready, ...facts, color: "white", match: { ...sure, facts }, filled: { title: from("catalog", facts.title), brand: from("ai", "Nike"), category: from("catalog", "women-sneakers"), size: from("tag", "11.5"), description: from("catalog", facts.description), color: from("ai", "white") } };
  assert.equal(sources(coded), "catalog ai catalog tag catalog ai");
  const wrong = no({ ...coded, description: "Mine." });
  assert.deepEqual([wrong.title, wrong.brand, wrong.category, wrong.size, wrong.description, wrong.color], ["", "Nike", "", "", "Mine.", "white"]);
  assert.deepEqual({ ...wrong, ...yesTo(wrong) }, { ...coded, description: "Mine.", answer: "yes" }, "and it can be put right");
  assert.equal(sourceOf({ ...wrong, title: facts.title }, "title"), "", "typed by hand after saying it is wrong");

  console.log("bulk item self-check passed");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
