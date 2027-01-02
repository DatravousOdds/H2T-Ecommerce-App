// Checks the bulk upload line above the drafts on the account page: node scripts/checkBulkDrafts.cjs
// Firebase and the server are faked and every outside request is blocked, so no real data is touched.
// SHOTS=folder also saves pictures there.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const PUBLIC = path.join(__dirname, "../public");
const SITE = "http://account.test";
const names = fs.readFileSync(path.join(PUBLIC, "js/api/firebase-client.js"), "utf8").match(/export \{([^}]+)\}/)[1].split(",").map((name) => name.trim()).filter(Boolean);
const own = {
  onAuthStateChanged: "(auth, next) => { setTimeout(() => next(user)); return () => {}; }",
  onSnapshot: "(query, next) => { setTimeout(() => next(none)); return () => {}; }",
  getDoc: "async () => ({ exists: () => true, data: () => ({ firstName: 'Bob', lastName: 'Jones', username: 'bob' }) })",
  getDocs: "async () => none",
  Timestamp: "{ now: () => ({ toDate: () => new Date() }), fromDate: (date) => ({ toDate: () => date }) }",
};
const FIREBASE = `const user = { uid: "bob", email: "test@example.test", getIdToken: async () => "fresh", getIdTokenResult: async () => ({ claims: {} }) };
  const none = { docs: [], empty: true, size: 0, forEach() {} };
  export const app = {}, db = {}, auth = { currentUser: user }, persistenceReady = Promise.resolve();
  ${names.map((name) => `export const ${name} = ${own[name] ?? "() => ({})"};`).join("\n")}`;
const DRAFTS = "/profile?tab=selling&subtab=products&view=draft-products";

(async () => {
  const browser = await chromium.launch();
  // answer: what the server says to /api/bulk
  async function visit(answer, { address = DRAFTS, width = 1280 } = {}) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    let asked;
    await context.route("**/*", (route) => {
      const { origin, pathname } = new URL(route.request().url());
      if (origin !== SITE) return route.abort();
      if (pathname === "/api/bulk") {
        asked = route.request().headers().authorization;
        return answer ? route.fulfill(answer) : route.abort();
      }
      if (pathname === "/js/api/firebase-client.js") return route.fulfill({ contentType: "text/javascript", body: FIREBASE });
      const file = path.join(PUBLIC, pathname === "/profile" ? "account/profile.html" : pathname);
      if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, json: {} });
      return route.fulfill({ path: file });
    });
    const page = await context.newPage();
    await page.goto(SITE + address);
    await page.waitForLoadState("networkidle");
    assert.equal(asked, "Bearer fresh");
    return page;
  }
  const desk = (items, photos) => ({ json: { desk: { items: Array(items).fill({}), unsorted: Array(photos).fill({}), keptUntil: "January 26" } } });
  const text = async (page) => (await page.locator("#bulk-drafts").innerText()).split(/\n+/).map((one) => one.trim()).filter(Boolean);
  const link = (page) => page.locator("#bulk-drafts a").getAttribute("href");
  try {
    let page = await visit(desk(3, 2));
    assert.deepEqual(await text(page), ["3 items waiting in bulk upload", "Finish by January 26, or we'll delete them.", "Finish them"]);
    assert.equal(await link(page), "/seller#bulk-review");
    assert.deepEqual(await page.locator("#filter-menu .filter-btn.active").allInnerTexts(), ["Draft"]);
    assert.deepEqual(await page.locator('#filter-menu [aria-selected="true"]').allInnerTexts(), ["Draft"]);
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "drafts-line.png") });

    page = await visit(desk(1, 0), { width: 390 });
    assert.deepEqual(await text(page), ["1 item waiting in bulk upload", "Finish by January 26, or we'll delete it.", "Finish it"]);
    const box = await page.locator("#bulk-drafts").boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 390, "fits a phone");
    if (process.env.SHOTS) await page.locator("#bulk-drafts").scrollIntoViewIfNeeded().then(() => page.screenshot({ path: path.join(process.env.SHOTS, "phone-drafts-line.png") }));

    page = await visit(desk(0, 12));
    assert.equal((await text(page))[0], "12 photos waiting in bulk upload");
    assert.equal(await link(page), "/seller#bulk");
    console.log("PASS the line says what is waiting and until when, and links back to it");

    for (const [what, answer] of [["nothing waiting", desk(0, 0)], ["switched off", { json: { desk: null } }], ["not there", { status: 404, body: "<h1>Not here</h1>" }]]) {
      assert.equal(await (await visit(answer)).locator("#bulk-drafts").isVisible(), false, what);
    }
    for (const answer of [{ status: 500, json: {} }, null]) {
      assert.match((await text(await visit(answer)))[0], /couldn't check for bulk upload items/);
    }
    page = await visit(desk(1, 0), { address: "/profile?tab=selling&subtab=products&view=%22%5D" });
    assert.equal(await page.locator("#all-products").isVisible(), true, "a strange address opens the usual list");
    console.log("PASS hidden when there is nothing, and it says so when it can't tell");
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
