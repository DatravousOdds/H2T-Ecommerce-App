// Browser check for the admin Order Authentication page (and the shared reviewQueue.js):
//   node scripts/checkOrderAuthReview.js
// Runs in your installed Chrome and in Safari's engine (npx playwright install webkit).
// Firebase and the server are faked and every outside request is blocked, so no real
// order is passed, failed or charged. SHOTS=<folder> also saves screenshots.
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
// In the order the server returns them, which isn't by date.
const ORDERS = [
  { orderId: "orderBbbb2222bbbb", itemName: "Zip hoodie", itemBrand: "Sample Brand B", subtotal: "145.00", photoUrls: photos(5), submittedAt: daysAgo(2) },
  { orderId: "orderAaaa1111aaaa", itemName: "High-top sneakers", itemBrand: "Sample Brand A", subtotal: "310.00", photoUrls: photos(6), submittedAt: daysAgo(4) },
  { orderId: "orderCccc3333cccc", itemName: `<img src=x onerror="window.hacked=1">`, itemBrand: `"><b>x</b>`, subtotal: "420.00", photoUrls: [`x" onerror="window.hacked=1`], submittedAt: daysAgo(0) },
];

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
async function open(browser, { viewport = COMPUTER, person = { uid: "boss", username: "boss" }, isAdmin = true, orders = ORDERS } = {}) {
  const server = { orders: [...orders], sent: [], images: new Set(), listStatus: 200, decide: async () => ({ json: { success: true } }) };
  const dialogs = [];
  const context = await browser.newContext({ viewport });
  context.setDefaultTimeout(15000);
  await context.route("**/*", async (route) => {
    const request = route.request();
    const { origin, pathname } = new URL(request.url());
    if (origin !== SITE) return route.abort();
    if (pathname === "/js/api/firebase-client.js") return route.fulfill({ contentType: "text/javascript", body: fakeFirebase(person, isAdmin) });
    if (pathname === "/api/admin/order-authentications") {
      return route.fulfill({ status: server.listStatus, json: { success: true, items: server.orders, message: "List is down" } });
    }
    const decision = pathname.match(/^\/api\/admin\/order-authentications\/([^/]+)\/decision$/);
    if (decision) {
      server.sent.push({ id: decision[1], ...request.postDataJSON() });
      const answer = await server.decide(decision[1]);
      if (!answer) return route.abort("connectionreset");
      if (!answer.status) server.orders = server.orders.filter((order) => order.orderId !== decision[1]);
      return route.fulfill(answer);
    }
    if (request.resourceType() === "image") server.images.add(request.url());
    const file = path.join(PUBLIC, pathname);
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, json: {} });
    return route.fulfill({ path: file });
  });
  const page = await context.newPage();
  page.answer = true; // what to click on "are you sure?" boxes
  page.on("dialog", (dialog) => { dialogs.push(dialog.message()); return page.answer ? dialog.accept() : dialog.dismiss(); });
  await page.goto(`${SITE}/admin/order-authentication-review.html`);
  return { page, server, dialogs };
}

