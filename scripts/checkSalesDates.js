// Self-check for the Analytics tab's date math: node scripts/checkSalesDates.js
// A US timezone, so the clock-change days are covered.
process.env.TZ = "America/Los_Angeles";
const assert = require("assert");

(async () => {
  const { quickRange, ordersBetween, rangeLabel, chartPoints, groupByPoint } =
    await import("../public/js/pages/profile/selling/salesReport/salesDates.js");

  const at = (y, m, d, h = 12, min = 0) => ({ createdAt: new Date(y, m - 1, d, h, min).getTime() / 1000 });
  const now = new Date(2026, 11, 26, 9);
  const label = (key, orders = []) => rangeLabel(...quickRange(key, orders, now));

  assert.strictEqual(label("today"), "Dec 26, 2026");
  assert.strictEqual(label("week"), "Dec 20 – Dec 26, 2026");
  assert.strictEqual(label("month"), "Dec 1 – Dec 26, 2026");
  assert.strictEqual(label("year"), "Jan 1 – Dec 26, 2026");
  assert.strictEqual(label("all", [at(2026, 3, 4), at(2025, 11, 2)]), "Nov 2, 2025 – Dec 26, 2026");
  assert.strictEqual(label("all"), "Dec 26, 2026", "no orders yet");
  assert.strictEqual(label("all", [{ createdAt: { toDate: () => new Date(2026, 1, 3) } }, {}]), "Feb 3 – Dec 26, 2026", "old and undated orders");

  // Ordered Nov 30, charged Dec 2 after passing authentication: a December sale.
  const authenticated = { ...at(2026, 11, 30), authenticationDecidedAt: { toDate: () => new Date(2026, 11, 2) } };
  assert.deepStrictEqual(ordersBetween([authenticated], new Date(2026, 10, 1), new Date(2026, 10, 30)), []);
  assert.deepStrictEqual(ordersBetween([authenticated], ...quickRange("month", [], now)), [authenticated]);

  // First and last days are both included, to the minute.
  const edge = [at(2026, 11, 4, 23, 59), at(2026, 11, 5, 0), at(2026, 11, 20, 23, 59), at(2026, 11, 21, 0)];
  assert.deepStrictEqual(ordersBetween(edge, new Date(2026, 10, 5), new Date(2026, 10, 20)), [edge[1], edge[2]]);

  // Every order lands in exactly one chart point, across both clock changes.
  const orders = Array.from({ length: 24 * 365 }, (_, h) => at(2026, 1, 1, h, 30));
  const day = (m, d) => new Date(2026, m - 1, d);
  for (const [start, end, unit, count] of [
    [day(3, 8), day(3, 8), "Every 3 hours", 8], [day(11, 1), day(11, 1), "Every 3 hours", 8],
    [day(3, 1), day(3, 31), "By day", 31], [day(10, 20), day(12, 3), "By day", 45],
    [day(10, 20), day(12, 4), "By month", 3], [day(1, 1), day(12, 26), "By month", 12],
  ]) {
    const shown = ordersBetween(orders, start, end);
    const chart = chartPoints(start, end);
    const name = rangeLabel(start, end);
    assert.strictEqual(chart.unit, unit, name);
    assert.strictEqual(chart.points.length, count, name);
    assert.deepStrictEqual(groupByPoint(shown, chart.points).flat(), shown, name);
  }

  console.log("sales dates self-check passed");
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
