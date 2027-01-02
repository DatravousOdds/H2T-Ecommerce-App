"use strict";

// Bulk upload's catalogue step: the AI's groups in, items for the desk out. A
// style code read off a tag and found in the catalogue is a sure match. A name
// the AI recognised is only a "maybe", so the seller is asked. Anything else
// comes back with the AI's suggestions and a reason to check it.

const { nameKey, printed } = require("../verifiedCheck/catalog");
const { sizeFrom } = require("./sorter");

const WHY = {
  mixed: "We read two different style codes in these photos. Check that they show one item.",
  code: (code) => `We read style code ${code}, but couldn't find that product.`,
  down: "We couldn't check the catalog this time.",
  name: (brand) => (brand ? `It looks like ${brand}, but we couldn't tell which product.` : "We couldn't read a brand or style code."),
};

// "men-sneakers" becomes "women-sneakers" when the catalogue says so and we have
// it. KicksDB's other values (unisex, child, toddler...) change nothing.
function categoryFor(category, gender, categories) {
  const better = category.replace(/^[a-z]+-/, `${gender}-`);
  return ["men", "women"].includes(gender) && categories.includes(better) ? better : category;
}

/**
 * At most one catalogue request per item, and one for items that share a code or name.
 * Never throws because of the catalogue: those items just come back unmatched.
 * @param {Object[]} groups  from readReply in sorter.js
 * @param {{findStyle:Function, findByName:Function}} catalog
 * @returns {Promise<Object[]>} desk items without an id, in the same order
 */
async function matchGroups(groups, catalog) {
  const { CATEGORIES, sizeOptions } = await import("../../public/js/core/listingShape.js");

  const answers = new Map();
  const ask = (id, lookUp) => {
    if (!answers.has(id)) {
      answers.set(id, lookUp().catch((error) => {
        console.error("Bulk upload couldn't use the catalogue:", error.message);
        return { status: "unavailable" };
      }));
    }
    return answers.get(id);
  };

  return Promise.all(groups.map(async (group) => {
    const { styleCode, productName, mixedCodes, proof } = group;
    const key = printed(styleCode);
    let product = { status: "missing" };
    if (key) product = await ask(key, () => catalog.findStyle(key, styleCode));
    else if (productName && !mixedCodes) product = await ask(`name ${nameKey(productName)}`, () => catalog.findByName(productName));

    const fields = { title: group.title, brand: group.brand, category: group.category, color: group.color, size: group.size, description: group.description };
    const from = Object.fromEntries(Object.keys(fields).map((field) => [field, field === "size" ? "tag" : "ai"]));
    let match = null;
    let why = "";
    if (product.status === "found") {
      const category = categoryFor(group.category, product.gender, CATEGORIES);
      const details = {
        title: product.name.slice(0, 80).trim(),
        brand: product.brand,
        category,
        // A tag can print both a men's and a women's size
        size: category === group.category ? group.size : sizeFrom(group.tagSizes, category, sizeOptions(category)),
        description: product.name && [product.name, group.color && group.color !== "multi" && `Main color: ${group.color}`, `Style code ${product.sku}`].filter(Boolean).join(". ") + ".",
      };
      match = { sku: product.sku, proof: key ? proof : null, image: product.image, facts: details };
      if (key) {
        for (const [field, value] of Object.entries(details)) {
          // A gap in the catalogue doesn't wipe out what the AI saw. The kind of item is always the AI's.
          if (value && field !== "size" && (field !== "category" || value !== group.category)) [fields[field], from[field]] = [value, "catalog"];
        }
        fields.size = details.size;
      }
    } else if (mixedCodes) why = WHY.mixed;
    else if (product.status === "unavailable") why = WHY.down;
    else why = key ? WHY.code(styleCode) : WHY.name(group.brand);

    return {
      photoIds: group.photoIds, ...fields, condition: "", price: null, quantity: 1, ship: "", answer: null, sizeOk: false, checked: false,
      match, filled: Object.fromEntries(Object.entries(from).filter(([field]) => fields[field]).map(([field, source]) => [field, { from: source, value: fields[field] }])), why,
    };
  }));
}

module.exports = { matchGroups };
