// Browser check for the admin Delivery Confirmation page:
//   node scripts/checkDeliveryReview.js
// Runs in your installed Chrome and in Safari's engine (npx playwright install webkit).
// Firebase and the server are faked and every outside request is blocked, so no real
// order is approved and no seller is paid. SHOTS=<folder> also saves screenshots.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { chromium, webkit } = require("playwright");

const PUBLIC = path.join(__dirname, "../public");
const SITE = "http://admin.test";
const COMPUTER = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };
const DAY_MS = 24 * 60 * 60 * 1000;

const daysAgo = (days) => Date.now() - days * DAY_MS - 60000;
const photos = (count) => Array.from({ length: count }, (_, i) => `/images/default-avatar.svg?photo=${i + 1}`);
const PAID = { json: { success: true, payout: { status: "transferred" } } };
// In the order the server returns them, which isn't by date.
const ORDERS = [
  { orderId: "orderBbbb2222bbbb", itemName: "Graphic hoodie", buyerId: "u2", buyerEmail: "buyer2@example.test", rating: 4, comment: "Arrived early.\nFits well.", photoUrls: photos(3), trackingNumber: "1Z 999/AA", shippingCarrier: "ups_walleted", submittedAt: daysAgo(1) },
  { orderId: "orderAaaa1111aaaa", itemName: "Leather belt", buyerId: "u1", buyerEmail: "buyer1@example.test", rating: 5, comment: "", photoUrls: photos(2), trackingNumber: "9400&x", shippingCarrier: "usps", submittedAt: daysAgo(3) },
  { orderId: "orderCccc3333cccc", itemName: `<img src=x onerror="window.hacked=1">`, buyerId: "u3", buyerEmail: `"><b>x</b>`, rating: 3, comment: `<b>bold</b><img src=x onerror="window.hacked=1">`, photoUrls: [`x" onerror="window.hacked=1`], trackingNumber: `"><b>t</b>`, shippingCarrier: "some_other_carrier", submittedAt: daysAgo(0) },
];
// Reported problems, listed above the confirmations.
const DISPUTES = [
  { orderId: "orderEeee5555eeee", itemName: "Retro runners", buyerId: "u5", buyerEmail: "buyer5@example.test", saleAmount: "165.00", comment: "Wrong size sent.", photoUrls: photos(2), trackingNumber: "7749", shippingCarrier: "fedex", submittedAt: daysAgo(1) },
  { orderId: "orderDddd4444dddd", itemName: "Varsity jacket", buyerId: "u4", buyerEmail: "buyer4@example.test", saleAmount: "240.00", comment: "Tear under the left arm.", photoUrls: photos(3), trackingNumber: null, shippingCarrier: null, submittedAt: daysAgo(2) },
];
// Failed payouts, listed between the problems and the confirmations.
const FAILED = [
  { orderId: "orderGggg7777gggg", itemName: "Cargo pants", buyerId: "u7", sellerId: "s7", amount: "88.20", payoutHoldReason: "connect_account_not_ready", lastError: null, attemptedAt: daysAgo(4) },
  { orderId: "orderHhhh8888hhhh", itemName: "Wool cap", buyerId: "u8", sellerId: "s8", amount: "30.00", payoutHoldReason: "stripe_error", lastError: "Your account cannot currently make transfers.", attemptedAt: daysAgo(5) },
];
// Shipped orders, listed last.
const TRANSIT = [
  { orderId: "orderKkkk1212kkkk", itemName: "Puffer vest", buyerId: "u10", buyerEmail: "buyer10@example.test", trackingNumber: "7712", shippingCarrier: "fedex", trackingStatusCode: "OD", trackingStatusDescription: "Out for delivery", shippedAt: daysAgo(3), trackingUpdatedAt: daysAgo(0) },
  { orderId: "orderJjjj1010jjjj", itemName: "Wool scarf", buyerId: "u9", buyerEmail: "buyer9@example.test", trackingNumber: "9400 55", shippingCarrier: "stamps_com", trackingStatusCode: null, trackingStatusDescription: null, shippedAt: daysAgo(6), trackingUpdatedAt: null },
];
const ALL_ROWS = ["#4444dddd", "#5555eeee", "#8888hhhh", "#7777gggg", "#1111aaaa", "#2222bbbb", "#3333cccc", "#1010jjjj", "#1212kkkk"];
const without = (...ids) => ALL_ROWS.filter((row) => !ids.includes(row));

