"use strict";

// Unpublished brands must leave the home page feed and /brands right away.
// Runs the real routes against a fake database: node scripts/checkBrandUnpublish.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { getBrandAction, planBrandAction } = require("../services/brandReview");

const source = fs.readFileSync(path.join(__dirname, "../server.js"), "utf8");
function slice(from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `server.js must contain: ${from}`);
  return source.slice(start, end);
}

const brand = { brandName: "Test", status: "published" };
let holdQuery = null; // set to a promise to keep a database read in flight
const brandDoc = () => {
  const data = { ...brand };
  return { id: "owner", exists: true, data: () => data };
};
const publishedBrands = {
  get: async () => {
    const docs = brand.status === "published" ? [brandDoc()] : [];
    await holdQuery;
    return { docs, empty: docs.length === 0 };
  },
};
const noListings = { where: () => noListings, select: () => noListings, get: async () => ({ docs: [] }) };

const routes = {};
const addRoute = (route, ...handlers) => { routes[route] = handlers.at(-1); };
vm.runInNewContext([
  slice("const BRAND_NEW_BADGE_MS", "// Submit a new application, or reapply"),
  slice("app.post('/api/admin/brand-applications/:uid/decision'", "app.get('/carriers'"),
  slice("const SHOP_PAGE_LISTINGS", "// mens page route"),
  'app.get("/brands", shopPage("brands"));',
].join("\n"), {
  app: { get: addRoute, post: addRoute },
  verifyAuth: null, getBrandAction, planBrandAction, console, path, staticPth: "",
  fs: { promises: { readFile: async () => "" } },
  withTimeout: (promise) => promise,
  renderBrands: async (_template, _names, published) => `brands:${published.map(({ name }) => name)}`,
  admin: { firestore: { Timestamp: { now: () => ({ toDate: () => new Date() }) } } },
  db: {
    collection: (name) => name === "upcomingBrands"
      ? { where: () => publishedBrands, doc: () => ({}) }
      : name === "listings" ? noListings : { doc: () => ({}) },
    getAll: async () => [],
    runTransaction: (fn) => fn({ get: async () => brandDoc(), update: (_ref, update) => Object.assign(brand, update) }),
  },
});

async function call(route, req = {}) {
  const out = { headers: {}, status: 200 };
  const res = {
    set: (name, value) => { out.headers[name] = value; return res; },
    status: (code) => { out.status = code; return res; },
    type: () => res,
    json: (body) => { out.body = body; },
    send: (body) => { out.body = body; },
    sendFile: () => { out.body = "template"; },
  };
  await routes[route]({ query: {}, params: { uid: "owner" }, token: { admin: true, uid: "admin" }, ...req }, res);
  return out;
}
const feedNames = async () => (await call("/api/upcoming-brands")).body.brands.map(({ name }) => name).join();
const brandsPage = async () => (await call("/brands")).body;
async function decide(decision) {
  const { status } = await call("/api/admin/brand-applications/:uid/decision", { body: { decision } });
  assert.equal(status, 200, decision);
}

const checks = {
  "Cloudflare and browsers don't keep the feed": async () =>
    assert.equal((await call("/api/upcoming-brands")).headers["Cache-Control"], "no-store"),
  "Cloudflare and browsers recheck /brands": async () =>
    assert.equal((await call("/brands")).headers["Cache-Control"], "no-cache"),
  "unpublish and republish show right away": async () => {
    assert.deepEqual([await feedNames(), await brandsPage()], ["Test", "brands:Test"]);
    await decide("unpublish");
    assert.deepEqual([await feedNames(), await brandsPage()], ["", "brands:"]);
    await decide("republish");
    assert.deepEqual([await feedNames(), await brandsPage()], ["Test", "brands:Test"]);
  },
  "a load already running can't bring the brand back": async () => {
    await decide("unpublish");
    await decide("republish"); // empties the saved copies while the brand is live
    let release;
    holdQuery = new Promise((resolve) => { release = resolve; });
    const early = [feedNames(), brandsPage()];
    await new Promise(setImmediate);
    await decide("unpublish");
    release();
    await Promise.all(early);
    holdQuery = null;
    assert.deepEqual([await feedNames(), await brandsPage()], ["", "brands:"]);
  },
};

(async () => {
  for (const [name, check] of Object.entries(checks)) {
    Object.assign(brand, { status: "published" });
    try {
      await check();
      console.log(`ok   ${name}`);
    } catch (error) {
      console.log(`FAIL ${name}: ${error.message.split("\n")[0]}`);
      process.exitCode = 1;
    }
  }
})();
