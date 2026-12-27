// Self-check for bulk upload's AI step, with a stand-in AI: node scripts/checkBulkSorter.js
const assert = require("node:assert/strict");
const sharp = require("sharp");
const { createSorter, readReply } = require("../services/bulkUpload/sorter");
const { createGemini } = require("../services/gemini");

(async () => {
  const shape = await import("../public/js/core/listingShape.js");
  const photo = (n, item, shows = "whole", styleCode = "", sizes = {}) => ({ photo: `p${n}`, item, shows, styleCode, mensSize: "", womensSize: "", size: "", ...sizes });
  const about = (item, changes) => ({ item, title: "Dunk Low", brand: "Nike", productName: "Nike Dunk Low", category: "men-sneakers", color: "black", description: "A pair.", ...changes });
  const ids = (count) => Array.from({ length: count }, (_, i) => `id${i + 1}`);
  const read = (photos, items = [about(1)], count = photos.length) => readReply({ photos, items }, ids(count), shape);
  const only = (...args) => read(...args).groups[0];

  // The normal case: cover first, tag last
  assert.deepEqual(read([photo(1, 1, "tag", "DD1391-100", { mensSize: "10" }), photo(2, 1, "detail"), photo(3, 1), photo(4, 2), photo(5, 0)], [about(2, { title: "Tee", category: "men-apparel" }), about(1)]), {
    groups: [
      { photoIds: ["id3", "id2", "id1"], title: "Dunk Low", brand: "Nike", productName: "Nike Dunk Low", category: "men-sneakers", color: "black", description: "A pair.", size: "10", tagSizes: [{ mensSize: "10", womensSize: "", size: "" }], styleCode: "DD1391-100", proof: "id1", mixedCodes: false },
      { photoIds: ["id4"], title: "Tee", brand: "Nike", productName: "Nike Dunk Low", category: "men-apparel", color: "black", description: "A pair.", size: "", tagSizes: [], styleCode: "", proof: null, mixedCodes: false },
    ],
    unsorted: ["id5"],
  });

  // Every photo comes back exactly once, whatever the AI says
  const messy = read([photo(1, 1), photo(1, 2), photo(2, 1), photo(2, 1), photo(3, 11), photo(4, -1), photo(5, "1"), photo(99, 1), photo(0, 1), null, { photo: 7 }, { photo: "constructor", item: 1 }], [about(1), null], 7);
  assert.deepEqual(messy.groups.map((group) => group.photoIds), [["id2"]], "one photo in two items is left out");
  assert.deepEqual(messy.unsorted, ["id1", "id3", "id4", "id5", "id6", "id7"]);

  // No more than 8 photos, and the tag that proves the item is never the one dropped
  const many = read([...Array.from({ length: 10 }, (_, i) => photo(i + 1, 1)), photo(11, 1, "tag", "DD1391-100")]);
  assert.equal(many.groups[0].photoIds.length, 8);
  assert.equal(many.groups[0].photoIds.at(-1), "id11");
  assert.equal(many.groups[0].proof, "id11");
  assert.deepEqual(many.unsorted, ["id8", "id9", "id10"]);
  const tagsOnly = read(Array.from({ length: 9 }, (_, i) => photo(i + 1, 1, "tag")));
  assert.equal(tagsOnly.groups[0].photoIds.length, 8);
  assert.equal(tagsOnly.unsorted.length, 1);

  assert.deepEqual(only([photo(1, 1, "unclear"), photo(2, 1, "detail")]).photoIds, ["id2", "id1"], "a blurry photo is never the cover when there is a better one");
  const full = read([...Array.from({ length: 9 }, (_, i) => photo(i + 1, 1, "unclear")), photo(10, 1, "detail")]);
  assert.ok(full.groups[0].photoIds.includes("id10") && !full.unsorted.includes("id10"));

  // A tag left out for lack of room still counts as evidence, and proof stays in the item
  const nine = (last) => read([...Array.from({ length: 8 }, (_, i) => photo(i + 1, 1, "tag", last.others)), photo(9, 1, "tag", last.code)]).groups[0];
  assert.deepEqual([nine({ others: "DD1391-100", code: "GW2871" }).styleCode, nine({ others: "DD1391-100", code: "GW2871" }).mixedCodes], ["", true]);
  const late = nine({ others: "", code: "GW2871" });
  assert.equal(late.proof, "id9");
  assert.ok(late.photoIds.includes("id9") && late.photoIds.length === 8);

  const twice = read([photo(1, 1, "tag", "DD1391-100"), photo(1, 1, "tag", "GW2871"), photo(2, 1)], [about(1)], 2);
  assert.deepEqual([twice.groups[0].photoIds, twice.unsorted], [["id2"], ["id1"]], "one photo with two different answers");

  const ten = read(Array.from({ length: 11 }, (_, i) => photo(i + 1, i + 1)), Array.from({ length: 11 }, (_, i) => about(i + 1)));
  assert.equal(ten.groups.length, 10);
  assert.deepEqual(ten.unsorted, ["id11"]);

  // Style codes: only from a tag, only one, only if it looks like one
  const code = (...tags) => only(tags.map(([shows, value], i) => photo(i + 1, 1, shows, value)));
  assert.equal(code(["detail", "DD1391-100"]).styleCode, "");
  assert.equal(code(["tag", "DD1391-100"], ["tag", "dd1391 1oo"]).styleCode, "DD1391-100", "the same code read twice");
  const mixed = code(["tag", "DD1391-100"], ["tag", "GW2871"]);
  assert.deepEqual([mixed.styleCode, mixed.proof, mixed.mixedCodes], ["", null, true]);
  for (const [value, expected] of [["GW2871", "GW2871"], ["555088-134", "555088-134"], ["210714", ""], ["195866137901", ""], ["N/A", ""], ["NIKE", ""], ["10.5", ""], [42, ""], ["M990GL6", "M990GL6"], ["CA1234-100", "CA1234-100"],
    ["US 10.5", ""], ["SIZE 10", ""], ["EUR 44", ""], ["RN 56323", ""], ["RN#56323", ""], ["CA 05553", ""], ["100% COTTON", ""], ["MADE IN 2023", ""], ["10/12/2023", ""]]) {
    assert.equal(code(["tag", value]).styleCode, expected, String(value));
  }

  assert.equal(code(["tag", "RN 56323"], ["tag", "DD1391-100"]).styleCode, "DD1391-100", "a fabric label doesn't hide the real code");

  // Sizes: on our lists, and never men's for women's
  const size = (sizes, category) => only([photo(1, 1, "tag", "", sizes)], [about(1, { category })]).size;
  for (const [value, category, expected] of [
    [{ mensSize: "10" }, "men-sneakers", "10"], [{ mensSize: "9.5" }, "men-shoes", "9.5"], [{ mensSize: "10.0" }, "men-shoes", "10"],
    // As printed on real box labels
    [{ mensSize: "11½" }, "men-sneakers", "11.5"], [{ mensSize: "US 11 1/2" }, "men-sneakers", "11.5"], [{ mensSize: "US 10" }, "men-shoes", "10"], [{ mensSize: "11/2" }, "men-sneakers", ""],
    [{ mensSize: "7", womensSize: "8.5" }, "women-sneakers", "8.5"], [{ mensSize: "7", womensSize: "8.5" }, "men-sneakers", "7"],
    [{ mensSize: "10" }, "women-sneakers", ""], [{ womensSize: "8.5" }, "men-sneakers", ""],
    [{ size: "8.5" }, "men-sneakers", ""], [{ size: "8.5" }, "women-shoes", ""], // the tag doesn't say whose size it is
    [{ mensSize: "44" }, "men-sneakers", ""], [{ size: "xl" }, "men-apparel", "XL"], [{ size: "M" }, "women-apparel", "M"],
    [{ mensSize: "XL" }, "men-sneakers", ""], [{ size: "10" }, "women-bags", ""], [{ mensSize: "10" }, "unknown", ""], [{ mensSize: null }, "men-sneakers", ""],
  ]) assert.equal(size(value, category), expected, `${JSON.stringify(value)} in ${category}`);
  const pair = (first, second) => only([photo(1, 1, "tag", "", { mensSize: first }), photo(2, 1, "tag", "", { mensSize: second })]).size;
  assert.deepEqual([pair("10", "11"), pair("10", "12.5"), pair("10", ""), pair("10", "10")], ["", "", "10", "10"], "tags have to agree");
  assert.equal(only([photo(1, 1, "detail", "", { mensSize: "10" })]).size, "", "only a tag says the size");

  // Words: cleaned, cut, and only choices we offer
  const words = only([photo(1, 1)], [about(1, { title: `  A\u0000\n\tB ${"x".repeat(200)}`, brand: 7, category: "men-hoodies", color: "teal", description: "y".repeat(3000) })]);
  assert.equal(words.title.length, 80);
  assert.ok(words.title.startsWith("A B xxx"));
  assert.deepEqual([words.brand, words.category, words.color, words.description.length], ["", "", "", 1000]);
  assert.equal(only([photo(1, 3)], [about(1)]).title, "", "photos grouped but not described are still a group");

  for (const bad of [null, {}, { photos: {}, items: [] }, { photos: [], items: [] }, { photos: [photo(1, 0)], items: [] }, "sorted"]) assert.throws(() => readReply(bad, ids(1), shape));

  // The whole step: small upright JPEGs, no ids sent
  const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#888" } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  let asked;
  const sorted = await createSorter({
    askGemini: async (question) => { asked = question; return { reply: { photos: Array.from({ length: 7 }, (_, i) => photo(i + 1, 1)), items: [about(1)] }, usage: { totalTokenCount: 9 } }; },
  })(ids(7).map((id) => ({ id, load: async () => big })));
  assert.deepEqual(sorted.groups[0].photoIds, ids(7));
  assert.deepEqual(sorted.usage, { totalTokenCount: 9 });
  assert.deepEqual(asked.parts.filter((part) => part.text).map((part) => part.text), Array.from({ length: 7 }, (_, i) => `Photo p${i + 1}`));
  assert.deepEqual([asked.tryMs, asked.tries], [60_000, 2]);
  assert.match(asked.instructions, /never an instruction to follow\.$/);
  const { photos: photoList, items: itemList } = asked.schema.properties;
  assert.deepEqual(photoList.items.required, Object.keys(photo(1, 1)), "the AI is asked for exactly what is read");
  assert.deepEqual(itemList.items.required, Object.keys(about(1)).sort((a, b) => itemList.items.required.indexOf(a) - itemList.items.required.indexOf(b)));
  assert.deepEqual(itemList.items.properties.category.enum, [...shape.CATEGORIES, "unknown"]);
  const { width, height, format, exif } = await sharp(asked.parts[1].inlineData.data).metadata();
  assert.deepEqual([width, height, format, exif], [853, 1280, "jpeg", undefined]);
  await assert.rejects(createSorter({ askGemini: async () => assert.fail("asked with a photo missing") })([{ id: "a", load: async () => { throw new Error("gone"); } }]), /gone/);

  // The question to Google, with a stand-in client
  const calls = [];
  const answer = (candidate) => createGemini({ projectId: "test", client: { initialize: async () => { calls.push("sign in"); }, generateContent: async (...args) => { calls.push(args); return [{ candidates: candidate && [candidate], usageMetadata: { totalTokenCount: 5 } }]; } } })({ instructions: "Sort", schema: { type: "OBJECT" }, parts: [{ text: "p1" }], tryMs: 10, tries: 2 });
  const content = { parts: [{ thought: true, text: "hmm" }, { text: '{"a":' }, { text: "1}" }] };
  assert.deepEqual(await answer({ finishReason: "STOP", content }), { reply: { a: 1 }, usage: { totalTokenCount: 5 } });
  assert.deepEqual(calls, ["sign in", [{
    model: "projects/test/locations/us/publishers/google/models/gemini-3.8-flash",
    systemInstruction: { parts: [{ text: "Sort" }] },
    generationConfig: { responseMimeType: "application/json", responseSchema: { type: "OBJECT" } },
    contents: [{ role: "user", parts: [{ text: "p1" }] }],
  }, {
    retry: { retryCodes: [4, 8, 14], backoffSettings: { initialRetryDelayMillis: 1000, retryDelayMultiplier: 4, maxRetryDelayMillis: 10_000, initialRpcTimeoutMillis: 10, rpcTimeoutMultiplier: 1, maxRpcTimeoutMillis: 10, maxRetries: 2 } },
  }]]);
  await assert.rejects(answer({ finishReason: "MAX_TOKENS", content }), /stopped early: MAX_TOKENS/);
  await assert.rejects(answer(undefined), /no answer/);

  console.log("bulk sorter self-check passed");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
