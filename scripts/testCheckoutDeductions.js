"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const admin = require("firebase-admin");
const harness = require("./testPromoAllowanceRecovery");

let app, db;
before(() => {
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8181", "Run npm run test:checkout");
  app = admin.initializeApp({ projectId: "demo-hexxo" });
  db = app.firestore();
});
after(async () => app?.delete());

async function checkout(id, { buyer = true, seller = true, pending = false, waived = 0 } = {}) {
  const buyerRef = db.doc('userProfiles/buyer_' + id);
  const sellerRef = db.doc('userProfiles/seller_' + id);
  const orders = db.collection('orders').where('id', '==', id);
  if (pending) {
    await db.collection('orders').add({
      id, buyerId: buyerRef.id, sellerId: sellerRef.id, fulfillmentStatus: 'pending',
      item: { name: 'Shoes' }
    });
  }
  const h = harness({ firestore: db, firebaseAdmin: admin, waived, metadata: {
    buyer_id: buyerRef.id, seller_id: sellerRef.id, buyer_email: 'buyer@example.test',
    listing_id: '', shipping_cost: '0', shipping_from: '',
    promo_discount_applied: String(buyer), promo_fee_waived: String(seller)
  } });
  return { buyerRef, sellerRef, orders, deliver: () => h.deliver(id), notifications: h.notifications };
}

for (const pending of [true, false]) {
  test('failed deduction rolls back ' + (pending ? 'pending' : 'new') + ' order and retries once', async () => {
    const h = await checkout('pi_retry_' + pending, { pending });
    await h.sellerRef.set({ sellerFeeWaiversRemaining: 3 });
    // A missing buyer profile must fail the whole payment transition.
    assert.equal(await h.deliver(), 500);
    assert.equal((await h.orders.get()).docs[0]?.get('fulfillmentStatus'), pending ? 'pending' : undefined);
    assert.equal((await h.sellerRef.get()).get('sellerFeeWaiversRemaining'), 3);
    assert.equal(h.notifications(), 0);

    await h.buyerRef.set({ buyerDiscountRemaining: 2 });
    assert.deepEqual(await Promise.all([h.deliver(), h.deliver()]), [200, 200]);
    assert.equal(await h.deliver(), 200);
    const orders = await h.orders.get();
    assert.equal(orders.size, 1);
    assert.equal(orders.docs[0].get('fulfillmentStatus'), 'processing');
    assert.equal((await h.sellerRef.get()).get('sellerFeeWaiversRemaining'), 2);
    assert.equal((await h.buyerRef.get()).get('buyerDiscountRemaining'), 1);
    assert.equal(h.notifications(), 1);
  });
}

test('seller-only waiver retries without requiring a buyer balance', async () => {
  const h = await checkout('pi_seller', { buyer: false });
  assert.equal(await h.deliver(), 500);
  await h.sellerRef.set({ sellerFeeWaiversRemaining: 1 });
  assert.equal(await h.deliver(), 200);
  assert.equal((await h.sellerRef.get()).get('sellerFeeWaiversRemaining'), 0);
});

test('buyer discount and 2027 seller allowance commit together', async () => {
  const h = await checkout('pi_buyer', { seller: false, waived: 50000 });
  const promo = db.doc('sellerPromos/' + h.sellerRef.id);
  await promo.set({ capCents: 100000, waivedSalesCents: 0 });
  assert.equal(await h.deliver(), 500);
  assert.equal((await promo.get()).get('waivedSalesCents'), 0);
  await h.buyerRef.set({ buyerDiscountRemaining: 1 });
  assert.equal(await h.deliver(), 200);
  assert.equal((await promo.get()).get('waivedSalesCents'), 50000);
  assert.equal((await h.buyerRef.get()).get('buyerDiscountRemaining'), 0);
});

test('an already paid discount cannot push a depleted balance below zero', async () => {
  const h = await checkout('pi_depleted', { seller: false });
  await h.buyerRef.set({ buyerDiscountRemaining: 0 });
  assert.equal(await h.deliver(), 200);
  assert.equal((await h.buyerRef.get()).get('buyerDiscountRemaining'), 0);
  assert.equal((await h.orders.get()).docs[0].get('fulfillmentStatus'), 'processing');
});

test('a late duplicate cannot consume another use even if the order status changes', async () => {
  const h = await checkout('pi_duplicate', { seller: false });
  await h.buyerRef.set({ buyerDiscountRemaining: 3 });
  assert.equal(await h.deliver(), 200);
  const order = (await h.orders.get()).docs[0].ref;
  await order.update({ fulfillmentStatus: 'pending_authentication' });
  assert.equal(await h.deliver(), 200);
  assert.equal((await h.buyerRef.get()).get('buyerDiscountRemaining'), 2);
  assert.equal(h.notifications(), 1);
});

test('a cancelled order without a receipt stays cancelled', async () => {
  const h = await checkout('pi_cancelled', { seller: false, pending: true });
  await h.buyerRef.set({ buyerDiscountRemaining: 2 });
  const order = (await h.orders.get()).docs[0].ref;
  await order.update({ fulfillmentStatus: 'cancelled' });
  assert.equal(await h.deliver(), 200);
  assert.equal((await order.get()).get('fulfillmentStatus'), 'cancelled');
  assert.equal((await h.buyerRef.get()).get('buyerDiscountRemaining'), 2);
  assert.equal(h.notifications(), 0);
});
