'use strict';
// Run with node --test scripts/testOffers.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { OFFER_WINDOW_MS, agreedPrice, findAgreedPrice } = require('../services/offers');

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
