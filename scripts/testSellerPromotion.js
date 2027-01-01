"use strict";

// Offline route test, using the same source harness as testPromoAllowanceRecovery.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require.resolve("../server.js"), "utf8");
function slice(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a);
  assert.ok(a >= 0 && b > a);
  return source.slice(a, b);
}

const start = Date.parse("2027-01-01T08:00:00Z");
let now = start, intent, holding = false, payments = 0;
const cancelled = [], paid = {};
const records = {
  listings: { shoes: { status: "active", userId: "seller", listingPrice: 250, productName: "Dunk Low", brand: "Nike", size: "10" } },
  userProfiles: { seller: {}, buyer: {} },
  sellerPromos: {},
  offers: {}
};
const routes = {};
const env = { STRIPE_SECRET_KEY: "sk_test_fixture", STRIPE_PUBLISHABLE_KEY: "pk_test_fixture" };
function register(path, auth, handler) {
  assert.equal(auth, verifyAuth);
  routes[path] = handler;
}
function verifyAuth() {}
vm.runInNewContext([
  slice('const MARKETPLACE_FEE_RATE =', 'const { START_MS: ZERO_FEE_2027_START_MS'),
  slice('app.post("/create-checkout-session"', "app.get('/checkout/session'"),
  slice('async function getSellerPromotion(', '\n// payment\n')
].join('\n'), {
  ZERO_FEE_2027_START_MS: start, ZERO_FEE_2027_END_MS: require("../services/zeroFee2027").END_MS,
  zeroFeeSnapshot: { getPromo: async id => ({
    exists: !!records.sellerPromos[id], data: () => records.sellerPromos[id]
  }) },
  process: { env }, stripeLive: false,
  reserveWelcome: async (_db, _stripe, _token, code) => code === "valid",
  app: { get: register, post: register }, verifyAuth,
  Date: class extends Date { static now() { return now; } },
  ...require("../services/releaseDates"),
  findAgreedPrice: require("../services/offers").findAgreedPrice,
  canPurchase: require('../public/js/core/inventory.mjs').canPurchase,
  claimOffer: require("../services/offers").claimOffer,
  inventory: { reserve: async () => { if (holding) return true; throw Error("Test checkout must leave live inventory alone"); } },
  isAuthenticationEligible: () => false,
  db: { runTransaction: run => run({ get: ref => ref.get(), update: (ref, change) => Object.assign(records.offers[ref.id], change) }),
    collection: name => ({ doc: id => ({ id, get: async () => ({
    exists: !!records[name][id], data: () => records[name][id]
  }) }) }) },
  stripe: {
    paymentIntents: {
      create: async data => (intent = { ...data, id: "pi_" + ++payments, status: "requires_payment_method", client_secret: "secret", livemode: false }),
      cancel: async id => { cancelled.push(id); return { status: "canceled" }; },
      // A finished payment is looked up by its own id; everything else uses the open one.
      retrieve: async id => paid[id] || intent,
      update: async (_, data) => {
        intent = { ...data, metadata: { ...intent.metadata, ...data.metadata } };
      }
    },
    tax: { calculations: { create: async () => ({ id: "tax", tax_amount_exclusive: 100 }) } }
  }
});

async function request(path, body, uid = "buyer") {
  let result;
  const response = {
    set() {}, status(code) { assert.equal(code, 200, path); return this; },
    json(data) { result = data; }
  };
  await routes[path]({ body, token: { uid } }, response);
  return result;
}