const exported = fs.readFileSync(path.join(PUBLIC, "js/api/firebase-client.js"), "utf8")
  .match(/export \{([^}]+)\}/)[1].split(",").map((name) => name.trim()).filter(Boolean);
const fakeFirebase = (person, isAdmin) => {
  const own = {
    onAuthStateChanged: "(auth, next) => { setTimeout(() => next(user)); return () => {}; }",
    onSnapshot: "(query, next) => { setTimeout(() => next(none)); return () => {}; }",
    getDoc: "async () => ({ exists: () => !!person, data: () => person })",
    getDocs: "async () => none",
  };
  return `const person = ${JSON.stringify(person)};
    const user = person && { uid: person.uid, email: "test@example.test", getIdToken: async () => "x", getIdTokenResult: async () => ({ claims: { admin: ${isAdmin} } }) };
    const none = { docs: [], empty: true, size: 0, forEach() {} };
    export const app = {}, db = {}, auth = { currentUser: user };
    export const persistenceReady = Promise.resolve();
    ${exported.map((name) => `export const ${name} = ${own[name] ?? "() => ({})"};`).join("\n")}`;
};

// server.decide(id) can be swapped per check to refuse, stall or (null) drop the reply.
// A reply with keep: true leaves the order in its list, like a retry that failed again.
// server.down holds list addresses that answer with an error.
async function open(browser, { viewport = COMPUTER, person = { uid: "boss", username: "boss" }, isAdmin = true, orders = ORDERS, disputes = DISPUTES, failed = FAILED, transit = TRANSIT, hash = "" } = {}) {
  // Copies, so a check that changes an order can't leak into the next one.
  const lists = structuredClone({ "/api/admin/delivery-confirmations": orders, "/api/admin/disputes": disputes, "/api/admin/failed-payouts": failed, "/api/admin/in-transit-orders": transit });
  const server = { lists, sent: [], down: new Set(), decide: async () => PAID };
  server.drop = (id) => { for (const url in lists) lists[url] = lists[url].filter((order) => order.orderId !== id); };
  // Like the real server: an approval whose payout fails comes back as a failed payout, same order number.
  server.moveToFailed = (id, payoutHoldReason) => {
    const order = Object.values(lists).flat().find((item) => item.orderId === id);
    server.drop(id);
    lists["/api/admin/failed-payouts"].push({ orderId: id, itemName: order.itemName, buyerId: order.buyerId, sellerId: "s1", amount: "50.00", payoutHoldReason, lastError: null, attemptedAt: Date.now() });
  };
  const dialogs = [];
  const context = await browser.newContext({ viewport });
  context.setDefaultTimeout(15000);
  await context.route("**/*", async (route) => {
    const request = route.request();
    const { origin, pathname } = new URL(request.url());
    if (origin !== SITE) return route.abort();
    if (pathname === "/js/api/firebase-client.js") return route.fulfill({ contentType: "text/javascript", body: fakeFirebase(person, isAdmin) });
    if (lists[pathname]) {
      const status = server.down.has(pathname) ? 500 : 200;
      return route.fulfill({ status, json: { success: true, items: lists[pathname], message: "List is down" } });
    }
    const decision = pathname.match(/^\/api\/orders\/([^/]+)\/(delivery-confirmation\/approve|dispute\/uphold|dispute\/reject|payout\/retry)$/)
      || pathname.match(/^\/api\/admin\/orders\/([^/]+)\/(mark-delivered)$/);
    if (decision && request.method() === "POST") {
      const [, id, action] = decision;
      server.sent.push({ id, action: action.split("/").pop(), body: request.postDataJSON() });
      const answer = await server.decide(id);
      if (!answer) return route.abort("connectionreset");
      const { keep, ...reply } = answer;
      const payout = reply.json?.payout;
      if (!reply.status && !keep) payout?.status === "failed" ? server.moveToFailed(id, payout.payoutHoldReason) : server.drop(id);
      return route.fulfill(reply);
    }
    const file = path.join(PUBLIC, pathname);
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, json: {} });
    return route.fulfill({ path: file });
  });
  const page = await context.newPage();
  page.answer = true; // what to click on "are you sure?" boxes
  page.on("dialog", (dialog) => { dialogs.push(dialog.message()); return page.answer ? dialog.accept() : dialog.dismiss(); });
  await page.goto(`${SITE}/admin/delivery-confirmation-review.html${hash}`);
  return { page, server, dialogs };
}

