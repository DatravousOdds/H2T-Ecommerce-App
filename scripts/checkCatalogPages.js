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
  const { calendarReleases } = await import("../public/js/core/releaseCards.js");
  const future = drop("Next drop", 100000);
  const older = drop("Older drop", -50000);
  const invalid = { data: () => ({}) };
  assert.deepEqual(calendarReleases([past, future]), [future]);
  assert.deepEqual(calendarReleases([past, future], ["past-releases"]), [past]);
  assert.deepEqual(calendarReleases([past], ["upcoming-releases"]), []);
  assert.deepEqual(calendarReleases([past, future], ["past-releases", "upcoming-releases"]), [future, past]);
  const recent = await renderReleases(releases, [older, invalid, past], () => assert.fail("unneeded read"));
  assert(recent.includes("Released") && recent.indexOf("Old drop") < recent.indexOf("Older drop"));
  const none = await renderReleases(releases, [invalid], async () => [
    { productName: "New <shoe> $&", id: "a b", listingPrice: 50, size: "M", condition: "good", images: [{ url: "https://x.test/1.jpg" }],
      createdAt: { toDate: () => new Date("2026-12-22T07:30:00Z") } }, // still Dec 21 in Pacific time
  ]);
  assert(none.includes("1 result<") && none.includes("just landed") && !none.includes("Between drops</h3>"));
  assert(none.includes("New &lt;shoe&gt; $&amp;") && none.includes("product.html?id=a%20b"));
  assert(none.includes("$50.00") && none.includes("https://x.test/1.jpg") && none.includes("Size M | good"));
  assert(none.includes("Listed </span>Dec 21<") && /data-day="2026-12-21" aria-pressed="false">[\s\S]*?<b>Dec 21<\/b>1 item</.test(none));
  assert(none.includes('id="dayButtons">') && recent.includes('id="dayButtons" hidden>'));
  const { dayButtons, listedTag } = await import("../public/js/core/releaseCards.js");
  const listed = iso => ({ createdAt: { toDate: () => new Date(iso) } });
  const buttons = dayButtons([listed("2026-12-22T20:00Z"), listed("2026-12-22T19:00Z"), {}, listed("2025-12-22T20:00Z")], "2025-12-22");
  assert.deepEqual(buttons.match(/data-day="[^"]*" aria-pressed="[^"]*"/g), [
    'data-day="" aria-pressed="false"', 'data-day="2026-12-22" aria-pressed="false"', 'data-day="2025-12-22" aria-pressed="true"',
  ]);
  assert(buttons.includes("<b>Dec 22</b>2 items<") && buttons.includes("<b>Dec 22</b>1 item<"));
  assert(dayButtons([listed("2026-12-22T20:00Z")], "", true).includes("1+ items"));
  assert(!dayButtons([{ ...listed("2026-12-22T20:00Z"), images: [{ url: "javascript:alert(1)" }] }]).includes("<img"));
  assert.equal(listedTag({}), "");
  assert(!recent.includes("just landed"));
  const nothing = await renderReleases(releases, [], async () => []);
  assert(nothing.includes("0 results") && nothing.includes("Between drops</h3>") && nothing.includes("Shop new arrivals"));
  assert((await renderReleases(releases, [])).includes("Between drops</h3>"));
  const calendar = await renderReleases(releases, [drop("Later", 200000), past, drop("First <script> $&", 100000)]);
  assert.match(calendar, /id="productsContainer">\s*<div class="pro pro-upcoming"/);
  assert(calendar.includes("2 results") && calendar.includes("First &lt;script&gt; $&amp;"));
  assert(calendar.indexOf("First &lt;") < calendar.indexOf("Later"));
  assert(!calendar.includes("Old drop") && !calendar.includes("javascript:alert"));
  console.log("Catalog page checks passed");
})().catch(error => { console.error(error); process.exitCode = 1; });
