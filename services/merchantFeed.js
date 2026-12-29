'use strict';

const { createHash, timingSafeEqual } = require('node:crypto');
const { canPurchase, released } = require('../public/js/core/inventory.mjs');
const { productImages, productUrl, escapeHtml } = require('./productPage');

const fields = [
  'userId', 'status', 'listingType', 'releaseDate', 'quantity', 'reservedQuantity', 'totalSales',
  'productName', 'description', 'brand', 'listingPrice', 'category', 'categoryMeta',
  'size', 'color', 'condition', 'images'
];
const apparel = new Set(['sneakers', 'shoes', 'apparel', 'hats', 'bags', 'accessories']);
const genders = new Map([['men', 'male'], ['women', 'female']]);
const conditions = new Set(['new', 'like new', 'good', 'fair', 'poor', 'used']);
const validSeller = uid => typeof uid === 'string' && /^[^/\s]{1,128}$/.test(uid) && uid !== '.' && uid !== '..';
const clean = value => typeof value === 'string'
  ? value.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '').trim() : '';
const truncate = (value, limit) => Array.from(value).slice(0, limit).join('');
const usd = amount => amount.toFixed(2) + ' USD';
const tag = (key, value) => `<g:${key}>${escapeHtml(value)}</g:${key}>`;

function validImage(url) {
  if (typeof url !== 'string' || url.length > 2000 || /[\s\\]/.test(url) || clean(url) !== url || !URL.canParse(url)) return false;
  const image = new URL(url);
  return image.protocol === 'https:' && !image.username && !image.password;
}

function offer(id, item, marketplace, now) {
  if (!/^[\w-]{1,50}$/.test(id) || !validSeller(item.userId) || item.status !== 'active' ||
      (item.listingType === 'release' && typeof item.releaseDate?.toDate !== 'function') ||
      !released(item, now) || (item.quantity === undefined && item.totalSales > 0)) return null;
  const price = item.listingPrice;
  const name = clean(item.productName), brand = clean(item.brand);
  const images = productImages(item).filter(validImage);
  if (!Number.isFinite(price) || price <= 0 || !Number.isSafeInteger(Math.round(price * 100)) ||
      price !== Number(price.toFixed(2)) ||
      !name || !brand || brand.length > 70 || !images.length || !conditions.has(item.condition)) return null;

  const attributes = {
    id, title: truncate(name, 150),
    description: truncate(clean(item.description) || [brand, name, item.condition].join(' · '), 5000),
    link: productUrl(id), image_link: images[0], price: usd(price),
    availability: canPurchase(item, now) ? 'in_stock' : 'out_of_stock',
    condition: item.condition === 'new' ? 'new' : 'used', brand
  };
  if (marketplace) {
    // Stable across listings, without exposing the Firebase account identifier.
    attributes.external_seller_id = createHash('sha256').update(item.userId).digest('hex').slice(0, 40);
  }
  if (apparel.has(item.category)) {
    // Only the men's and women's departments establish an adult audience.
    const gender = genders.get(item.categoryMeta);
    const size = clean(item.size), color = clean(item.color);
    if (!gender || !color || color.length > 100 || size.length > 100 ||
        (!size && ['sneakers', 'shoes', 'apparel'].includes(item.category))) return null;
    Object.assign(attributes, { gender, age_group: 'adult', color });
    if (size) attributes.size = size;
  }
  return { attributes, extraImages: images.slice(1, 11), price, seller: item.userId };
}

async function buildFeed(db, channel, owners, feeRate) {
  const snapshot = await db.collection('listings').where('status', '==', 'active').select(...fields).get();
  const now = Date.now(), offers = [];
  let skipped = 0;
  for (const doc of snapshot.docs) {
    const item = doc.data();
    if (owners.has(item.userId) !== (channel === 'hexxo')) continue;
    const row = offer(doc.id, item, channel === 'marketplace', now);
    if (row) offers.push(row);
    else skipped++;
  }

  // Only legacy seller waivers remove the standard buyer fee. Buyer-specific
  // discounts and the 2027 seller payout promotion don't set the public price.
  const waived = new Set();
  const sellers = [...new Set(offers.map(row => row.seller))];
  for (let i = 0; i < sellers.length; i += 100) {
    const refs = sellers.slice(i, i + 100).map(uid => db.collection('userProfiles').doc(uid));
    const profiles = await db.getAll(...refs, { fieldMask: ['promoCodeValid', 'sellerFeeWaiversRemaining'] });
    for (const profile of profiles) {
      if (profile.get('promoCodeValid') && profile.get('sellerFeeWaiversRemaining') > 0) waived.add(profile.id);
    }
  }
  const items = offers.map(({ attributes, extraImages, price, seller }) => {
    const fee = waived.has(seller) ? 0 : Number((price + price * feeRate).toFixed(2)) - price;
    const tags = Object.entries(attributes).map(([key, value]) => tag(key, value));
    for (const image of extraImages) tags.push(tag('additional_image_link', image));
    // Google includes mandatory checkout charges in shipping, even with free delivery.
    tags.push(`<g:shipping><g:country>US</g:country>${tag('price', usd(fee))}</g:shipping>`);
    return `<item>\n${tags.join('\n')}\n</item>`;
  });
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel>
<title>Hexxo</title><link>https://www.hexxo.store/</link>
<description>Hexxo | All-in-One Platform for Resellers &amp; Custom Brands</description>
${items.join('\n')}
</channel></rss>\n`;
  return { xml, included: items.length, skipped };
}

function merchantFeed(db, channel, feeRate, withTimeout) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const password = process.env.MERCHANT_FEED_PASSWORD;
    const owners = new Set((process.env.MERCHANT_HEXXO_SELLER_IDS || '').split(',').map(id => id.trim()));
    if (!password || ![...owners].every(validSeller)) return res.sendStatus(404);
    const expected = Buffer.from('Basic ' + Buffer.from('hexxo:' + password).toString('base64'));
    const actual = Buffer.from(req.get('Authorization') || '');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      return res.set('WWW-Authenticate', 'Basic realm="Merchant feed"').sendStatus(401);
    }
    try {
      const { xml, included, skipped } = await withTimeout(buildFeed(db, channel, owners, feeRate), 30000, 'Merchant feed');
      console.info('Merchant feed', { channel, included, skipped });
      res.type('application/xml').send(xml);
    } catch (error) {
      console.error('Merchant feed unavailable', channel, error.code || error.name);
      res.sendStatus(503);
    }
  };
}

module.exports = { merchantFeed, offer };