const rows = (page) => page.$$eval("#review-rows tr:not([hidden]) .review-num:first-child", (els) => els.map((el) => el.textContent).filter((text) => text.startsWith("#")));
// Attached, not visible: with a filter on, the first row can be hidden.
const loaded = (page) => page.waitForSelector("#review-rows tr", { state: "attached" });
// Rows are keyed "kind:orderId", so find the button by the order number at the end.
const openOrder = async (page, id) => { await page.click(`[data-open-item$=":${id}"]`); await page.waitForSelector("#review-panel[open]"); };
const panelOpen = (page) => page.$eval("#review-panel", (el) => el.open);
const panelClosed = (page) => page.waitForFunction(() => !document.querySelector("#review-panel").open);
// Waits for something outside the page (a dialog, a request), with a limit so a broken page can't hang the run.
const until = async (page, isTrue) => {
  for (let waited = 0; !isTrue(); waited += 50) {
    assert.ok(waited < 10000, `gave up waiting for ${isTrue}`);
    await page.waitForTimeout(50);
  }
};
const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`) }); };

const checks = {
  async "lists problems, failed payouts, confirmations, then in transit, longest wait first, with matching tiles"(browser) {
    const { page } = await open(browser);
    await loaded(page);
    assert.deepStrictEqual(await rows(page), ALL_ROWS);
    assert.strictEqual(await page.textContent('[data-stat="dispute"]'), "2");
    assert.strictEqual(await page.textContent('[data-stat="failed"]'), "2");
    assert.strictEqual(await page.textContent('[data-stat="confirmation"]'), "3");
    assert.strictEqual(await page.textContent('[data-stat="transit"]'), "2");
    const text = (n) => page.textContent(`#review-rows tr:nth-child(${n})`);
    assert.match(await text(1), /Reported [A-Z][a-z]{2} \d+, \d{4}[\s\S]*buyer4@example\.test[\s\S]*\$240\.00\s+Sale price\s+Problem reported/);
    assert.match(await text(3), /Last tried [\s\S]*Wool cap\s+\$30\.00\s+Payout\s+Payout failed/);
    assert.match(await text(5), /Confirmed [\s\S]*buyer1@example\.test[\s\S]*5 out of 5\s+Buyer's rating\s+Ready to approve/);
    assert.match(await text(8), /Shipped [\s\S]*buyer9@example\.test[\s\S]*No updates yet\s+Carrier status\s+In transit/);
    assert.match(await text(9), /Out for delivery\s+Updated [A-Z][a-z]{2} \d+\s+In transit/);
    await shot(page, `delivery-queue-${browser.browserType().name()}`);
  },

  async "buyer and seller text can't run as code"(browser) {
    const bad = `<img src=x onerror="window.hacked=1">`;
    const disputes = [{ ...DISPUTES[0], orderId: "orderFfff6666ffff", itemName: bad, buyerEmail: `"><b>x</b>`, saleAmount: `"><b>x</b>`, comment: bad, photoUrls: [`x" onerror="window.hacked=1`] }];
    const failed = [{ ...FAILED[0], orderId: "orderIiii9999iiii", itemName: bad, amount: `"><b>x</b>`, payoutHoldReason: "<b>x</b>", lastError: bad }];
    const transit = [{ ...TRANSIT[0], orderId: "orderLlll1313llll", itemName: bad, buyerEmail: `"><b>x</b>`, trackingStatusDescription: bad, trackingNumber: `"><b>t</b>` }];
    const { page } = await open(browser, { disputes, failed, transit });
    await loaded(page);
    for (const id of ["orderCccc3333cccc", "orderFfff6666ffff", "orderIiii9999iiii", "orderLlll1313llll"]) {
      await openOrder(page, id);
      await page.waitForTimeout(300);
      assert.strictEqual(await page.evaluate(() => window.hacked), undefined);
      assert.strictEqual(await page.$("#review-panel b"), null);
      assert.match(await page.textContent(".review-panel-head"), /<img src=x onerror/);
      await page.keyboard.press("Escape");
    }
    await openOrder(page, "orderCccc3333cccc");
    assert.match(await page.textContent(".review-panel-details"), /"><b>t<\/b>/, "unknown carrier shows the number as text");
    assert.strictEqual(await page.$(".review-panel-details a"), null);
  },

  async "search and the status filter narrow the list"(browser) {
    const { page } = await open(browser);
    await loaded(page);
    await page.fill("#review-search", "BUYER2");
    assert.deepStrictEqual(await rows(page), ["#2222bbbb"]);
    await page.fill("#review-search", "#4444dddd");
    assert.deepStrictEqual(await rows(page), ["#4444dddd"]);
    await page.fill("#review-search", "");
    await page.selectOption("#review-status-filter", "dispute");
    assert.deepStrictEqual(await rows(page), ["#4444dddd", "#5555eeee"]);
    await page.selectOption("#review-status-filter", "failed");
    assert.deepStrictEqual(await rows(page), ["#8888hhhh", "#7777gggg"]);
    await page.selectOption("#review-status-filter", "transit");
    assert.deepStrictEqual(await rows(page), ["#1010jjjj", "#1212kkkk"]);
    await page.fill("#review-search", "belt");
    assert.deepStrictEqual(await rows(page), []);
    assert.ok(await page.isVisible("#review-no-match"));
    await page.fill("#review-search", "");
    await page.selectOption("#review-status-filter", "confirmation");
    assert.deepStrictEqual(await rows(page), ["#1111aaaa", "#2222bbbb", "#3333cccc"]);
    await page.fill("#review-search", "belt");
    assert.deepStrictEqual(await rows(page), ["#1111aaaa"], "search and filter work together");
  },

  async "a dashboard link opens the page filtered to its list"(browser) {
    const { page } = await open(browser, { hash: "#failed" });
    await loaded(page);
    assert.deepStrictEqual(await rows(page), ["#8888hhhh", "#7777gggg"]);
    assert.strictEqual(await page.inputValue("#review-status-filter"), "failed");
    // The admin dashboard's links must name a real filter, or they land on the whole queue.
    const links = [...fs.readFileSync(path.join(PUBLIC, "js/pages/profile/admin/admin.js"), "utf8").matchAll(/\$\{reviewPage\}#([\w-]+)/g)].map((match) => match[1]);
    assert.deepStrictEqual(links.sort(), ["dispute", "failed", "transit"]);

    const unknown = await open(browser, { hash: "#bogus" });
    await loaded(unknown.page);
    assert.deepStrictEqual(await rows(unknown.page), ALL_ROWS, "an unknown link shows everything");
    assert.strictEqual(await unknown.page.inputValue("#review-status-filter"), "");
  },

  async "the panel shows the rating, the buyer's words and a working tracking link"(browser) {
    // Self-ship sellers type the carrier themselves.
    const typed = [
      { ...ORDERS[1], orderId: "orderMmmm1414mmmm", shippingCarrier: "constructor" },
      { ...ORDERS[1], orderId: "orderNnnn1515nnnn", shippingCarrier: " USPS " },
    ];
    const { page } = await open(browser, { orders: [...ORDERS, ...typed] });
    await loaded(page);
    await openOrder(page, "orderBbbb2222bbbb");
    await shot(page, `delivery-panel-${browser.browserType().name()}`);
    assert.match(await page.textContent(".review-panel-section"), /4 out of 5/);
    assert.strictEqual(await page.$eval(".review-quote", (el) => el.innerText), "Arrived early.\nFits well.", "keeps the buyer's line break");
    const link = await page.$eval(".review-panel-details a", (a) => ({ href: a.href, target: a.target, rel: a.rel, text: a.textContent }));
    assert.deepStrictEqual(link, { href: "https://www.ups.com/track?tracknum=1Z%20999%2FAA", target: "_blank", rel: "noopener noreferrer", text: "Check tracking" });
    assert.match(await page.textContent(".review-panel-details"), /CarrierUPS/);
    await page.keyboard.press("Escape");

    await openOrder(page, "orderAaaa1111aaaa");
    assert.strictEqual(await page.$eval(".review-panel-details a", (a) => a.href), "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400%26x");
    assert.strictEqual(await page.$(".review-quote"), null, "no comment, no empty quote box");
    await page.keyboard.press("Escape");

    await openOrder(page, "orderMmmm1414mmmm");
    assert.match(await page.textContent(".review-panel-details"), /Carrierconstructor\s*Tracking9400&x/, "an odd carrier name is just text");
    await page.keyboard.press("Escape");
    await openOrder(page, "orderNnnn1515nnnn");
    assert.strictEqual(await page.$eval(".review-panel-details a", (a) => a.href), "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400%26x", "typed USPS still links");
    assert.match(await page.textContent(".review-panel-details"), /CarrierUSPS/);
  },

  async "approve asks first, sends once, closes the panel and removes the order"(browser) {
    const { page, server, dialogs } = await open(browser);
    let finish;
    server.decide = () => new Promise((done) => { finish = () => done(PAID); });
    await loaded(page);
    await openOrder(page, "orderAaaa1111aaaa");
    page.answer = false;
    await page.click('[data-action="approve"]');
    assert.match(dialogs[0], /Approve #1111aaaa\? This releases the seller's payout and can't be undone/);
    assert.deepStrictEqual(server.sent, [], "saying no pays nobody");
    page.answer = true;
    await page.click('[data-action="approve"]');
    assert.ok(await page.isDisabled('[data-action="approve"]'), "button locks while sending");
    await page.click(".review-panel-close");
    await openOrder(page, "orderAaaa1111aaaa");
    assert.ok(await page.isDisabled('[data-action="approve"]'), "still locked after reopening");
    await until(page, () => finish);
    finish();
    await panelClosed(page);
    assert.deepStrictEqual(server.sent, [{ id: "orderAaaa1111aaaa", action: "approve", body: null }]);
    assert.deepStrictEqual(await rows(page), without("#1111aaaa"));
    assert.strictEqual(await page.textContent('[data-stat="confirmation"]'), "2");
    assert.strictEqual(dialogs.length, 2, "one question per click, no warning");
    assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.openItem), "confirmation:orderBbbb2222bbbb", "focus moves to the next order");
  },

  async "a payout that didn't go through says why in plain words"(browser) {
    const { page, server, dialogs } = await open(browser, { disputes: [], failed: [], transit: [] });
    await loaded(page);
    server.decide = async () => ({ json: { success: true, payout: { status: "failed", payoutHoldReason: "connect_account_not_ready" } } });
    await openOrder(page, "orderAaaa1111aaaa");
    await page.click('[data-action="approve"]');
    await panelClosed(page);
    assert.strictEqual(dialogs[1], "#1111aaaa is approved, but the payout didn't go through: the seller hasn't finished setting up payouts. It's saved as a failed payout you can retry.");
    assert.deepStrictEqual(await rows(page), ["#1111aaaa", "#2222bbbb", "#3333cccc"], "approved, so it moves up to the failed payouts");
    assert.strictEqual(await page.textContent('[data-stat="failed"]'), "1");
    assert.strictEqual(await page.textContent('[data-stat="confirmation"]'), "2");

    server.decide = async () => ({ json: { success: true, payout: { status: "failed", payoutHoldReason: "brand_new_code" } } });
    await openOrder(page, "orderBbbb2222bbbb");
    await page.click('[data-action="approve"]');
    await panelClosed(page);
    assert.match(dialogs[3], /didn't go through: brand_new_code\./, "an unknown reason still shows");

    // The seller's balance owed covered it: nothing sent, but nothing failed either.
    server.decide = async () => ({ json: { success: true, payout: { status: "absorbed_by_debt" } } });
    await openOrder(page, "orderCccc3333cccc");
    await page.click('[data-action="approve"]');
    await panelClosed(page);
    assert.strictEqual(dialogs.length, 5, "no warning when the balance owed covered it");
    assert.deepStrictEqual(await rows(page), ["#1111aaaa", "#2222bbbb"]);
  },

  async "refund asks first, checks the return shipping cost and sends it"(browser) {
    const { page, server, dialogs } = await open(browser);
    await loaded(page);
    await openOrder(page, "orderDddd4444dddd");
    await shot(page, `delivery-dispute-panel-${browser.browserType().name()}`);
    assert.match(await page.textContent(".review-panel-details"), /Sale price\$240\.00[\s\S]*Tracking--/);

    // A typed cost belongs to its own order and survives closing the panel.
    await page.fill("#return-shipping-input", "12.5");
    await page.keyboard.press("Escape");
    await openOrder(page, "orderEeee5555eeee");
    assert.strictEqual(await page.inputValue("#return-shipping-input"), "");
    await page.keyboard.press("Escape");
    await openOrder(page, "orderDddd4444dddd");
    assert.strictEqual(await page.inputValue("#return-shipping-input"), "12.5");

    page.answer = false;
    await page.click('[data-action="refund-buyer"]');
    assert.strictEqual(dialogs[0], "Refund the buyer's full payment for #4444dddd, and charge the seller $12.50 for return shipping? This can't be undone.");
    for (const typo of ["abc", "-5", "12.555", "1,200"]) {
      await page.fill("#return-shipping-input", typo);
      await page.click('[data-action="refund-buyer"]');
      assert.match(dialogs.at(-1), /Enter the return shipping cost in dollars/, `${typo} is refused`);
    }
    // More than the item sold for is almost always a typo, like 24001 for 240.01.
    await page.fill("#return-shipping-input", "240.01");
    await page.click('[data-action="refund-buyer"]');
    assert.strictEqual(dialogs.at(-1), "The return shipping cost can't be more than the sale price ($240.00). Check for a typo.");
    assert.deepStrictEqual(server.sent, [], "nothing sent yet");

    page.answer = true;
    await page.fill("#return-shipping-input", "$7.25");
    await page.click('[data-action="refund-buyer"]');
    await panelClosed(page);
    assert.deepStrictEqual(server.sent, [{ id: "orderDddd4444dddd", action: "uphold", body: { returnShippingCost: 7.25 } }]);
    assert.strictEqual(await page.textContent('[data-stat="dispute"]'), "1");

    // Left empty: no return shipping, so the seller isn't charged.
    await openOrder(page, "orderEeee5555eeee");
    await page.click('[data-action="refund-buyer"]');
    await panelClosed(page);
    assert.strictEqual(dialogs.at(-1), "Refund the buyer's full payment for #5555eeee? This can't be undone.");
    assert.deepStrictEqual(server.sent[1], { id: "orderEeee5555eeee", action: "uphold", body: { returnShippingCost: 0 } });
    assert.deepStrictEqual(await rows(page), without("#4444dddd", "#5555eeee"));
  },

  async "pay seller asks first and warns if the payout didn't go through"(browser) {
    const { page, server, dialogs } = await open(browser);
    await loaded(page);
    await openOrder(page, "orderDddd4444dddd");
    page.answer = false;
    await page.click('[data-action="pay-seller"]');
    assert.strictEqual(dialogs[0], "Pay the seller for #4444dddd? This closes the buyer's report, releases the seller's payout and can't be undone.");
    assert.deepStrictEqual(server.sent, []);

    page.answer = true;
    server.decide = async () => ({ json: { success: true, payout: { status: "failed", payoutHoldReason: "funds_pending" } } });
    await page.click('[data-action="pay-seller"]');
    await panelClosed(page);
    assert.deepStrictEqual(server.sent, [{ id: "orderDddd4444dddd", action: "reject", body: null }]);
    assert.match(dialogs[2], /#4444dddd is approved, but the payout didn't go through: the money from this sale isn't available in Stripe yet\./);
    assert.deepStrictEqual(await rows(page), ["#5555eeee", "#8888hhhh", "#7777gggg", "#4444dddd", "#1111aaaa", "#2222bbbb", "#3333cccc", "#1010jjjj", "#1212kkkk"], "now a failed payout");
  },

  async "a failed payout says why and retries after a yes"(browser) {
    const { page, server, dialogs } = await open(browser);
    await loaded(page);
    await openOrder(page, "orderHhhh8888hhhh");
    await shot(page, `delivery-failed-panel-${browser.browserType().name()}`);
    assert.strictEqual(await page.textContent(".review-quote"), "Stripe returned an error.");
    assert.strictEqual(await page.textContent(".review-quote + .review-meta"), "Stripe said: Your account cannot currently make transfers.");
    assert.match(await page.textContent(".review-panel-details"), /Amount\$30\.00\s*OrderorderHhhh8888hhhh/);
    await page.keyboard.press("Escape");

    await openOrder(page, "orderGggg7777gggg");
    assert.strictEqual(await page.textContent(".review-quote"), "The seller hasn't finished setting up payouts.");
    assert.strictEqual(await page.$(".review-quote + .review-meta"), null, "no Stripe message, no empty line");
    page.answer = false;
    await page.click('[data-action="retry"]');
    assert.strictEqual(dialogs[0], "Retry the payout for #7777gggg? If it goes through, the seller is paid $88.20.");
    assert.deepStrictEqual(server.sent, [], "saying no retries nothing");
    page.answer = true;
    await page.click('[data-action="retry"]');
    await panelClosed(page);
    assert.deepStrictEqual(server.sent, [{ id: "orderGggg7777gggg", action: "retry", body: null }]);
    assert.strictEqual(dialogs.length, 2, "paid, so no warning");
    assert.strictEqual(await page.textContent('[data-stat="failed"]'), "1");
    assert.deepStrictEqual(await rows(page), without("#7777gggg"));
  },

  async "a retry that fails again stays in the list with the new reason"(browser) {
    const { page, server, dialogs } = await open(browser);
    server.decide = async (id) => {
      const payout = server.lists["/api/admin/failed-payouts"].find((item) => item.orderId === id);
      Object.assign(payout, { payoutHoldReason: "insufficient_balance", lastError: null });
      return { keep: true, json: { success: true, payout: { status: "failed", payoutHoldReason: "insufficient_balance" } } };
    };
    await loaded(page);
    await openOrder(page, "orderHhhh8888hhhh");
    await page.click('[data-action="retry"]');
    await page.waitForFunction(() => /too low/.test(document.querySelector(".review-quote").textContent));
    assert.strictEqual(dialogs[1], "#8888hhhh's payout still didn't go through: Hexxo's Stripe balance is too low right now.");
    assert.ok(await panelOpen(page), "panel stays open on the same payout");
    assert.ok(!(await page.isDisabled('[data-action="retry"]')), "can retry again later");
    assert.deepStrictEqual(await rows(page), ALL_ROWS);
  },

  async "in transit shows the carrier's status and marks delivered after a yes"(browser) {
    const { page, server, dialogs } = await open(browser);
    await loaded(page);
    await openOrder(page, "orderKkkk1212kkkk");
    await shot(page, `delivery-transit-panel-${browser.browserType().name()}`);
    assert.strictEqual(await page.textContent(".review-panel-section h3"), "Shipping");
    assert.match(await page.textContent(".review-panel-details"), /Carrier statusOut for deliveryLast update[A-Z][a-z]{2} \d+, \d{4}CarrierFedExTrackingCheck tracking/);
    assert.strictEqual(await page.$eval(".review-panel-details a", (a) => a.href), "https://www.fedex.com/fedextrack/?trknbr=7712");
    await page.keyboard.press("Escape");

    await page.selectOption("#review-status-filter", "transit");
    await openOrder(page, "orderJjjj1010jjjj");
    assert.match(await page.textContent(".review-panel-details"), /Carrier statusNo updates yetLast update--CarrierUSPS/);
    page.answer = false;
    await page.click('[data-action="mark-delivered"]');
    assert.strictEqual(dialogs[0], "Mark #1010jjjj delivered? Only do this after the carrier's tracking page shows it was delivered. The buyer then has 3 days to confirm.");
    assert.deepStrictEqual(server.sent, [], "saying no changes nothing");
    page.answer = true;
    await page.click('[data-action="mark-delivered"]');
    await panelClosed(page);
    assert.deepStrictEqual(server.sent, [{ id: "orderJjjj1010jjjj", action: "mark-delivered", body: null }]);
    assert.strictEqual(dialogs.length, 2, "no warning after it works");
    assert.strictEqual(await page.textContent('[data-stat="transit"]'), "1");
    assert.deepStrictEqual(await rows(page), ["#1212kkkk"], "the filter stays on after the list reloads");
    await page.selectOption("#review-status-filter", "");
    assert.deepStrictEqual(await rows(page), without("#1010jjjj"));

    // The carrier's scan got there first: the server says so and it just leaves the list.
    server.decide = async () => ({ json: { success: true, alreadyDelivered: true } });
    await openOrder(page, "orderKkkk1212kkkk");
    await page.click('[data-action="mark-delivered"]');
    await panelClosed(page);
    assert.strictEqual(dialogs.length, 3, "only the question, no error");
    assert.deepStrictEqual(await rows(page), without("#1010jjjj", "#1212kkkk"));
  },

  async "a refused or already decided order says so"(browser) {
    const { page, server, dialogs } = await open(browser, { disputes: [], failed: [], transit: [] });
    await loaded(page);
    server.decide = async () => ({ status: 500, json: { message: "Stripe is down" } });
    await openOrder(page, "orderAaaa1111aaaa");
    await page.click('[data-action="approve"]');
    await page.waitForFunction(() => !document.querySelector('[data-action="approve"]').disabled);
    assert.strictEqual(dialogs[1], "Action failed for #1111aaaa: Stripe is down");
    assert.ok(await panelOpen(page), "panel stays open to try again");

    // Another admin approved it first: the server refuses and the refresh drops it.
    server.decide = async (id) => {
      server.drop(id);
      return { status: 409, json: { message: 'Cannot approve from status "approved"' } };
    };
    await page.click('[data-action="approve"]');
    await until(page, () => dialogs.length === 4);
    assert.match(dialogs[3], /#1111aaaa isn't waiting on a decision any more/);
    assert.ok(!(await panelOpen(page)));
    assert.deepStrictEqual(await rows(page), ["#2222bbbb", "#3333cccc"]);

    // Saved, its payout failed, then the reply got lost: the same order number is now a
    // failed payout, which must not read as "your approval failed".
    server.decide = async (id) => { server.moveToFailed(id, "funds_pending"); return null; };
    await openOrder(page, "orderBbbb2222bbbb");
    await page.click('[data-action="approve"]');
    await until(page, () => dialogs.length === 6);
    assert.match(dialogs[5], /#2222bbbb isn't waiting on a decision any more/);
    assert.ok(!(await panelOpen(page)));
    assert.deepStrictEqual(await rows(page), ["#2222bbbb", "#3333cccc"]);
    assert.strictEqual(await page.textContent('[data-stat="failed"]'), "1");
  },

  async "empty, broken and not-allowed pages each say so"(browser) {
    const empty = await open(browser, { orders: [], disputes: [], failed: [], transit: [] });
    await empty.page.waitForSelector(".review-empty");
    assert.ok(!(await empty.page.isVisible("#review-queue")));
    for (const tile of ["dispute", "failed", "confirmation", "transit"]) {
      assert.strictEqual(await empty.page.textContent(`[data-stat="${tile}"]`), "0", tile);
    }
    await shot(empty.page, `delivery-empty-${browser.browserType().name()}`);

    const outsider = await open(browser, { isAdmin: false });
    await outsider.page.waitForSelector("#not-authorized", { state: "visible" });
    assert.ok(!(await outsider.page.isVisible("#review-stats")) && !(await outsider.page.isVisible("#review-queues")));

    // One list down is enough to say so: a half-loaded page could look clear when it isn't.
    const broken = await open(browser);
    await loaded(broken.page);
    broken.server.down.add("/api/admin/disputes");
    await broken.page.reload();
    await broken.page.waitForFunction(() => /Couldn't load/.test(document.querySelector("#review-list").textContent));
    assert.ok(!(await broken.page.isVisible("#review-queue")));
  },

  async "fits a phone"(browser) {
    const { page } = await open(browser, { viewport: PHONE });
    await loaded(page);
    // Not the header (its closed menu waits off screen) or the tab strip (it scrolls).
    const tooWide = await page.$$eval("main > :not(#header):not(.review-queues) *", (els) => els
      .filter((el) => el.offsetWidth && el.getBoundingClientRect().right > innerWidth).map((el) => el.className || el.tagName)
      .filter((label) => !/^(THEAD|TH|TR|review-col-action)$/.test(label)));
    assert.deepStrictEqual(tooWide, [], "nothing runs off the side");
    await shot(page, `delivery-phone-${browser.browserType().name()}`);
    for (const [id, action] of [["orderBbbb2222bbbb", "approve"], ["orderDddd4444dddd", "refund-buyer"], ["orderHhhh8888hhhh", "retry"], ["orderJjjj1010jjjj", "mark-delivered"]]) {
      await openOrder(page, id);
      const panel = await page.$eval("#review-panel", (el) => ({ extra: el.scrollWidth - el.clientWidth, width: el.offsetWidth }));
      assert.deepStrictEqual(panel, { extra: 0, width: 390 });
      const button = await page.$eval(`[data-action="${action}"]`, (el) => el.getBoundingClientRect().toJSON());
      assert.ok(button.bottom <= PHONE.height && button.height >= 44, "buttons stay on screen");
      await shot(page, `delivery-phone-${action}-${browser.browserType().name()}`);
      await page.keyboard.press("Escape");
    }
  },
};

(async () => {
  let failed = 0;
  await Promise.all([[chromium, { channel: "chrome" }], [webkit]].map(async ([engine, options]) => {
    const browser = await engine.launch(options);
    const queue = Object.entries(checks);
    // Three at a time: opening every page at once times out on a busy computer.
    await Promise.all(Array.from({ length: 3 }, async () => {
      while (queue.length > 0) {
        const [title, check] = queue.shift();
        const error = await check(browser).then(() => null, (reason) => reason);
        if (error) failed++;
        console.log(`${error ? "FAIL" : "pass"} ${engine.name()}: ${title}${error ? `\n     ${error.message.split("\n").slice(0, 8).join(" ")}` : ""}`);
      }
    }));
    await browser.close();
  }));
  console.log(failed ? `${failed} failed` : "Delivery Confirmation check passed");
  process.exit(failed ? 1 : 0);
})();