(async () => {
  const { estimateTakeHome } = await import("../public/js/pages/sellerSummary.js");
  const item = { listingId: "shoes", sellerId: "wrong", price: 1, sellerFee: 0, productName: "Other shoe", brand: "Other", size: "13" };
  const tax = { paymentIntentId: "pi", listingId: "shoes", address: {}, firstName: "Test", lastName: "Buyer", phone: "4155550100" };
  async function check(expectedFee, waived, buyerFee = 17.50) {
    const promo = await request("/seller/promotion", {}, "seller");
    assert.equal(estimateTakeHome("250", promo).feeCents, Math.round(expectedFee * 100));
    const summary = await request("/order-summary", item);
    assert.equal(summary.total, 250 + buyerFee);
    const session = await request("/create-checkout-session", { priceData: [item] });
    assert.equal(session.livemode, false);
    assert.equal(intent.metadata.inventory_hold, undefined);
    assert.equal(session.publishableKey, env.STRIPE_PUBLISHABLE_KEY);
    function verify(total) {
      const order = JSON.parse(intent.metadata.item);
      assert.equal(intent.metadata.seller_id, "seller");
      assert.deepEqual([order.name, order.brand, order.size], ["Dunk Low", "Nike", "10"], "sale is recorded under the listing's product");
      assert.equal(intent.metadata.zero_fee_2027_waived_cents, String(waived));
      assert.equal(order.sellerFee, expectedFee);
      assert.equal(order.marketplaceFee, buyerFee);
      assert.equal(intent.amount, total * 100);
    }
    verify(summary.total);
    await request("/tax/calculate", tax);
    verify(summary.total + 1);
  }

  for (const invalid of [undefined, "pk_live_fixture", "sk_test_fixture"]) {
    env.STRIPE_PUBLISHABLE_KEY = invalid;
    let status;
    await routes["/create-checkout-session"]({ body: { priceData: [item] }, token: { uid: "buyer" } }, {
      status(n) { status = n; return this; },
      json(result) { assert.equal(result.publishableKey, undefined); }
    });
    assert.equal(status, 503);
    assert.equal(intent, undefined);
  }
  env.STRIPE_PUBLISHABLE_KEY = "pk_test_fixture";
  await check(17.50, 0);
  const promo = records.sellerPromos.seller = { capCents: 1000000, waivedSalesCents: 0 };
  now = start - 1;
  await check(17.50, 0);
  now = start;
  await check(0, 25000);
  assert.equal(promo.waivedSalesCents, 0);
  // Another sale can consume allowance after the payment was opened.
  promo.waivedSalesCents = 990000;
  await request("/tax/calculate", tax);
  assert.equal(JSON.parse(intent.metadata.item).sellerFee, 10.50);
  await check(10.50, 10000);
  promo.waivedSalesCents = 1000000;
  await check(17.50, 0);
  promo.waivedSalesCents = 0;
  records.userProfiles.seller = { promoCodeValid: true, sellerFeeWaiversRemaining: 1 };
  await check(0, 0, 0);
  assert.equal(intent.metadata.promo_fee_waived, "true");
  records.userProfiles.seller.sellerFeeWaiversRemaining = 0;
  now = Date.parse("2028-01-01T08:00:00Z");
  await check(17.50, 0);
  // Welcome pricing supersedes referrals and survives another address edit.
  records.userProfiles.buyer = { promoCodeValid: true, buyerDiscountRemaining: 5 };
  await request("/create-checkout-session", { priceData: [item] });
  const result = await request("/tax/calculate", { ...tax, welcomeCode: "valid" });
  assert.equal(result.welcomeCents, 1250);
  await request("/tax/calculate", tax);
  const paidItem = JSON.parse(intent.metadata.item);
  assert.equal(JSON.parse(intent.metadata.shipping_to).name, "Test Buyer");
  assert.equal(paidItem.listingPrice, 237.50);
  assert.equal(paidItem.marketplaceFee, 16.63);
  assert.equal(paidItem.sellerFee, 17.50);
  assert.equal(intent.metadata.promo_discount_applied, "false");
  assert.equal(intent.amount, 25513);
  const payout = vm.runInNewContext(slice("function calculateSellerPayoutCents(", "\n}") + "\n}\ncalculateSellerPayoutCents");
  assert.equal(payout({ subtotal: intent.amount / 100, item: paidItem }), 23250);

  // Accepted offers. The lookup uses the real clock, so acceptance times do too.
  records.userProfiles.buyer = { promoCodeValid: true, buyerDiscountRemaining: 5 };
  records.listings.shirt = { ...records.listings.shoes, listingPrice: 160 };
  const shirt = { ...item, listingId: "shirt" }, shirtTax = { ...tax, listingId: "shirt" };
  const offer = records.offers.shirt_buyer = {
    productId: "shirt", buyerId: "buyer", sellerId: "seller", status: "accepted"
  };
  // [agreed price, buyer total before $1 tax, seller payout], with 7% fees each side
  for (const [amount, total, sellerGets] of [[144, 154.08, 133.92], [200, 214, 186]]) {
    offer.offerAmount = amount;
    offer.respondedAt = { toMillis: () => Date.now() };
    const summary = await request("/order-summary", { listingId: "shirt" });
    assert.deepEqual([summary.price, summary.originalPrice, summary.total], [amount, amount, total]);
    assert.equal(summary.promoDiscountApplied, false, "no promo discount on top of an offer");
    await request("/create-checkout-session", { priceData: [shirt] });
    assert.equal(intent.amount, Math.round(total * 100), "charge matches the summary");
    offer.respondedAt = { toMillis: () => Date.now() - 25 * 60 * 60 * 1000 };
    const quote = await request("/tax/calculate", shirtTax);
    assert.equal(Number(quote.total), total + 1, "price holds if the offer runs out mid-checkout");
    const order = JSON.parse(intent.metadata.item);
    assert.deepEqual([order.listingPrice, order.originalPrice], [amount, amount], "sales history records the agreed price");
    assert.equal(payout({ subtotal: intent.amount / 100, item: order }), Math.round(sellerGets * 100));
    console.log(`$${amount} offer on $160: buyer pays $${(total + 1).toFixed(2)} with $1 test tax, seller gets $${sellerGets.toFixed(2)}`);
  }
  // The welcome code still works on top, paid for by Hexxo and not the seller.
  offer.offerAmount = 144;
  offer.respondedAt = { toMillis: () => Date.now() };
  await request("/create-checkout-session", { priceData: [shirt] });
  assert.equal((await request("/tax/calculate", { ...shirtTax, welcomeCode: "valid" })).welcomeCents, 720);
  assert.equal(payout({ subtotal: intent.amount / 100, item: JSON.parse(intent.metadata.item) }), 13392);
  assert.equal(offer.checkoutPaymentId, undefined, "test payments never use up a real offer");
  // With holds on, reopening checkout cancels the old payment, and a paid offer is refused.
  env.FIRESTORE_EMULATOR_HOST = "fixture";
  holding = true;
  await request("/create-checkout-session", { priceData: [shirt] });
  const first = offer.checkoutPaymentId;
  await request("/create-checkout-session", { priceData: [shirt] });
  assert.deepEqual(cancelled, [first]);
  assert.equal(intent.metadata.offer_id, "shirt_buyer");
  paid[offer.checkoutPaymentId] = { status: "requires_capture" };
  let refused;
  await routes["/create-checkout-session"]({ body: { priceData: [shirt] }, token: { uid: "buyer" } }, {
    status(code) { refused = code; return this; }, json(body) { assert.equal(body.clientSecret, undefined); }
  });
  assert.equal(refused, 409);
  assert.equal(cancelled.at(-1), intent.id, "the refused payment is cancelled too");
  delete env.FIRESTORE_EMULATOR_HOST;
  holding = false;
  // Without a usable offer, nothing changes: listing price, promo discount allowed.
  offer.respondedAt = { toMillis: () => Date.now() - 25 * 60 * 60 * 1000 };
  const normal = await request("/order-summary", { listingId: "shirt" });
  assert.deepEqual([normal.originalPrice, normal.promoDiscountApplied], [160, true]);
  await request("/create-checkout-session", { priceData: [shirt] });
  assert.equal(intent.metadata.offer_price, undefined);
  records.offers.shirt_buyer.respondedAt = { toMillis: () => Date.now() };
  assert.equal((await request("/order-summary", { listingId: "shirt" }, "stranger")).originalPrice, 160, "other buyers pay the listing price");
  console.log("Seller promotion, offer and checkout checks passed.");
})().catch(error => { console.error(error); process.exitCode = 1; });
