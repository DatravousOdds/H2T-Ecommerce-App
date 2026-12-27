// Browser check for the admin Brand Review page:
//   node scripts/checkBrandReview.js
// Runs in your installed Chrome and in Safari's engine (npx playwright install webkit).
// Firebase and the server are faked and every outside request is blocked, so no real
// brand is approved and no owner is emailed. SHOTS=<folder> also saves screenshots.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { chromium, webkit } = require("playwright");
const { BRAND_ADMIN_ACTIONS } = require("../services/brandReview.js");

const PUBLIC = path.join(__dirname, "../public");
const SITE = "http://admin.test";
const COMPUTER = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };
const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days) => Date.now() - days * DAY_MS - 60000;

const brand = (uid, brandName, founderHandle, category, extra = {}) => ({
  uid, brandName, founderHandle, category, contactEmail: `${founderHandle}@example.test`, instagram: uid,
  website: `https://${uid}.example.test`, einLast4: "1234", applicationCount: 1, status: "pending_review",
  description: "Small-batch hoodies and tees.\nCut and printed in-house.", submittedAt: daysAgo(3), publishedAt: null, assets: null, ...extra,
});
// Newest first, the way the server sends them.
const NEW = [
  brand("sampleb", "Sample Brand B", "founder.b", "Footwear", { applicationCount: 2, submittedAt: daysAgo(1), einLast4: null }),
  brand("samplea", "Sample Brand A", "founder.a", "Streetwear", { submittedAt: daysAgo(4) }),
];
const asset = (name) => `${SITE}/fake-assets/${name}.svg`;
const IMAGES = [
  brand("samplec", "Sample Brand C", "founder.c", "Outerwear", { status: "assets_submitted", submittedAt: daysAgo(9), assets: { card: asset("card"), logo: asset("logo"), cover: asset("cover") } }),
];
const LIVE = [brand("sampled", "Sample Brand D", "founder.d", "Accessories", { status: "published", submittedAt: daysAgo(30), publishedAt: daysAgo(20), einLast4: null })];
const OFF = [brand("samplef", "Sample Brand F", "founder.f", "Denim", { status: "unpublished", submittedAt: daysAgo(40), publishedAt: daysAgo(35) })];
const LISTS = { pending_review: NEW, assets_submitted: IMAGES, published: LIVE, unpublished: OFF };
// The Live and Not featured rows, last in the list, untouched by most checks.
const REST = ["Sample Brand D", "Sample Brand F"];
// Where a saved decision moves a brand, like the server. The rest leave the page's lists.
const MOVES = { publish: "published", unpublish: "unpublished", republish: "published" };
const NONE = { pending_review: [], assets_submitted: [], published: [], unpublished: [] };
const COLORS = { card: "#3f3f46", logo: "#b91c1c", cover: "#a3a3a3" };
const SAVED = { json: { success: true, emailSent: true } };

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

