'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const admin = require('firebase-admin');
const { merchantFeed, offer } = require('../services/merchantFeed');
const inventory = require('../services/inventory');

const sample = {
  userId: 'independent', status: 'active', listingPrice: 50, quantity: 1,
  productName: 'Shoes & <socks>', description: 'Soft\u0000 cotton', brand: 'ABC',
  category: 'sneakers', categoryMeta: 'women', size: '8', color: 'Black', condition: 'like new',
  images: [{ url: 'https://img.test/b' }, { url: 'https://img.test/a?x=1&y=2', isPrimary: true }],
  privateNote: 'private-sentinel'
};

test('exclude invalid listings, pending drops and unresolved legacy sales', () => {
  for (const change of [
    { status: 'paused' }, { userId: '' }, { listingPrice: 0 }, { listingPrice: 3.141 },
    { quantity: undefined, totalSales: 1 }, { productName: ' ' }, { brand: '' }, { images: [] },
    { images: [{ url: 'http://img.test/image' }] }, { condition: 'unknown' }, { color: '' }, { size: '' },
    { listingType: 'release' }, { listingType: 'release', releaseDate: { toDate: () => new Date(100) } }
  ]) assert.equal(offer('shoe', { ...sample, ...change }, true, 99), null);
  const legacy = offer('card', { ...sample, quantity: undefined, category: 'collectibles',
    size: 'Trading Cards', listingType: 'release', releaseDate: { toDate: () => new Date(99) } }, true, 99);
  assert.equal(legacy.attributes.availability, 'in_stock');
  assert.equal(legacy.attributes.size, undefined);
});

let app, db, server, base;
const headers = { Authorization: 'Basic ' + Buffer.from('hexxo:fixture-pass').toString('base64') };
before(async () => {
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:8181');
  app = admin.initializeApp({ projectId: 'demo-hexxo' });
  db = app.firestore();
  const api = express();
  for (const channel of ['hexxo', 'marketplace']) {
    api.get('/' + channel, merchantFeed(db, channel, 0.07, promise => promise));
  }
  api.get('/failed', merchantFeed(db, 'hexxo', 0.07, () => Promise.reject(Error('Timeout'))));
  await new Promise(resolve => { server = api.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;
  process.env.MERCHANT_FEED_PASSWORD = 'fixture-pass';
  process.env.MERCHANT_HEXXO_SELLER_IDS = 'house,house2';
  await db.doc('listings/own').set({ ...sample, userId: 'house', condition: 'new' });
  await db.doc('listings/shoe').set(sample);
  await db.doc('listings/paused').set({ ...sample, status: 'paused' });
  await db.doc('userProfiles/house').set({ promoCodeValid: true, sellerFeeWaiversRemaining: 1 });
});
after(async () => { server?.close(); await app?.delete(); });

async function read(channel) {
  const response = await fetch(base + '/' + channel, { headers });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /application\/xml/);
  return response.text();
}

test('no feed without configuration or credentials, no empty success on timeout', async () => {
  delete process.env.MERCHANT_HEXXO_SELLER_IDS;
  assert.equal((await fetch(base + '/hexxo', { headers })).status, 404);
  process.env.MERCHANT_HEXXO_SELLER_IDS = 'house,house2';
  assert.equal((await fetch(base + '/marketplace')).status, 401);
  assert.equal((await fetch(base + '/failed', { headers })).status, 503);
});

test('separate channels, buyer charges, XML escaping and public attributes', async () => {
  const own = await read('hexxo'), other = await read('marketplace');
  assert.match(own, /<g:id>own<\/g:id>/);
  assert.match(own, /<g:price>0.00 USD/);
  assert.doesNotMatch(own, /external_seller_id|<g:id>shoe/);
  assert.match(other, /<g:external_seller_id>[a-f0-9]{40}</);
  assert.match(other, /<g:price>50.00 USD/);
  assert.match(other, /<g:price>3.50 USD/);
  assert.match(other, /<g:condition>used</);
  assert.match(other, /<g:gender>female</);
  assert.match(other, /Shoes &amp; &lt;socks&gt;/);
  assert.match(other, /<g:image_link>https:\/\/img.test\/a\?x=1&amp;y=2</);
  assert.ok(other.includes('https://www.hexxo.store/shop/product.html?id=shoe'));
  assert.doesNotMatch(other, /<g:id>own|paused|private-sentinel|independent|\u0000/);
});

test('last-unit reservation and cancellation change the next fetch', async () => {
  const intent = { id: 'fixture', livemode: false, metadata: { listing_id: 'shoe', seller_id: sample.userId } };
  assert.equal(await inventory.reserve(db, intent, 50), true);
  assert.match(await read('marketplace'), /<g:availability>out_of_stock</);
  await inventory.release(db, { ...intent, status: 'canceled' });
  assert.match(await read('marketplace'), /<g:availability>in_stock</);
  await db.doc('listings/shoe').update({ quantity: 0 });
  assert.match(await read('marketplace'), /<g:availability>out_of_stock</);
});
