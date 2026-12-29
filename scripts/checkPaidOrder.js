// Self-check for public/js/core/paidOrder.js: node scripts/checkPaidOrder.js
const assert = require("assert");
const { CAPTURED, itemValueCents } = require("../services/adminStats");

(async () => {
  const { isPaidOrder, salePrice } = await import("../public/js/core/paidOrder.js");

  const statuses = ["pending", "pending_authentication", "processing", "shipped", "delivered", "cancelled", "refunded", undefined];
  for (const fulfillmentStatus of statuses) {
    assert.strictEqual(isPaidOrder({ fulfillmentStatus }), CAPTURED.has(fulfillmentStatus), `matches the server for ${fulfillmentStatus}`);
  }
  assert.strictEqual(isPaidOrder({ fulfillmentStatus: "delivered", livemode: true }), true);
  assert.strictEqual(isPaidOrder({ fulfillmentStatus: "delivered", livemode: false }), false, "test orders are not sales");

  const order = { subtotal: "120.05", shippingCost: "5.00", item: { salesTax: "8.05", marketplaceFee: "7.00" } };
  assert.strictEqual(salePrice(order), 100);
  assert.strictEqual(salePrice(order) * 100, itemValueCents(order), "matches the admin dashboard");
  assert.strictEqual(salePrice({ ...order, subtotal: "110.05", item: { ...order.item, welcomeCents: 1000 } }), 100, "welcome credit doesn't lower the seller's price");
  assert.strictEqual(salePrice({ subtotal: "50.00" }), 50, "older orders without item details");
  assert.strictEqual(salePrice({}), 0);

  console.log("paid order self-check passed");
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