// server.decide(uid, body) can be swapped per check to refuse, stall or (null) drop the reply.
// A saved decision moves the brand out of its list. server.down holds statuses whose list errors.
async function open(browser, { viewport = COMPUTER, person = { uid: "boss", username: "boss" }, isAdmin = true, lists = LISTS, hash = "" } = {}) {
  const server = { lists: structuredClone(lists), sent: [], einAsked: [], einDown: false, down: new Set(), decide: async () => SAVED };
  server.drop = (uid) => { for (const status in server.lists) server.lists[status] = server.lists[status].filter((item) => item.uid !== uid); };
  server.settle = (uid, decision) => {
    const item = Object.values(server.lists).flat().find((entry) => entry.uid === uid);
    server.drop(uid);
    const to = MOVES[decision];
    if (item && to) server.lists[to].push({ ...item, status: to, publishedAt: item.publishedAt || Date.now() });
  };
  const dialogs = [];
  const context = await browser.newContext({ viewport });
  context.setDefaultTimeout(15000);
  await context.route("**/*", async (route) => {
    const request = route.request();
    const { origin, pathname, searchParams } = new URL(request.url());
    if (origin !== SITE) return route.abort();
    if (pathname === "/js/api/firebase-client.js") return route.fulfill({ contentType: "text/javascript", body: fakeFirebase(person, isAdmin) });
    if (pathname === "/api/admin/brand-applications") {
      const status = searchParams.get("status");
      if (server.down.has(status)) return route.fulfill({ status: 500, json: { message: "List is down" } });
      // Newest application first, as the server sorts them.
      const items = [...server.lists[status]].sort((a, b) => b.submittedAt - a.submittedAt);
      return route.fulfill({ json: { success: true, items } });
    }
    const ein = pathname.match(/^\/api\/admin\/brand-applications\/([^/]+)\/ein$/);
    if (ein) {
      server.einAsked.push(decodeURIComponent(ein[1]));
      await server.einGate;
      return route.fulfill(server.einDown ? { status: 500, json: { message: "EIN store is down" } } : { json: { success: true, ein: "12-3451234" } });
    }
    const decision = pathname.match(/^\/api\/admin\/brand-applications\/([^/]+)\/decision$/);
    if (decision && request.method() === "POST") {
      const uid = decodeURIComponent(decision[1]);
      const body = request.postDataJSON();
      server.sent.push({ uid, body });
      // The real server's rules: each decision only from one status, some need a note.
      const rule = BRAND_ADMIN_ACTIONS[body.decision];
      const current = Object.keys(server.lists).find((status) => server.lists[status].some((item) => item.uid === uid));
      if (rule?.from !== current) return route.fulfill({ status: 409, json: { success: false, message: "This application changed since you loaded it." } });
      if (rule.notesRequired && !body.reviewerNotes) return route.fulfill({ status: 400, json: { success: false, message: rule.notesRequired } });
      const answer = await server.decide(uid, body);
      if (!answer) return route.abort("connectionreset");
      if (!answer.status) server.settle(uid, body.decision);
      return route.fulfill(answer);
    }
    const fakeAsset = pathname.match(/^\/fake-assets\/(\w+)\.svg$/);
    if (fakeAsset) return route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="${COLORS[fakeAsset[1]]}"/></svg>` });
    if (pathname === "/login") return route.fulfill({ contentType: "text/html", body: "<p>Log in</p>" });
    const file = path.join(PUBLIC, pathname);
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, json: {} });
    return route.fulfill({ path: file });
  });
  const page = await context.newPage();
  page.answer = true; // what to click on "are you sure?" boxes
  page.on("dialog", (dialog) => { dialogs.push(dialog.message()); return page.answer ? dialog.accept() : dialog.dismiss(); });
  await page.goto(`${SITE}/admin/brand-review.html${hash}`);
  return { page, server, dialogs };
}

const rows = (page) => page.$$eval("#review-rows tr:not([hidden]) .review-c-item .review-item-name", (els) => els.map((el) => el.firstChild.textContent.trim()));
// Attached, not visible: with a filter on, the first row can be hidden.
const loaded = (page) => page.waitForSelector("#review-rows tr", { state: "attached" });
// Rows are keyed "status:uid", so find the button by the uid at the end.
const openBrand = async (page, uid) => { await page.click(`[data-open-item$=":${uid}"]`); await page.waitForSelector("#review-panel[open]"); };
const actionButtons = (page) => page.$$eval("#review-panel [data-action]", (els) => els.map((el) => el.textContent));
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
  async "lists each kind longest wait first, with matching tiles"(browser) {
    const { page } = await open(browser);
    await loaded(page);
    assert.deepStrictEqual(await rows(page), ["Sample Brand A", "Sample Brand B", "Sample Brand C", ...REST]);
    const tiles = await page.$$eval("[data-stat]", (els) => els.map((el) => [el.dataset.stat, el.textContent]));
    assert.deepStrictEqual(tiles, [["pending_review", "2"], ["assets_submitted", "1"], ["published", "1"], ["unpublished", "1"]]);
    const text = (n) => page.textContent(`#review-rows tr:nth-child(${n})`);
    assert.match(await text(1), /Sample Brand A\s+Applied [A-Z][a-z]{2} \d+, \d{4}\s+@founder\.a\s+founder\.a@example\.test\s+Streetwear\s+New\s+Review/);
    assert.match(await text(2), /Reapplied \(2nd time\)/);
    assert.match(await text(3), /Sample Brand C\s+Applied [\s\S]+Outerwear\s+Images to review\s+Review/);
    assert.match(await text(4), /Sample Brand D\s+Live since [A-Z][a-z]{2} \d+, \d{4}[\s\S]+Accessories\s+Live\s+Review/);
    assert.match(await text(5), /Sample Brand F\s+Applied [\s\S]+Denim\s+Not featured\s+Review/);
    assert.strictEqual(await page.textContent("#review-rows tr:nth-child(1) .brand-initial"), "S");
    await shot(page, `brands-queue-${browser.browserType().name()}`);
  },

  async "applicant text can't run as code or become a link"(browser) {
    const bad = `<img src=x onerror="window.hacked=1">`;
    const badUrl = `x" onerror="window.hacked=1`;
    const lists = { ...NONE,
      pending_review: [brand("evil", bad, `"><b>x</b>`, bad, { contactEmail: bad, description: bad, instagram: `"><b>i</b> a/b`, website: "javascript:alert(1)", einLast4: `<b>1</b>` })],
      assets_submitted: [brand("evil2", bad, `"><b>x</b>`, bad, { assets: { card: badUrl, logo: badUrl, cover: badUrl } })],
    };
    const { page } = await open(browser, { lists });
    await loaded(page);
    await openBrand(page, "evil");
    await page.waitForTimeout(300);
    assert.strictEqual(await page.evaluate(() => window.hacked), undefined);
    assert.strictEqual(await page.$("main b, #review-panel b"), null);
    assert.match(await page.textContent(".review-panel-head"), /<img src=x onerror/);
    const links = await page.$$eval(".review-panel-details a", (els) => els.map((a) => a.href));
    assert.deepStrictEqual(links, ["https://instagram.com/%22%3E%3Cb%3Ei%3C%2Fb%3E%20a%2Fb"], "the website isn't a link, the handle is encoded");
    assert.match(await page.textContent(".review-panel-details"), /Websitejavascript:alert\(1\)/);
    await page.keyboard.press("Escape");
    await openBrand(page, "evil2");
    await page.waitForTimeout(300);
    assert.strictEqual(await page.evaluate(() => window.hacked), undefined);
    assert.strictEqual(await page.$("main b, #review-panel b"), null);
    assert.deepStrictEqual(await page.$$eval(".brand-review-assets img", (els) => els.map((img) => img.getAttribute("src"))), [badUrl, badUrl, badUrl]);
  },

  async "search and the status filter narrow the list"(browser) {
    const { page } = await open(browser);
    await loaded(page);
    await page.fill("#review-search", "FOOTWEAR");
    assert.deepStrictEqual(await rows(page), ["Sample Brand B"]);
    await page.fill("#review-search", "founder.a@");
    assert.deepStrictEqual(await rows(page), ["Sample Brand A"]);
    await page.fill("#review-search", "@founder.b");
    assert.deepStrictEqual(await rows(page), ["Sample Brand B"], "the handle as the table shows it");
    await page.fill("#review-search", "samplef");
    assert.deepStrictEqual(await rows(page), ["Sample Brand F"], "the Instagram handle");
    await page.fill("#review-search", "");
    await page.selectOption("#review-status-filter", "assets_submitted");
    assert.deepStrictEqual(await rows(page), ["Sample Brand C"]);
    await page.selectOption("#review-status-filter", "published");
    assert.deepStrictEqual(await rows(page), ["Sample Brand D"]);
    await page.selectOption("#review-status-filter", "unpublished");
    assert.deepStrictEqual(await rows(page), ["Sample Brand F"]);
    await page.fill("#review-search", "nothing like this");
    assert.deepStrictEqual(await rows(page), []);
    assert.ok(await page.isVisible("#review-no-match"));
    await page.fill("#review-search", "");
    await page.selectOption("#review-status-filter", "pending_review");
    assert.deepStrictEqual(await rows(page), ["Sample Brand A", "Sample Brand B"]);
  },

  async "the email's Review images link opens on images to review"(browser) {
    const { page } = await open(browser, { hash: "#assets_submitted" });
    await loaded(page);
    assert.strictEqual(await page.inputValue("#review-status-filter"), "assets_submitted");
    assert.deepStrictEqual(await rows(page), ["Sample Brand C"]);
  },

  async "the images panel shows the homepage card, logo and cover"(browser) {
    const { page } = await open(browser);
    await loaded(page);
    await openBrand(page, "samplec");
    await shot(page, `brands-images-panel-${browser.browserType().name()}`);
    assert.match(await page.textContent(".review-panel-head"), /Sample Brand C\s+Images to review/);
    assert.deepStrictEqual(await actionButtons(page), ["Publish", "Request changes"]);
    assert.deepStrictEqual(await page.$$eval(".brand-review-asset figcaption", (els) => els.map((el) => el.textContent)), ["Homepage card", "Logo", "Cover photo"]);
    assert.deepStrictEqual(await page.$$eval(".brand-review-assets img", (els) => els.map((img) => img.getAttribute("src"))), [asset("card"), asset("logo"), asset("cover")]);
    assert.match(await page.textContent(".brand-review-asset--card .brand-card"), /Outerwear\s+Sample Brand C\s+by @founder\.c/);
    assert.ok(await page.$eval(".brand-review-asset--card [inert]", (el) => el.inert), "the preview card's shop link can't be followed");
    assert.strictEqual(await page.$eval(".brand-card__name", (el) => getComputedStyle(el).color), "rgb(255, 255, 255)", "white like the homepage, not the panel's grey headings");
    await page.waitForFunction(() => [...document.querySelectorAll(".brand-review-assets img")].every((img) => img.complete && img.naturalWidth));
    const size = await page.$$eval(".brand-review-asset--card .brand-card, .brand-review-asset--logo img, .brand-review-asset--cover img", (els) => els.map((el) => {
      const box = el.getBoundingClientRect();
      return Math.round(box.width / box.height * 100) / 100;
    }));
    assert.deepStrictEqual(size, [0.8, 1, 3], "card 4:5, logo square, cover 3:1");
    assert.match(await page.textContent("label[for=review-notes-input]"), /What should the owner change\?/);

    // Never sent here by the server (it saves all three images or none), but a gap must show.
    const gap = await open(browser, { lists: { ...NONE, assets_submitted: [{ ...IMAGES[0], assets: null }] } });
    await loaded(gap.page);
    await openBrand(gap.page, "samplec");
    assert.deepStrictEqual(await gap.page.$$eval(".brand-review-asset > span", (els) => els.map((el) => el.textContent)), ["Missing", "Missing", "Missing"]);
  },

  async "publish asks first and moves the brand to Live"(browser) {
    const { page, server, dialogs } = await open(browser);
    await loaded(page);
    await openBrand(page, "samplec");
    page.answer = false;
    await page.click('[data-action="publish"]');
    assert.strictEqual(dialogs[0], "Publish Sample Brand C? It goes on the homepage and the owner is emailed right away.");
    assert.deepStrictEqual(server.sent, [], "saying no sends nothing");
    // A note left over from thinking about Request changes must not reach the owner.
    await page.fill("#review-notes-input", "Cover photo is blurry.");
    page.answer = true;
    await page.click('[data-action="publish"]');
    await panelClosed(page);
    assert.strictEqual(dialogs[1], dialogs[0], "the question doesn't mention a note");
    assert.deepStrictEqual(server.sent, [{ uid: "samplec", body: { decision: "publish", reviewerNotes: "" } }]);
    assert.deepStrictEqual(await rows(page), ["Sample Brand A", "Sample Brand B", "Sample Brand D", "Sample Brand C", "Sample Brand F"]);
    assert.match(await page.textContent("#review-rows tr:nth-child(4)"), /Sample Brand C\s+Live since/);
    assert.strictEqual(await page.textContent('[data-stat="assets_submitted"]'), "0");
    assert.strictEqual(await page.textContent('[data-stat="published"]'), "2");
    assert.strictEqual(dialogs.length, 2, "no warning after a saved decision");
  },

  async "the Live panel unpublishes after asking, and the brand moves to Not featured"(browser) {
    const { page, server, dialogs } = await open(browser);
    server.decide = async () => ({ json: { success: true, emailSent: null } });
    await loaded(page);
    await openBrand(page, "sampled");
    await shot(page, `brands-live-panel-${browser.browserType().name()}`);
    assert.match(await page.textContent(".review-panel-head"), /Sample Brand D\s+Live\s+S\s+@founder\.d\s+Live since [A-Z][a-z]{2} \d+, \d{4}/);
    assert.strictEqual(await page.$("#review-panel [data-draft]"), null, "no note: nothing is emailed");
    assert.deepStrictEqual(await page.$$eval("#review-panel [data-action]", (els) => els.map((el) => el.textContent)), ["Unpublish"]);
    page.answer = false;
    await page.click('[data-action="unpublish"]');
    assert.strictEqual(dialogs[0], "Unpublish Sample Brand D? It comes off the homepage. You can republish it later.");
    assert.deepStrictEqual(server.sent, []);
    page.answer = true;
    await page.click('[data-action="unpublish"]');
    await panelClosed(page);
    assert.deepStrictEqual(server.sent, [{ uid: "sampled", body: { decision: "unpublish", reviewerNotes: "" } }]);
    // Same uid, new list: it shows as Not featured, not as an error or "already decided".
    assert.deepStrictEqual(await rows(page), ["Sample Brand A", "Sample Brand B", "Sample Brand C", "Sample Brand F", "Sample Brand D"]);
    assert.match(await page.textContent("#review-rows tr:nth-child(5)"), /Sample Brand D\s+Applied [\s\S]+Not featured/);
    assert.strictEqual(await page.textContent('[data-stat="published"]'), "0");
    assert.strictEqual(await page.textContent('[data-stat="unpublished"]'), "2");
    assert.strictEqual(dialogs.length, 2, "no email warning: these don't email anyone");
  },

  async "the Not featured panel republishes after asking, and the brand moves back to Live"(browser) {
    const { page, server, dialogs } = await open(browser);
    server.decide = async () => ({ json: { success: true, emailSent: null } });
    await loaded(page);
    await openBrand(page, "samplef");
    await shot(page, `brands-off-panel-${browser.browserType().name()}`);
    assert.match(await page.textContent(".review-panel-head"), /Sample Brand F\s+Not featured/);
    assert.deepStrictEqual(await page.$$eval("#review-panel [data-action]", (els) => els.map((el) => el.textContent)), ["Republish"]);
    page.answer = false;
    await page.click('[data-action="republish"]');
    assert.strictEqual(dialogs[0], "Republish Sample Brand F? It goes back on the homepage.");
    assert.deepStrictEqual(server.sent, []);
    page.answer = true;
    await page.click('[data-action="republish"]');
    await panelClosed(page);
    assert.deepStrictEqual(server.sent, [{ uid: "samplef", body: { decision: "republish", reviewerNotes: "" } }]);
    assert.deepStrictEqual(await rows(page), ["Sample Brand A", "Sample Brand B", "Sample Brand C", "Sample Brand F", "Sample Brand D"]);
    assert.match(await page.textContent("#review-rows tr:nth-child(4)"), /Sample Brand F\s+Live since/);
    assert.strictEqual(dialogs.length, 2);
  },

  async "a brand another admin moved to a different list is named, not sent again"(browser) {
    const { page, server, dialogs } = await open(browser);
    await loaded(page);
    await openBrand(page, "sampled");
    server.settle("sampled", "unpublish"); // another admin, while this panel is open
    await page.click('[data-action="unpublish"]');
    await until(page, () => dialogs.length === 2);
    assert.strictEqual(dialogs[1], "Sample Brand D isn't waiting on a decision any more. You or another admin may have already decided it.");
    assert.ok(!(await panelOpen(page)));
    assert.match(await page.textContent("#review-rows tr:nth-child(5)"), /Sample Brand D\s+Applied [\s\S]+Not featured/);
  },

  async "a brand back in a list after a failed refresh can be decided again"(browser) {
    const { page, server, dialogs } = await open(browser);
    await loaded(page);
    // Unpublish D: it saves, but the refresh after it fails.
    server.decide = async () => { server.down.add("pending_review"); return { json: { success: true, emailSent: null } }; };
    await openBrand(page, "sampled");
    await page.click('[data-action="unpublish"]');
    await until(page, () => dialogs.length === 2);
    assert.strictEqual(dialogs[1], "Your decision on Sample Brand D was saved, but the list couldn't refresh. Reload the page to see the latest.");
    assert.ok(await page.isDisabled('[data-action="unpublish"]'), "not sent twice");
    await page.keyboard.press("Escape");

    // Later decisions refresh fine: republish F, then D, which brings D back to Live.
    server.down.clear();
    server.decide = async () => ({ json: { success: true, emailSent: null } });
    for (const uid of ["samplef", "sampled"]) {
      await openBrand(page, uid);
      await page.click('[data-action="republish"]');
      await panelClosed(page);
    }
    await openBrand(page, "sampled");
    assert.ok(!(await page.isDisabled('[data-action="unpublish"]')), "Live again, so Unpublish works again");
  },

  async "request changes needs a note, asks first and sends it"(browser) {
    const { page, server, dialogs } = await open(browser);
    await loaded(page);
    await openBrand(page, "samplec");
    await page.click('[data-action="request_changes"]');
    assert.strictEqual(dialogs[0], "Add a note first. The owner sees it in their email.");
    await page.fill("#review-notes-input", "The cover photo is blurry.");
    page.answer = false;
    await page.click('[data-action="request_changes"]');
    assert.strictEqual(dialogs[1], "Send Sample Brand C back for changes? The owner is emailed your note right away.");
    assert.deepStrictEqual(server.sent, []);
    page.answer = true;
    server.decide = async () => ({ json: { success: true, emailSent: false } });
    await page.click('[data-action="request_changes"]');
    await panelClosed(page);
    assert.deepStrictEqual(server.sent, [{ uid: "samplec", body: { decision: "request_changes", reviewerNotes: "The cover photo is blurry." } }]);
    assert.strictEqual(dialogs[3], "Sample Brand C was sent back for changes, but the email to the owner didn't send. Contact them directly.");
    assert.deepStrictEqual(await rows(page), ["Sample Brand A", "Sample Brand B", ...REST]);
  },

  async "the panel shows the brand and fetches the EIN only when asked"(browser) {
    const { page, server, dialogs } = await open(browser);
    await loaded(page);
    await openBrand(page, "samplea");
    await shot(page, `brands-panel-${browser.browserType().name()}`);
    assert.match(await page.textContent(".review-panel-head"), /Sample Brand A\s+New\s+S\s+@founder\.a\s+Applied [A-Z][a-z]{2} \d+, \d{4}/);
    assert.strictEqual(await page.$eval(".brand-about", (el) => el.innerText), "Small-batch hoodies and tees.\nCut and printed in-house.", "keeps the applicant's line break");
    assert.deepStrictEqual(await actionButtons(page), ["Approve", "Reject"]);
    assert.match(await page.textContent(".review-panel-details"), /Emailfounder\.a@example\.test\s*CategoryStreetwear\s*Instagram@samplea\s*Websitehttps:\/\/samplea\.example\.test\s*EIN••-•••1234\s*Show/);
    assert.deepStrictEqual(await page.$$eval(".review-panel-details a", (els) => els.map((a) => [a.href, a.target, a.rel])), [
      ["https://instagram.com/samplea", "_blank", "noopener noreferrer"],
      ["https://samplea.example.test/", "_blank", "noopener noreferrer"],
    ]);
    assert.deepStrictEqual(server.einAsked, [], "the full EIN isn't loaded up front");
    assert.strictEqual(await page.getAttribute("[data-show-ein]", "aria-label"), "Show full EIN");
    assert.strictEqual(await page.getAttribute(".brand-ein", "aria-live"), "polite", "screen readers hear the number when it appears");
    await page.click("[data-show-ein]");
    await page.waitForFunction(() => document.querySelector(".brand-ein").textContent === "12-3451234");
    assert.strictEqual(await page.textContent("[data-show-ein]"), "Hide");
    assert.strictEqual(await page.getAttribute("[data-show-ein]", "aria-label"), "Hide full EIN");
    await page.click("[data-show-ein]");
    assert.strictEqual(await page.textContent(".brand-ein"), "••-•••1234");
    assert.deepStrictEqual(server.einAsked, ["samplea"], "asked once, by the brand's uid");
    assert.strictEqual(server.sent.length, 0, "Show isn't a decision");

    server.einDown = true;
    await page.click("[data-show-ein]");
    await until(page, () => dialogs.length === 1);
    assert.match(dialogs[0], /Couldn't load the EIN: EIN store is down/);
    assert.strictEqual(await page.textContent(".brand-ein"), "••-•••1234");
    await page.keyboard.press("Escape");

    await openBrand(page, "sampleb");
    assert.match(await page.textContent(".review-panel-details"), /EINNot provided/);
    assert.strictEqual(await page.$("[data-show-ein]"), null);
  },

  async "closing the panel hides the full EIN again, even mid-load"(browser) {
    const { page, server } = await open(browser);
    const ein = () => page.$eval(".brand-ein", (el) => el.textContent);
    await loaded(page);
    await openBrand(page, "samplea");
    await page.click("[data-show-ein]");
    await page.waitForFunction(() => document.querySelector(".brand-ein").textContent === "12-3451234");
    await page.keyboard.press("Escape");
    await panelClosed(page);
    // The dialog's close event comes a moment after it closes.
    await page.waitForFunction(() => document.querySelector(".brand-ein").textContent === "••-•••1234");
    assert.strictEqual(await page.getAttribute("[data-show-ein]", "aria-label"), "Show full EIN", "not left in the closed panel");

    // The reply lands after the panel is closed.
    let release;
    server.einGate = new Promise((done) => { release = done; });
    await openBrand(page, "samplea");
    await page.click("[data-show-ein]");
    await until(page, () => server.einAsked.length === 2);
    await page.keyboard.press("Escape");
    await panelClosed(page);
    release();
    await page.waitForFunction(() => !document.querySelector("[data-show-ein]").disabled);
    assert.strictEqual(await ein(), "••-•••1234", "a late reply isn't written into the closed panel");
  },

  async "approve asks first, sends once and removes the brand"(browser) {
    const { page, server, dialogs } = await open(browser);
    let finish;
    server.decide = () => new Promise((done) => { finish = () => done(SAVED); });
    await loaded(page);
    await openBrand(page, "samplea");
    page.answer = false;
    await page.click('[data-action="approved"]');
    assert.strictEqual(dialogs[0], "Approve Sample Brand A? The owner is emailed right away.");
    assert.deepStrictEqual(server.sent, [], "saying no sends nothing");
    await page.fill("#review-notes-input", "Welcome aboard.");
    page.answer = true;
    await page.click('[data-action="approved"]');
    assert.strictEqual(dialogs[1], "Approve Sample Brand A? The owner is emailed right away. Your note goes in the email.");
    assert.ok(await page.isDisabled('[data-action="approved"]'), "button locks while sending");
    assert.ok(await page.isDisabled('[data-action="rejected"]'));
    await until(page, () => finish);
    finish();
    await panelClosed(page);
    assert.deepStrictEqual(server.sent, [{ uid: "samplea", body: { decision: "approved", reviewerNotes: "Welcome aboard." } }]);
    assert.deepStrictEqual(await rows(page), ["Sample Brand B", "Sample Brand C", ...REST]);
    assert.strictEqual(await page.textContent('[data-stat="pending_review"]'), "1");
    assert.strictEqual(dialogs.length, 2, "one question per click, no warning");
  },

  async "reject needs a note, asks first and sends it"(browser) {
    const { page, server, dialogs } = await open(browser);
    await loaded(page);
    await openBrand(page, "sampleb");
    await page.click('[data-action="rejected"]');
    assert.strictEqual(dialogs[0], "Add a note first. The owner sees it in their email.");
    assert.deepStrictEqual(server.sent, []);

    // A typed note belongs to its own brand and survives closing the panel.
    await page.fill("#review-notes-input", "Please add a website.");
    await page.keyboard.press("Escape");
    await openBrand(page, "samplea");
    assert.strictEqual(await page.inputValue("#review-notes-input"), "");
    await page.keyboard.press("Escape");
    await openBrand(page, "sampleb");
    assert.strictEqual(await page.inputValue("#review-notes-input"), "Please add a website.");

    page.answer = false;
    await page.click('[data-action="rejected"]');
    assert.strictEqual(dialogs[1], "Reject Sample Brand B? The owner is emailed your note right away.");
    assert.deepStrictEqual(server.sent, []);
    page.answer = true;
    await page.click('[data-action="rejected"]');
    await panelClosed(page);
    assert.deepStrictEqual(server.sent, [{ uid: "sampleb", body: { decision: "rejected", reviewerNotes: "Please add a website." } }]);
    assert.deepStrictEqual(await rows(page), ["Sample Brand A", "Sample Brand C", ...REST]);
  },

  async "an email that didn't send says so"(browser) {
    const { page, server, dialogs } = await open(browser);
    server.decide = async () => ({ json: { success: true, emailSent: false } });
    await loaded(page);
    await openBrand(page, "samplea");
    await page.click('[data-action="approved"]');
    await panelClosed(page);
    assert.strictEqual(dialogs[1], "Sample Brand A was approved, but the email to the owner didn't send. Contact them directly.");
    assert.deepStrictEqual(await rows(page), ["Sample Brand B", "Sample Brand C", ...REST], "approved anyway, so it leaves the list");
  },

  async "a refused or already decided brand is named in the message"(browser) {
    const { page, server, dialogs } = await open(browser);
    await loaded(page);
    server.decide = async () => ({ status: 500, json: { message: "Email service is down" } });
    await openBrand(page, "samplea");
    await page.click('[data-action="approved"]');
    await page.waitForFunction(() => !document.querySelector('[data-action="approved"]').disabled);
    assert.strictEqual(dialogs[1], "Action failed for Sample Brand A: Email service is down");
    assert.ok(await panelOpen(page), "panel stays open to try again");

    // Another admin decided it first: the server refuses and the refresh drops it.
    server.decide = async (uid) => {
      server.drop(uid);
      return { status: 409, json: { message: "This application was already decided." } };
    };
    await page.click('[data-action="approved"]');
    await until(page, () => dialogs.length === 4);
    assert.strictEqual(dialogs[3], "Sample Brand A isn't waiting on a decision any more. You or another admin may have already decided it.");
    assert.ok(!(await panelOpen(page)));
    assert.deepStrictEqual(await rows(page), ["Sample Brand B", "Sample Brand C", ...REST]);
  },

  async "empty, broken, not-allowed and signed-out pages each do the right thing"(browser) {
    const empty = await open(browser, { lists: NONE });
    await empty.page.waitForSelector(".review-empty");
    assert.ok(!(await empty.page.isVisible("#review-queue")));
    assert.strictEqual(await empty.page.textContent('[data-stat="pending_review"]'), "0");
    assert.ok(await empty.page.$('link[href*="bootstrap-icons"]'), "the empty page's check icon has its font");

    const outsider = await open(browser, { isAdmin: false });
    await outsider.page.waitForSelector("#not-authorized", { state: "visible" });
    assert.ok(!(await outsider.page.isVisible("#review-stats")) && !(await outsider.page.isVisible("#review-queues")));

    const broken = await open(browser);
    await loaded(broken.page);
    broken.server.down.add("pending_review");
    await broken.page.reload();
    await broken.page.waitForFunction(() => /Couldn't load/.test(document.querySelector("#review-list").textContent));
    assert.ok(!(await broken.page.isVisible("#review-queue")));

    // Signed out from an email's link: back to the same list after signing in.
    const signedOut = await open(browser, { person: null, hash: "#assets_submitted" });
    await signedOut.page.waitForURL(/\/login\?/);
    assert.strictEqual(new URL(signedOut.page.url()).searchParams.get("returnTo"), "/admin/brand-review.html#assets_submitted");
  },

  async "fits a phone"(browser) {
    const { page } = await open(browser, { viewport: PHONE });
    await loaded(page);
    // Not the header (its closed menu waits off screen) or the tab strip (it scrolls).
    const tooWide = await page.$$eval("main > :not(#header):not(.review-queues) *", (els) => els
      .filter((el) => el.offsetWidth && el.getBoundingClientRect().right > innerWidth).map((el) => el.className || el.tagName)
      .filter((label) => !/^(THEAD|TH|TR|review-col-action)$/.test(label)));
    assert.deepStrictEqual(tooWide, [], "nothing runs off the side");
    await shot(page, `brands-phone-${browser.browserType().name()}`);
    await openBrand(page, "samplea");
    const panel = await page.$eval("#review-panel", (el) => ({ extra: el.scrollWidth - el.clientWidth, width: el.offsetWidth }));
    assert.deepStrictEqual(panel, { extra: 0, width: 390 });
    const button = await page.$eval('[data-action="approved"]', (el) => el.getBoundingClientRect().toJSON());
    assert.ok(button.bottom <= PHONE.height && button.height >= 44, "buttons stay on screen");
    await shot(page, `brands-phone-panel-${browser.browserType().name()}`);
    await page.keyboard.press("Escape");
    await openBrand(page, "samplec");
    assert.strictEqual(await page.$eval("#review-panel", (el) => el.scrollWidth - el.clientWidth), 0, "the images fit the panel");
    await shot(page, `brands-phone-images-${browser.browserType().name()}`);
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
  console.log(failed ? `${failed} failed` : "Brand Review check passed");
  process.exit(failed ? 1 : 0);
})();