const rows = (page) => page.$$eval("#review-rows tr:not([hidden]) .review-num:first-child", (els) => els.map((el) => el.textContent).filter((text) => text.startsWith("#")));
const loaded = (page) => page.waitForSelector("#review-rows tr");
const openOrder = async (page, id) => { await page.click(`[data-open-item="${id}"]`); await page.waitForSelector("#review-panel[open]"); };
const panelOpen = (page) => page.$eval("#review-panel", (el) => el.open);
// Waits for something outside the page (a dialog, a request), with a limit so a broken page can't hang the run.
const until = async (page, isTrue) => {
  for (let waited = 0; !isTrue(); waited += 50) {
    assert.ok(waited < 10000, `gave up waiting for ${isTrue}`);
    await page.waitForTimeout(50);
  }
};
const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`) }); };

const checks = {
  async "lists orders, longest wait first, with matching tiles"(browser) {
    const { page } = await open(browser);
    await loaded(page);
    assert.deepStrictEqual(await rows(page), ["#1111aaaa", "#2222bbbb", "#3333cccc"]);
    assert.strictEqual(await page.textContent('[data-stat="total"]'), "3");
    assert.strictEqual(await page.textContent('[data-stat="oldest"]'), "4 days");
    await shot(page, `queue-${browser.browserType().name()}`);
  },

  async "seller text can't run as code"(browser) {
    const { page } = await open(browser);
    await loaded(page);
    await openOrder(page, "orderCccc3333cccc");
    await page.waitForTimeout(300);
    assert.strictEqual(await page.evaluate(() => window.hacked), undefined);
    assert.match(await page.textContent(".review-panel-head"), /<img src=x onerror/);
    assert.strictEqual(await page.$("#review-panel b"), null);
  },

  async "search narrows the list and says when nothing matches"(browser) {
    const { page } = await open(browser);
    await loaded(page);
    await page.fill("#review-search", "HOODIE");
    assert.deepStrictEqual(await rows(page), ["#2222bbbb"]);
    await page.fill("#review-search", "#1111aaaa");
    assert.deepStrictEqual(await rows(page), ["#1111aaaa"]);
    await page.fill("#review-search", "nothing like this");
    assert.ok(await page.isVisible("#review-no-match"));
  },

  async "pass asks first, sends once, closes the panel and removes the order"(browser) {
    const { page, server, dialogs } = await open(browser);
    let finish;
    server.decide = () => new Promise((done) => { finish = () => done({ json: { success: true } }); });
    await loaded(page);
    await openOrder(page, "orderAaaa1111aaaa");
    page.answer = false;
    await page.click('[data-action="passed"]');
    assert.match(dialogs[0], /charged \$310\.00/);
    assert.deepStrictEqual(server.sent, [], "saying no charges nobody");
    page.answer = true;
    await page.click('[data-action="passed"]');
    assert.ok(await page.isDisabled('[data-action="passed"]') && await page.isDisabled('[data-action="failed"]'), "buttons lock while sending");
    // Closing and reopening must not unlock them.
    await page.click(".review-panel-close");
    await openOrder(page, "orderAaaa1111aaaa");
    assert.ok(await page.isDisabled('[data-action="passed"]'), "still locked after reopening");
    await until(page, () => finish);
    finish();
    await page.waitForFunction(() => !document.querySelector("#review-panel").open);
    assert.deepStrictEqual(server.sent, [{ id: "orderAaaa1111aaaa", decision: "passed", reviewerNotes: null }]);
    assert.deepStrictEqual(await rows(page), ["#2222bbbb", "#3333cccc"]);
    assert.strictEqual(await page.textContent('[data-stat="total"]'), "2");
    assert.strictEqual(dialogs.length, 2, "one question per click, no error");
    assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.openItem), "orderBbbb2222bbbb", "focus moves to the next order");
  },

  async "fail needs a note and a yes"(browser) {
    const { page, server, dialogs } = await open(browser);
    await loaded(page);
    await openOrder(page, "orderBbbb2222bbbb");
    await page.click('[data-action="failed"]');
    assert.match(dialogs[0], /reason for failing/);
    await page.fill(".review-notes", "Logo stitching is wrong");
    page.answer = false;
    await page.click('[data-action="failed"]');
    assert.match(dialogs[1], /cannot be undone/);
    assert.deepStrictEqual(server.sent, [], "nothing sent yet");
    page.answer = true;
    await page.click('[data-action="failed"]');
    await page.waitForFunction(() => !document.querySelector("#review-panel").open);
    assert.deepStrictEqual(server.sent, [{ id: "orderBbbb2222bbbb", decision: "failed", reviewerNotes: "Logo stitching is wrong" }]);
  },

  async "a refused decision shows why and can be retried"(browser) {
    const { page, server, dialogs } = await open(browser);
    server.decide = async () => ({ status: 409, json: { message: "Order is not awaiting a decision" } });
    await loaded(page);
    await openOrder(page, "orderAaaa1111aaaa");
    await page.click('[data-action="passed"]');
    await page.waitForFunction(() => !document.querySelector('[data-action="passed"]').disabled);
    assert.match(dialogs[1], /#1111aaaa: Order is not awaiting a decision/);
    assert.ok(await panelOpen(page));
    assert.strictEqual((await rows(page)).length, 3);
  },

  async "an order that's already decided says so and leaves the list"(browser) {
    const { page, server, dialogs } = await open(browser);
    const decided = (id) => { server.orders = server.orders.filter((order) => order.orderId !== id); };
    const message = /isn't waiting on a decision any more/;
    await loaded(page);

    // The server saved it, but its reply never arrived.
    server.decide = async (id) => { decided(id); return null; };
    await openOrder(page, "orderAaaa1111aaaa");
    await page.click('[data-action="passed"]');
    await until(page, () => dialogs.length === 2);
    assert.match(dialogs[1], message);
    assert.ok(!(await panelOpen(page)));
    assert.deepStrictEqual(await rows(page), ["#2222bbbb", "#3333cccc"]);

    // Another admin decides order 2 while its panel is open here, and a refresh drops it.
    let finish;
    server.decide = () => new Promise((done) => { finish = () => done({ json: { success: true } }); });
    await openOrder(page, "orderCccc3333cccc");
    await page.click('[data-action="passed"]');
    await until(page, () => finish);
    await page.click(".review-panel-close");
    await openOrder(page, "orderBbbb2222bbbb");
    decided("orderBbbb2222bbbb");
    finish();
    await page.waitForSelector(".review-empty");
    await page.click('[data-action="passed"]');
    await until(page, () => dialogs.length === 4);
    assert.match(dialogs[3], /#2222bbbb isn't waiting/);
    assert.ok(!(await panelOpen(page)));
    assert.strictEqual(server.sent.length, 2, "nothing sent for the order that was already decided");
  },

  async "an open photo keeps the keyboard off the buttons behind it"(browser) {
    const { page } = await open(browser);
    await loaded(page);
    await openOrder(page, "orderAaaa1111aaaa");
    await page.click(".review-photo:nth-child(2)");
    const focused = () => page.evaluate(() => document.activeElement.className);
    assert.strictEqual(await focused(), "carousel-close");
    const reachable = () => page.$eval('[data-action="passed"]', (button) => { button.focus(); return document.activeElement === button; });
    assert.ok(!(await reachable()), "Pass can't be focused behind the photo");
    await page.keyboard.press("Escape");
    assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.imageIndex), "1", "back on the photo that was opened");
    assert.ok(await reachable(), "Pass works again");
  },

  async "a long list doesn't download every photo at once"(browser) {
    const orders = Array.from({ length: 150 }, (_, i) => ({ ...ORDERS[0], orderId: `order${String(i).padStart(8, "0")}`, photoUrls: [`/images/default-avatar.svg?order=${i}`] }));
    const { page, server } = await open(browser, { orders });
    await loaded(page);
    await page.waitForTimeout(500);
    const count = [...server.images].filter((url) => url.includes("?order=")).length;
    assert.ok(count > 0 && count < 100, `${count} of 150 photos downloaded`);
  },

  async "a saved decision can't be sent again if the list won't refresh"(browser) {
    const { page, server, dialogs } = await open(browser);
    await loaded(page);
    await openOrder(page, "orderAaaa1111aaaa");
    server.listStatus = 500;
    await page.click('[data-action="passed"]');
    await until(page, () => dialogs.length === 2);
    assert.match(dialogs[1], /was saved/);
    assert.ok(await page.isDisabled('[data-action="passed"]'));
    assert.strictEqual(server.sent.length, 1);
  },

  async "notes survive closing the panel"(browser) {
    const { page } = await open(browser);
    await loaded(page);
    await openOrder(page, "orderAaaa1111aaaa");
    await page.fill(".review-notes", "Checking the tag");
    await page.mouse.click(200, 400);
    assert.ok(!(await panelOpen(page)), "clicking the dimmed page closes the panel");
    await openOrder(page, "orderBbbb2222bbbb");
    assert.strictEqual(await page.inputValue(".review-notes"), "", "another order has its own note");
    await page.keyboard.press("Escape");
    await openOrder(page, "orderAaaa1111aaaa");
    assert.strictEqual(await page.inputValue(".review-notes"), "Checking the tag");
  },

  async "photo viewer steps, wraps and closes before the panel"(browser) {
    const { page } = await open(browser);
    await loaded(page);
    await openOrder(page, "orderAaaa1111aaaa");
    await shot(page, `panel-${browser.browserType().name()}`);
    const shown = () => page.$eval(".carousel-image", (el) => el.getAttribute("src").split("=")[1]);
    await page.click(".review-photo:nth-child(2)");
    assert.strictEqual(await shown(), "2");
    await page.click(".carousel-next");
    assert.strictEqual(await shown(), "3");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    assert.strictEqual(await shown(), "6", "wraps to the last photo");
    await page.keyboard.press("Escape");
    assert.ok(!(await page.isVisible(".carousel-modal")) && await panelOpen(page), "Escape closes only the photo");
    await page.keyboard.press("Escape");
    assert.ok(!(await panelOpen(page)));
  },

  async "empty, broken and not-allowed pages each say so"(browser) {
    const empty = await open(browser, { orders: [] });
    await empty.page.waitForSelector(".review-empty");
    assert.ok(!(await empty.page.isVisible("#review-queue")));
    assert.strictEqual(await empty.page.textContent('[data-stat="oldest"]'), "--");
    await shot(empty.page, `empty-${browser.browserType().name()}`);

    const outsider = await open(browser, { isAdmin: false });
    await outsider.page.waitForSelector("#not-authorized", { state: "visible" });
    assert.ok(!(await outsider.page.isVisible("#review-stats")) && !(await outsider.page.isVisible("#review-queues")));

    const broken = await open(browser);
    await loaded(broken.page);
    broken.server.listStatus = 500;
    await broken.page.reload();
    await broken.page.waitForFunction(() => /Couldn't load/.test(document.querySelector("#review-list").textContent));
  },

  async "fits a phone"(browser) {
    const { page } = await open(browser, { viewport: PHONE });
    await loaded(page);
    // Not the header (its closed menu waits off screen) or the tab strip (it scrolls).
    const tooWide = await page.$$eval("main > :not(#header):not(.review-queues) *", (els) => els
      .filter((el) => el.offsetWidth && el.getBoundingClientRect().right > innerWidth).map((el) => el.className || el.tagName)
      .filter((label) => !/^(THEAD|TH|TR|review-col-action)$/.test(label)));
    assert.deepStrictEqual(tooWide, [], "nothing runs off the side");
    await shot(page, `phone-${browser.browserType().name()}`);
    await openOrder(page, "orderAaaa1111aaaa");
    const panel = await page.$eval("#review-panel", (el) => ({ extra: el.scrollWidth - el.clientWidth, width: el.offsetWidth }));
    assert.deepStrictEqual(panel, { extra: 0, width: 390 });
    const button = await page.$eval('[data-action="failed"]', (el) => el.getBoundingClientRect().toJSON());
    assert.ok(button.bottom <= PHONE.height && button.height >= 44, "buttons stay on screen");
    await shot(page, `phone-panel-${browser.browserType().name()}`);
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
  console.log(failed ? `${failed} failed` : "Order Authentication check passed");
  process.exit(failed ? 1 : 0);
})();
