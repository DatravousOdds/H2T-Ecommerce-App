// Self-check for public/js/core/bulkItem.js: node scripts/checkBulkItem.js
// It decides what may be posted, so every rule gets a case.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

(async () => {
  // How the server will load it
  const { kindOf, needs } = await import("../public/js/core/bulkItem.js");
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
    condition: "good", price: 120, description: "Worn twice.", ship: "", answer: null, sizeOk: false, checked: false,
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
    [{ filled: { size: "tag" } }, ["confirm size"]],
    [{ filled: { size: "tag" }, sizeOk: true }, []],
    [{ filled: { size: "tag" }, size: "" }, ["size"]],
    [{ condition: "mint" }, ["condition"]],
    [{ price: null }, ["price"]],
    [{ price: 0 }, ["price"]],
    [{ price: -5 }, ["price"]],
    [{ price: 0.001 }, ["price"]],
    [{ price: NaN }, ["price"]],
    [{ price: "120" }, ["price"]],
    [{ description: "\n" }, ["description"]],
    [{ photoIds: [], match: null, checked: true }, ["a photo"]],
  ]) assert.deepEqual(missing(changes), expected, JSON.stringify(changes));

  assert.deepEqual(
    needs({ ...ready, photoIds: [], title: "", brand: "", category: "", size: "", condition: "", price: null, description: "", match: null }),
    ["title", "brand", "category", "condition", "price", "description", "a photo", "your review"],
  );

  console.log("bulk item self-check passed");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
