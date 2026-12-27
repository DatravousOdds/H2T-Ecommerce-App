const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { renderBrands, renderReleases } = require("../services/catalogPages");

const template = page => fs.readFileSync(path.join(__dirname, "../public/shop", page + ".html"), "utf8");
const at = moment => ({ toDate: () => new Date(moment) });
const drop = (productName, offset) => ({
  id: productName, listingType: "release", productName, releaseDate: at(Date.now() + offset),
  createdAt: at("2026-01-01T20:00Z"), images: [{ url: "javascript:alert(1)" }],
});
const listed = (iso, id = iso) => ({ id, createdAt: at(iso) });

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

  const { arrangeCalendar, dayButtons, dateTag, dropCard, calendarNote, countdownParts } =
    await import("../public/js/core/releaseCards.js");
  const { pacificDay, pacificMidnight } = await import("../public/js/core/pacificTime.js");

  // Midnight Pacific in winter, in summer, and on the days the clocks change.
  for (const [day, utc] of [
    ["2027-01-09", "2027-01-09T08:00:00.000Z"], ["2027-07-04", "2027-07-04T07:00:00.000Z"],
    ["2027-03-14", "2027-03-14T08:00:00.000Z"], ["2027-03-15", "2027-03-15T07:00:00.000Z"],
    ["2027-11-07", "2027-11-07T07:00:00.000Z"], ["2027-11-08", "2027-11-08T08:00:00.000Z"],
  ]) {
    assert.equal(pacificMidnight(day).toISOString(), utc);
    assert.equal(pacificDay(pacificMidnight(day)), day);
  }

  // Order: next drop, later drop, then landed items newest first with no repeats.
  const now = Date.parse("2026-12-26T20:00Z");
  const release = (id, iso) => ({ id, listingType: "release", releaseDate: at(iso), createdAt: at("2026-11-01T20:00Z") });
  const ids = (releases, newest, hasMore, time = now) => arrangeCalendar(releases, newest, hasMore, x => x, time).map(x => x.id);
  const drops = [release("later", "2027-02-01T08:00Z"), release("next", "2027-01-09T08:00Z"), release("out", "2026-12-24T08:00Z"), release("old", "2026-10-01T07:00Z")];
  const newest = [listed("2026-12-25T20:00Z", "a"), listed("2026-12-20T20:00Z", "b"), drops[2]];
  assert.deepEqual(ids(drops, newest.slice(0, 2), true), ["next", "later", "a", "out", "b"]);
  assert.deepEqual(ids(drops, newest, false), ["next", "later", "a", "out", "b", "old"]);
  assert.deepEqual(ids(drops, newest.slice(0, 2), true, Date.parse("2027-01-09T08:00Z")), ["later", "next", "a", "out", "b"]);
  assert.deepEqual(ids([], [], false), []);
  assert.deepEqual(ids([{ id: "undated", listingType: "release" }], newest.slice(0, 1), false), ["a"]);

  // Load More with no connection must fail so it can be retried, not end the list.
  const source = fs.readFileSync(path.join(__dirname, "../public/js/core/global.js"), "utf8").match(/async function loadNewestProducts[\s\S]*?\n}/)[0];
  const load = (fromCache, state) => new Function("collection", "query", "where", "orderBy", "startAfter", "limit", "db", "getDocs", `return ${source}`)(
    ...Array(6).fill(() => ({})), {}, async () => ({ empty: true, docs: [], metadata: { fromCache } }))(state);
  const paging = { lastVisible: {}, hasMore: true };
  await assert.rejects(load(true, paging));
  assert.equal(paging.hasMore, true);
  assert.deepEqual(await load(false, paging), []);
  assert.equal(paging.hasMore, false);

  assert.deepEqual(countdownParts(((13 * 24 + 17) * 60 + 35) * 60000 + 44001), ["13", "17", "35", "45"]);
  assert.deepEqual(countdownParts(120 * 86400000), ["120", "00", "00", "00"]);
  assert.deepEqual(countdownParts(-5), ["00", "00", "00", "00"]);
  assert.equal(calendarNote(release("x", "2099-01-09T08:00Z")), "Next drop: Friday, January 9");
  assert(calendarNote(newest[0]).includes("just landed"));

  const releases = template("releases");
  const none = await renderReleases(releases, [], [
    { productName: "New <shoe> $&", id: "a b", listingPrice: 50, size: "M", condition: "good", images: [{ url: "https://x.test/1.jpg" }],
      createdAt: at("2026-12-22T07:30:00Z") }, // still Dec 21 in Pacific time
  ], false);
  assert(none.includes("1 result<") && none.includes("just landed") && !none.includes("Between drops</h3>"));
  assert(none.includes("New &lt;shoe&gt; $&amp;") && none.includes("product.html?id=a%20b"));
  assert(none.includes("$50.00") && none.includes("https://x.test/1.jpg") && none.includes("Size M | good"));
  assert(none.includes("Listed </span>Dec 21<") && /data-day="2026-12-21" aria-pressed="false">[\s\S]*?<b>Dec 21<\/b>1 item</.test(none));

  const buttons = dayButtons([listed("2026-12-22T20:00Z"), listed("2026-12-22T19:00Z"), {}, listed("2025-12-22T20:00Z")], "2025-12-22");
  assert.deepEqual(buttons.match(/data-day="[^"]*" aria-pressed="[^"]*"/g), [
    'data-day="" aria-pressed="false"', 'data-day="2026-12-22" aria-pressed="false"', 'data-day="2025-12-22" aria-pressed="true"',
  ]);
  assert(buttons.includes("<b>Dec 22</b>2 items<") && buttons.includes("<b>Dec 22</b>1 item<"));
  assert(dayButtons([listed("2026-12-22T20:00Z")], "", true).includes("1+ items"));
  assert(dayButtons([drop("Soon", 1e9)]).includes("Upcoming<"));
  assert(!dayButtons([{ ...listed("2026-12-22T20:00Z"), images: [{ url: "javascript:alert(1)" }] }]).includes("<img"));
  assert.equal(dateTag({}), "");

  const nothing = await renderReleases(releases, [], [], false);
  assert(nothing.includes("0 results") && nothing.includes("Between drops</h3>") && nothing.includes("Shop new arrivals"));

  // An upcoming drop has a countdown and no price or link; one that is out is a normal card.
  const soon = { ...drop("First <script> $&", 1e9), listingPrice: 987 };
  const calendar = await renderReleases(releases, [drop("Later", 2e9), { ...drop("Out", -1e6), listingPrice: 654 }, soon], [], false);
  assert(calendar.includes("3 results") && calendar.includes("Next drop: ") && calendar.includes("First &lt;script&gt; $&amp;"));
  assert(calendar.indexOf("First &lt;") < calendar.indexOf(">Later<") && calendar.indexOf(">Later<") < calendar.indexOf(">Out<"));
  assert.equal(calendar.match(/class="drop-count"/g).length, 2);
  assert(calendar.includes("$654.00") && calendar.includes("product.html?id=Out"));
  assert(!calendar.includes("987") && !calendar.includes("product.html?id=First") && !calendar.includes("javascript:alert"));
  assert(!dropCard(soon).includes("<a "));
  console.log("Catalog page checks passed");
})().catch(error => { console.error(error); process.exitCode = 1; });
