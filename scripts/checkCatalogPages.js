const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { renderBrands, renderReleases } = require("../services/catalogPages");

const template = page => fs.readFileSync(path.join(__dirname, "../public/shop", page + ".html"), "utf8");
const drop = (productName, offset) => ({
  data: () => ({
    productName, releaseDate: { toDate: () => new Date(Date.now() + offset) },
    releaseMonth: "MAR", releaseDay: "3", images: [{ url: "javascript:alert(1)" }],
  }),
});

(async () => {
  const brands = template("brands");
  const empty = await renderBrands(brands, [], []);
  assert.equal((empty.match(/class="brand-banner /g) || []).length, 4);
  assert.match(empty, /id="all-brands" hidden/);
  assert.match(empty, /aria-labelledby="upcomingTitle" hidden/);
  const grid = await renderBrands(brands, ["Vlone", "VLONE", "New <b> $&", "A B", "a-b", null], [
    { name: "Fresh Label", category: "Shoes", founderHandle: "<founder>", contactEmail: "private@example.com" },
  ]);
  assert.equal(grid.split('href="/shop/?brand=vlone"').length - 1, 1);
  assert.match(grid, /data-brand="Vlone"[\s\S]*?2 listings/);
  assert.match(grid, /brand=a-b"[\s\S]*?2 listings/);
  assert(grid.includes("New &lt;b&gt; $&amp;"));
  assert(grid.includes('id="upcomingBrandGrid"><li>'));
  assert(grid.includes("brand=fresh-label") && grid.includes("&lt;founder&gt;"));
  assert(!grid.includes('aria-labelledby="upcomingTitle" hidden') && !grid.includes("private@example.com"));

  const releases = template("releases");
  const past = drop("Old drop", -10000);
  const none = await renderReleases(releases, [past, { data: () => ({}) }]);
  assert(none.includes("0 results") && none.includes("No upcoming releases found"));
  const calendar = await renderReleases(releases, [drop("Later", 200000), past, drop("First <script> $&", 100000)]);
  assert.match(calendar, /id="productsContainer">\s*<div class="pro pro-upcoming"/);
  assert(calendar.includes("2 results") && calendar.includes("First &lt;script&gt; $&amp;"));
  assert(calendar.indexOf("First &lt;") < calendar.indexOf("Later"));
  assert(!calendar.includes("Old drop") && !calendar.includes("javascript:alert"));
  console.log("Catalog page checks passed");
})().catch(error => { console.error(error); process.exitCode = 1; });
