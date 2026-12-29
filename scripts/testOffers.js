'use strict';
// Run with node --test scripts/testOffers.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { OFFER_WINDOW_MS, agreedPrice, findAgreedPrice, claimOffer, paidOfferRef } = require('../services/offers');

const now = Date.parse('2027-01-10T12:00:00Z');
const at = ms => ({ toMillis: () => ms });
const listing = { userId: 'seller', listingPrice: 160 };
const who = { listingId: 'shirt', buyerId: 'buyer' };
const accepted = {
  productId: 'shirt', buyerId: 'buyer', sellerId: 'seller',
  status: 'accepted', offerAmount: 144, respondedAt: at(now - 1000)
};
const price = (change = {}) => agreedPrice({ ...accepted, ...change }, listing, who, now);

test('an accepted offer sets the price, below or above asking', () => {
  assert.equal(price(), 144);
  assert.equal(price({ offerAmount: 200 }), 200);
  assert.equal(price({ offerAmount: 100.556 }), 100.56);
});

test('only accepted offers count', () => {
  for (const status of ['active', 'rejected', 'purchased', undefined]) assert.equal(price({ status }), null);
  assert.equal(agreedPrice(undefined, listing, who, now), null);
});

test('it runs out exactly 24 hours after acceptance', () => {
  assert.equal(price({ respondedAt: at(now - OFFER_WINDOW_MS + 1) }), 144);
  assert.equal(price({ respondedAt: at(now - OFFER_WINDOW_MS) }), null);
  assert.equal(price({ respondedAt: undefined }), null);
});

test('it only works for the same buyer, seller and item', () => {
  assert.equal(price({ buyerId: 'other' }), null);
  assert.equal(price({ sellerId: 'other' }), null);
  assert.equal(price({ productId: 'other' }), null);
});

test('a broken amount never becomes a price', () => {
  for (const offerAmount of [0, -5, 0.001, NaN, Infinity, 'abc', null, undefined]) {
    assert.equal(price({ offerAmount }), null);
  }
});

test('the lookup reads this buyer\'s offer on this listing', async () => {
  const records = { shirt_buyer: { ...accepted, respondedAt: at(Date.now()) } };
  const db = { collection: name => ({ doc: id => ({
    get: async () => ({ data: () => name === 'offers' ? records[id] : undefined })
  }) }) };
  assert.equal(await findAgreedPrice(db, listing, who), 144);
  assert.equal(await findAgreedPrice(db, listing, { ...who, buyerId: 'other' }), null);
});

// One offer, a fake Stripe holding each payment's status, and transactions run one at a time.
function checkoutFixture(offer, payments) {
  const ref = {
    get: async () => ({ data: () => offer && { ...offer } }),
    update: change => Object.assign(offer, change)
  };
  let queue = Promise.resolve();
  const db = {
    collection: () => ({ doc: () => ref }),
    runTransaction: run => (queue = queue.then(() => run({ get: r => r.get(), update: (r, change) => r.update(change) })))
  };
  const stripe = { paymentIntents: {
    retrieve: async id => ({ id, status: payments[id] }),
    cancel: async id => ({ id, status: payments[id] = 'canceled' })
  } };
  return { db, stripe, payments, claim: id => claimOffer(db, stripe, 'shirt_buyer', id) };
}

test('a second checkout cancels the first, so only one can be paid', async () => {
  const offer = { ...accepted };
  const f = checkoutFixture(offer, { pi_1: 'requires_payment_method', pi_2: 'requires_payment_method' });
  assert.equal(await f.claim('pi_1'), true);
  assert.equal(await f.claim('pi_2'), true);
  assert.equal(offer.checkoutPaymentId, 'pi_2');
  assert.deepEqual(f.payments, { pi_1: 'canceled', pi_2: 'requires_payment_method' });
});

test('an offer that is paid, approved or processing cannot be used again', async () => {
  for (const status of ['succeeded', 'requires_capture', 'processing']) {
    const f = checkoutFixture({ ...accepted, checkoutPaymentId: 'pi_1' }, { pi_1: status });
    assert.equal(await f.claim('pi_2'), false, status);
    assert.equal(f.payments.pi_1, status);
  }
  assert.equal(await checkoutFixture({ ...accepted, status: 'purchased' }, {}).claim('pi_2'), false);
});

test('two checkouts opened at the same moment cannot both claim it', async () => {
  const f = checkoutFixture({ ...accepted }, {});
  const results = await Promise.all([f.claim('pi_1'), f.claim('pi_2')]);
  assert.deepEqual(results.sort(), [false, true]);
});

test('only the payment that claimed the offer marks it used', async () => {
  const { db } = checkoutFixture({ ...accepted, checkoutPaymentId: 'pi_1' }, {});
  const tx = { get: ref => ref.get() };
  const payment = (id, offer_id = 'shirt_buyer') => ({ id, metadata: { offer_id } });
  assert.ok(await paidOfferRef(db, tx, payment('pi_1')));
  assert.equal(await paidOfferRef(db, tx, payment('pi_2')), null);
  assert.equal(await paidOfferRef(db, tx, { id: 'pi_1', metadata: {} }), null, 'ordinary payments skip offers');
});
