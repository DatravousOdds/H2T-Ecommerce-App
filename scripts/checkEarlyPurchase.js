// Self-check: node scripts/checkEarlyPurchase.js
// Runs server.js's own routes against a fake database and fake Stripe, to prove a
// drop can't be bought, offered on or listed for search engines before its date.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { isReleaseLive, NOT_RELEASED_MESSAGE } = require("../services/releaseDates");

const at = (moment) => ({ toDate: () => new Date(moment) });
const now = new Date("2027-01-09T08:00:00Z");
assert.equal(isReleaseLive({ listingType: "release", releaseDate: at("2027-01-09T08:00:01Z") }, now), false);
assert.equal(isReleaseLive({ listingType: "release", releaseDate: at("2027-01-09T08:00:00Z") }, now), true);
assert.equal(isReleaseLive({ listingType: "release" }, now), false);
assert.equal(isReleaseLive({ listingType: "standard" }, now), true);
assert.equal(isReleaseLive({}, now), true);

// The browser has its own copy of this rule; it must agree, and never throw on a missing date.
const browserRule = fs.readFileSync(path.join(__dirname, "../public/js/core/global.js"), "utf8").match(/const isReleaseLive = ([\s\S]*?\n});/)[1];
const isReleaseLiveInBrowser = new Function(`return ${browserRule}`)();
for (const listing of [{}, { listingType: "standard" }, { listingType: "release" },
  { listingType: "release", releaseDate: at(Date.now() - 60000) }, { listingType: "release", releaseDate: at(Date.now() + 60000) }]) {
  assert.equal(isReleaseLiveInBrowser(listing), isReleaseLive(listing));
}

const source = fs.readFileSync(path.join(__dirname, "../server.js"), "utf8");
// A route or function runs from its first line to the next line that closes it.
const block = (start, end) => {
  const from = source.indexOf(start);
  assert(from >= 0, `${start} not found in server.js`);
  return source.slice(from, source.indexOf(end, from) + end.length);
};

const base = { userId: "seller", status: "active", productName: "Jacket", listingPrice: 100, createdAt: at("2026-12-01") };
const listings = {
  upcoming: { ...base, listingType: "release", releaseDate: at(Date.now() + 60000) },
  out: { ...base, listingType: "release", releaseDate: at(Date.now() - 60000) },
  normal: { ...base, listingType: "standard" },
};
const snapshot = (id) => ({ id, exists: id in listings, data: () => listings[id], get: (field) => listings[id][field] });
let payments = 0;
let offers = 0;
let freed = [];
const query = { where: () => query, select: () => query, get: async () => ({ docs: Object.keys(listings).map(snapshot) }) };
const db = {
  collection: (name) => name === "listings" ? { ...query, doc: (id) => ({ get: async () => snapshot(id) }) } : { doc: (id) => ({ id }) },
  runTransaction: (run) => run({ get: async () => ({ exists: false }), set: () => { offers++; } }),
};
const routes = {};
const app = { post: (url, ...handlers) => { routes[url] = handlers.at(-1); }, get: (url, ...handlers) => { routes[url] = handlers.at(-1); } };
const scope = {
  canPurchase: require('../public/js/core/inventory.mjs').canPurchase,
  inventory: { reserve: async () => true, releaseOwn: async (_db, _stripe, listingId, buyerId) => { freed.push([listingId, buyerId]); } },
  app, db, isReleaseLive, NOT_RELEASED_MESSAGE, verifyAuth: null, stripeLive: false, staticPth: "/site", path,
  process: { env: { FIRESTORE_EMULATOR_HOST: "127.0.0.1:8181", STRIPE_PUBLISHABLE_KEY: "pk_test_x" } },
  console: { log() {}, error() {} },
  stripe: { paymentIntents: { create: async () => { payments++; return { client_secret: "s", livemode: false }; } } },
  isAuthenticationEligible: () => false,
  computePromoPricing: async () => ({ listingPrice: 100, marketplaceFee: 0, promoDiscountApplied: 0 }),
  listingPaymentMetadata: () => ({}),
  admin: { firestore: { FieldValue: { serverTimestamp: () => 0 } } },
  createNotification: async () => {},
  withTimeout: (promise) => promise,
  fs: { promises: { readFile: async () => "template" } },
  renderProductPage: () => "for sale",
  renderProductSitemap: (items) => items.map((item) => item.id).join(),
  sendNotFound: (res) => res.status(404),
};
const loadProductSitemap = new Function(...Object.keys(scope), [
  block('app.post("/create-checkout-session"', "\n})"),
  block('app.post("/order-summary"', "\n})"),
  block('app.post("/api/products/:id/offer"', "\n});"),
  block('app.get("/shop/product.html"', "\n});"),
  block("async function loadProductSitemap", "\n}"),
  "return loadProductSitemap;",
].join("\n"))(...Object.values(scope));

