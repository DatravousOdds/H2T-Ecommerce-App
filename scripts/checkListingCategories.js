// Self-check for the Analytics tab's category counts: node scripts/checkListingCategories.js
const assert = require("assert");

(async () => {
  const { countByCategory } = await import("../public/js/pages/profile/selling/salesReport/listingCategories.js");
  const on = (category) => ({ status: "active", category });

  assert.deepStrictEqual(countByCategory([]), []);
  assert.deepStrictEqual(
    countByCategory([on("sneakers"), on("apparel"), on("Apparel "), on("hats"), on(undefined),
      { status: "draft", category: "apparel" }, { status: "sold", category: "bags" }, { status: "out-of-stock", category: "bags" }]),
    [["Apparel", 2], ["Hats", 1], ["Other", 1], ["Sneakers", 1]]
  );

  console.log("listing categories self-check passed");
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
