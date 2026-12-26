"use strict";

// Runs the real sales-history route against fake orders: node scripts/testSalesHistory.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const adminStats = require("../services/adminStats");

const source = fs.readFileSync(path.join(__dirname, "../server.js"), "utf8");
const start = source.indexOf('app.get("/api/products/:id/sales-history"');
const end = source.indexOf("\n// Same reasoning as /sales-history above", start);
assert.ok(start >= 0 && end > start, "sales-history route must exist");

const tee = { name: "Box Logo Tee", brand: "Supreme" };
const orders = [
  { createdAt: 2, fulfillmentStatus: "delivered", subtotal: "107.00",
    item: { ...tee, originalPrice: 100, listingPrice: 90, marketplaceFee: 9, salesTax: 8 } },
  { createdAt: 1, fulfillmentStatus: "shipped", subtotal: "69.15", shippingCost: "0",
    item: { ...tee, salesTax: 4.95, marketplaceFee: 4.2 } },
  ...["refunded", "cancelled", "pending", "pending_authentication"].map((fulfillmentStatus) =>
    ({ createdAt: 3, fulfillmentStatus, subtotal: "50.00", item: tee })),
  { createdAt: 3, fulfillmentStatus: "delivered", livemode: false, subtotal: "50.00", item: tee },
  { createdAt: 3, status: "succeeded", isTestData: true, subtotal: "50.00", item: tee },
];

let handler;
vm.runInNewContext(source.slice(start, end), {
  ...adminStats,
  app: { get: (_path, fn) => { handler = fn; } },
  db: {
    collection: (name) => name === "listings"
      ? { doc: () => ({ get: async () => ({ exists: true, data: () => tee }) }) }
      : { where() { return this; }, get: async () => ({ docs: orders.map((order) => ({ data: () => order })) }) },
  },
});

async function salesHistory(query = {}) {
  let body;
  const res = { status() { return res; }, json(value) { body = JSON.parse(JSON.stringify(value)); } };
  await handler({ params: { id: "listing1" }, query }, res);
  return body;
}

(async () => {
  assert.deepStrictEqual(await salesHistory(), [{ createdAt: 1, price: 60 }, { createdAt: 2, price: 100 }],
    "only finished real sales count, at the item's normal price, oldest first");
  assert.deepStrictEqual(await salesHistory({ startDate: "2", endDate: "5" }), [{ createdAt: 2, price: 100 }],
    "the date range still applies");
  console.log("sales-history: ok");
})().catch((error) => { console.error(error.message); process.exit(1); });