async function call(url, req) {
  const res = { code: 200, headers: {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; },
    set(name, value) { this.headers[name] = value; return this; }, type() { return this; }, send(body) { this.body = body; }, sendFile(file) { this.file = file; } };
  await routes[url]({ token: { uid: "buyer" }, body: {}, params: {}, query: {}, ...req }, res);
  return res;
}

// The listing form's date rule: a new date must be after today, but a drop that is out keeps its own.
const dateRule = fs.readFileSync(path.join(__dirname, "../public/js/pages/seller.js"), "utf8").match(/function releaseDateError\(\) \{[\s\S]*?\n\}/)[0];
const releaseDateError = (value, saved = "") => new Function("currentUser", "productListingType", "productReleaseDate", "previousReleaseDay", "pacificDay",
  `${dateRule}; return releaseDateError();`)({ isAdmin: true }, { value: "release" }, { value }, saved, () => "2026-12-26");
assert.equal(releaseDateError(""), "Please pick a release date");
assert.equal(releaseDateError("2026-12-26"), "Release date must be in the future");
assert.equal(releaseDateError("2026-12-27"), "");
assert.equal(releaseDateError("2026-12-01", "2026-12-01"), "");
assert.equal(releaseDateError("2026-12-02", "2026-12-01"), "Release date must be in the future");

(async () => {
  for (const [id, allowed] of [["upcoming", false], ["out", true], ["normal", true]]) {
    const code = allowed ? 200 : 403;
    payments = offers = 0;
    freed = [];
    // The sent type and date are a shopper's lie; only the database counts.
    const pay = await call("/create-checkout-session", { body: { priceData: [{ listingId: id, listingType: "standard", releaseDate: 0 }] } });
    assert.equal(pay.code, code, `payment for ${id}`);
    assert.equal(payments, allowed ? 1 : 0);
    const summary = await call("/order-summary", { body: { listingId: id } });
    assert.deepEqual(freed, [[id, "buyer"], [id, "buyer"]], "both checkout steps free the buyer's own old hold");
    assert.equal(summary.code, code, `summary for ${id}`);
    const offer = await call("/api/products/:id/offer", { params: { id }, body: { offerAmount: 50 } });
    assert.equal(offer.code, code, `offer on ${id}`);
    assert.equal(offers, allowed ? 1 : 0);
    if (!allowed) assert.deepEqual([pay.body.error, summary.body.message, offer.body.message], Array(3).fill(NOT_RELEASED_MESSAGE));
    const page = await call("/shop/product.html", { query: { id } });
    assert.equal(page.headers["X-Robots-Tag"], allowed ? undefined : "noindex");
    assert.equal(page.body, allowed ? "for sale" : undefined);
  }
  assert.equal(await loadProductSitemap(), "out,normal");
  console.log("early purchase checks passed");
})().catch((error) => { console.error(error); process.exitCode = 1; });
