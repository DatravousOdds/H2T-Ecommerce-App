'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { canPurchase, stockCount, availableUnits } = require('../public/js/core/inventory.mjs');
const { reserve, settle, release, releaseOwn, releaseCheckout, expire } = require('../services/inventory');
const { renderProductPage } = require('../services/productPage');

function fixture(fields = {}) {
  const records = new Map([['listings/shoe', { status: 'active', listingPrice:50, userId: 'seller', ...fields }]]);
  let queue = Promise.resolve();
  // Serialize commits like Firestore does after transaction retries.
  const db = {
    collection: name => ({ doc: id => ({
      key: name + '/' + id,
      get: async () => ({ data: () => records.get(name + '/' + id) }),
      update(change) { Object.assign(records.get(this.key), change); }
    }), where: (field, _op, value) => ({ get: async () => ({
      docs: [...records].filter(([key, data]) => key.startsWith(name + '/') && data[field] === value)
        .map(([key, data]) => ({ id: key.split('/')[1], get: name => data[name] }))
    }) }) }),
    runTransaction(fn) {
      const result = queue.then(async () => {
        const copy = structuredClone(records);
        let written = false;
        const answer = await fn({
          get(ref) { assert.equal(written, false); return {data: () => copy.get(ref.key)}; },
          create(ref, data) { written = true; assert(!copy.has(ref.key)); copy.set(ref.key, data); },
          update(ref, data) { written = true; Object.assign(copy.get(ref.key), data); },
          delete(ref) { written = true; copy.delete(ref.key); }
        });
        records.clear();
        copy.forEach((v,k) => records.set(k,v));
        return answer;
      });
      queue = result.catch(() => {});
      return result;
    }
  };
  const payment = (id, status, buyer_id = 'buyer') => ({ id, status, livemode: false,
    metadata: {listing_id:'shoe', seller_id:'seller', buyer_id} });
  return {db, payment, item: () => records.get('listings/shoe'),
    hold: (id, buyer) => reserve(db, payment(id, undefined, buyer), 50),
    pay: id => db.runTransaction(tx => settle(db, tx, payment(id,'succeeded'))),
    cancel: id => release(db, payment(id,'canceled'))};
}

test('one unit, concurrent buyers and repeated success', async () => {
  const f = fixture();
  assert.deepEqual(await Promise.all([f.hold('a'), f.hold('b')]), [true, false]);
  assert.equal(availableUnits(f.item()), 0);
  assert.deepEqual(await Promise.all([f.pay('a'), f.pay('a')]), [true,false]);
  assert.equal(stockCount(f.item()), 0);
  assert.equal(await f.hold('c'), false);
  assert.equal(await f.cancel('a'), false);
  const changed = fixture({listingPrice:55});
  assert.equal(await changed.hold('stale-quote'),false);
});

test('50 units, sale and duplicate cancellation', async () => {
  const f = fixture({quantity:50});
  await f.hold('a');
  await f.hold('b');
  assert.equal(availableUnits(f.item()),48);
  await f.pay('a');
  await f.cancel('b');
  await f.cancel('b');
  assert.equal(availableUnits(f.item()),49);
  assert.equal(stockCount(f.item()),49);
});

test('only confirmed cancellation releases a hold', async () => {
  const f = fixture();
  await f.hold('a');
  const api = { retrieve: async id => f.payment(id,'requires_capture'),
    cancel: async () => { throw Error('cancel failed'); } };
  await expire(f.db, {paymentIntents:api}, 'a');
  assert.equal(availableUnits(f.item()),0);
  api.retrieve = async id => f.payment(id,'requires_payment_method');
  await assert.rejects(expire(f.db, {paymentIntents:api}, 'a'), /cancel failed/);
  assert.equal(availableUnits(f.item()),0);
  api.cancel = async id => f.payment(id,'canceled');
  await expire(f.db, {paymentIntents:api}, 'a');
  assert.equal(availableUnits(f.item()),1);
});

test('draft, malformed, depleted, previously sold legacy and future listings cannot sell', async () => {
  for (const fields of [{status:'draft'}, {quantity:0}, {quantity:-1}, {quantity:1.1},
      {quantity:'1'}, {quantity:null}, {reservedQuantity:-1}, {totalSales:1},
      {listingType:'release'}, {listingType:'release',releaseDate:new Date('2099-01-01')}]) {
    const f = fixture(fields);
    assert.equal(await f.hold('a'),false);
    const page = renderProductPage('<title>Hexxo : Product</title>', 'shoe', {...f.item(),listingPrice:50});
    assert.match(page,/schema.org\/OutOfStock/);
  }
  const item = {status:'active',listingType:'release',releaseDate:{toDate:()=>new Date(100)}};
  assert.equal(canPurchase(item,99),false);
  assert.equal(canPurchase(item,100),true);
});

test('refreshing checkout frees only your own unpaid hold', async () => {
  const f = fixture();
  const statuses = { mine: 'requires_payment_method' };
  const stripe = { paymentIntents: {
    retrieve: async id => f.payment(id, statuses[id]),
    cancel: async id => f.payment(id, statuses[id] = 'canceled')
  } };
  const refresh = (buyer, live = false) => releaseOwn(f.db, stripe, 'shoe', buyer, live);
  await f.hold('mine', 'buyer');
  await refresh('stranger');
  await refresh('buyer', true);
  assert.equal(availableUnits(f.item()), 0, 'another buyer or Stripe mode cannot free it');
  assert.equal(statuses.mine, 'requires_payment_method');

  await refresh('buyer');
  assert.equal(statuses.mine, 'canceled', 'the old payment can no longer be paid');
  assert.equal(availableUnits(f.item()), 1);
  assert.equal(await f.hold('again', 'buyer'), true);

  for (const status of ['requires_capture', 'processing', 'succeeded']) {
    statuses.again = status;
    await refresh('buyer');
    assert.equal(availableUnits(f.item()), 0, status + ' keeps the unit');
  }
  statuses.again = 'requires_payment_method';
  stripe.paymentIntents.cancel = async () => { throw Error('payment raced us'); };
  await refresh('buyer');
  assert.equal(availableUnits(f.item()), 0, 'an unclear answer from Stripe keeps the unit');
});

test('leaving checkout frees that one unpaid payment', async () => {
  const f = fixture({ quantity: 2 });
  const statuses = { old: 'requires_payment_method', newer: 'requires_payment_method' };
  const stripe = { paymentIntents: {
    retrieve: async id => f.payment(id, statuses[id]),
    cancel: async id => f.payment(id, statuses[id] = 'canceled')
  } };
  const leave = (id, buyer = 'buyer', live = false) => releaseCheckout(f.db, stripe, id, buyer, live);
  await f.hold('old');
  await f.hold('newer');
  await leave('old', 'stranger');
  await leave('old', 'buyer', true);
  await leave('missing');
  assert.equal(availableUnits(f.item()), 0);
  await leave('old');
  await leave('old');
  assert.deepEqual(statuses, { old: 'canceled', newer: 'requires_payment_method' });
  assert.equal(availableUnits(f.item()), 1);
  statuses.newer = 'succeeded';
  await leave('newer');
  assert.equal(availableUnits(f.item()), 1, 'a paid item stays held');
});
