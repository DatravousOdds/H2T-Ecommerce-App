// Browser check for the Settings and Notifications tabs: node scripts/checkSettingsTab.js
// Firebase and the newsletter API are faked and outside requests blocked, so no email is sent.
// SETTINGS_PREVIEW=<folder> also saves screenshots.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium, webkit } = require("playwright");

const PUBLIC = path.join(__dirname, "../public");
const SITE = "http://settings.test";
const names = fs.readFileSync(path.join(PUBLIC, "js/api/firebase-client.js"), "utf8")
  .match(/export \{([^}]+)\}/)[1].split(",").map((name) => name.trim()).filter(Boolean);

const firebase = (verified, profile) => {
  const own = {
    onAuthStateChanged: "(auth, next) => { setTimeout(() => next(user)); return () => {}; }",
    onSnapshot: "() => () => {}",
    doc: "(...path) => path",
    getDoc: profile
      ? `async () => ({ exists: () => true, data: () => (${JSON.stringify({ uid: "bob", username: "bob", firstName: "Bob", ...profile })}) })`
      : // The login reads the profile first. Only the tab's own read, after it, fails.
        "async () => { if (window.loginRead) throw new Error('offline'); window.loginRead = true; return { exists: () => true, data: () => ({ uid: 'bob', username: 'bob', firstName: 'Bob' }) }; }",
    getDocs: "async () => ({ docs: [], empty: true, size: 0, forEach() {} })",
    updateDoc: "async (ref, data) => { if (window.failSave) throw new Error('no'); window.profileSave = data; }",
    sendPasswordResetEmail: "async (auth, email) => { if (window.failEmail) throw new Error('no'); window.resetTo = email; }",
    sendEmailVerification: "async () => { window.verifySent = true; }",
  };
  return `const user = { uid: "bob", email: "bob@example.test", emailVerified: ${verified}, getIdToken: async () => "x", getIdTokenResult: async () => ({ claims: {} }) };
    export const app = {}, db = {}, auth = { currentUser: user }, persistenceReady = Promise.resolve();
    ${names.map((name) => `export const ${name} = ${own[name] ?? "() => ({})"};`).join("\n")}`;
};

async function open(browser, { verified, width = 1440, api, tab = "settings", profile = {} }) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(8000);
  await page.route("**/*", (route) => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== SITE) return process.env.SETTINGS_PREVIEW && /font|inter/.test(route.request().url()) ? route.continue() : route.abort();
    if (pathname === "/js/api/firebase-client.js") return route.fulfill({ contentType: "text/javascript", body: firebase(verified, profile) });
    if (pathname === "/api/newsletter") return api(route);
    if (pathname === "/countries" || pathname === "/states") return route.fulfill({ json: { data: [{ iso2: "US", country: "United States", states: [] }] } });
    const file = path.join(PUBLIC, pathname === "/profile" ? "account/profile.html" : pathname);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, json: {} });
    return route.fulfill({ path: file });
  });
  await page.goto(`${SITE}/profile?tab=${tab}`);
  if (tab === "settings") await page.waitForSelector("#change-password-btn:enabled");
  return page;
}

const preview = async (page, name) => {
  if (!process.env.SETTINGS_PREVIEW) return;
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(process.env.SETTINGS_PREVIEW, `${name}.png`), fullPage: true });
};
const has = (page, selector, text) => page.waitForFunction(([s, t]) => document.querySelector(s).textContent.includes(t), [selector, text]);

async function check(browser) {
  const noApi = () => assert.fail("an unverified email must not call the newsletter API");

  // Email not verified: a red button in place of the switch.
  let page = await open(browser, { verified: false, api: noApi });
  assert(await page.isVisible("#verify-email-btn"));
  assert(!await page.isVisible("#newsletter-row .toggle"));
  await preview(page, "unverified-desktop");
  await page.click("#verify-email-btn");
  await has(page, "#newsletter-text", "Link sent to bob@example.test");
  assert(await page.evaluate(() => window.verifySent));
  assert.equal(await page.textContent("#verify-email-btn"), "Send again");

  // Password: a failed send says so and can be retried.
  await page.evaluate(() => { window.failEmail = true; });
  await page.click("#change-password-btn");
  await has(page, "#password-row .settings__text", "Couldn't send");
  await page.evaluate(() => { window.failEmail = false; });
  await page.click("#change-password-btn");
  await has(page, "#password-row .settings__text", "Link sent to bob@example.test");
  assert.equal(await page.evaluate(() => window.resetTo), "bob@example.test");
  await page.close();

  // Verified: the saved choice loads, a change saves, and a failed save goes back.
  let fail = false;
  const posts = [];
  const api = (route) => {
    if (fail) return route.fulfill({ status: 503, json: {} });
    if (route.request().method() === "GET") return route.fulfill({ json: { enabled: true } });
    posts.push(route.request().postDataJSON());
    return route.fulfill({ json: posts.at(-1) });
  };
  page = await open(browser, { verified: true, api });
  await page.waitForSelector("#notif-newsletter:enabled");
  assert(await page.isChecked("#notif-newsletter"));
  assert(!await page.isVisible("#verify-email-btn"));
  await page.click("#newsletter-row .toggle");
  await has(page, "#newsletter-saved", "Saved");
  assert.deepEqual(posts, [{ enabled: false }]);
  assert.deepEqual(await page.evaluate(() => window.profileSave), { "appSettings.newsletter": false });
  fail = true;
  await page.click("#newsletter-row .toggle");
  await has(page, "#newsletter-text", "Couldn't save");
  assert(!await page.isChecked("#notif-newsletter"));
  await preview(page, "save-failed-desktop");
  await page.close();

  // Can't load the choice: the switch stays off limits rather than showing a guess.
  page = await open(browser, { verified: true, api });
  await has(page, "#newsletter-text", "Couldn't load");
  assert(await page.isDisabled("#notif-newsletter"));
  await page.close();

  // Even spacing, readable text and no sideways scroll at every width.
  for (const width of [320, 390, 768, 1000, 1440]) {
    page = await open(browser, { verified: false, width, api: noApi });
    const gap = width > 768 ? 24 : 16;
    const found = await page.evaluate(() => {
      const box = (el) => el.getBoundingClientRect();
      const tab = box(document.querySelector("#settings"));
      const cards = [...document.querySelectorAll("#settings .settings__card")];
      return {
        left: box(cards[0]).left - tab.left,
        right: innerWidth - box(cards[0]).right,
        title: box(cards[0]).top - box(document.querySelector("#settings .settings__title")).bottom,
        between: cards.slice(1).map((card, i) => box(card).top - box(cards[i]).bottom),
        padding: cards.map((card) => getComputedStyle(card).padding),
        text: getComputedStyle(document.querySelector("#settings .settings__text")).color,
        buttons: [...document.querySelectorAll("#settings .btn")].map((b) => getComputedStyle(b).backgroundColor),
        tall: [...document.querySelectorAll("#settings .btn, .settings__select")].every((b) => box(b).height >= 44),
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    assert.deepEqual(found, {
      left: gap, right: gap, title: gap, between: [gap, gap], padding: Array(3).fill(`${gap}px`),
      text: "rgb(89, 89, 89)", buttons: ["rgb(7, 7, 7)", "rgb(243, 12, 30)"], tall: true, overflow: false,
    }, `at ${width}px`);
    await preview(page, `unverified-${width}`);
    await page.close();
  }
}

async function checkNotifications(browser) {
  const tab = "notification";
  const api = (route) => route.fulfill({ json: { enabled: true } });
  const ready = (page) => page.waitForSelector("#order-updates:enabled");

  // Never saved: on, because the server sends order updates by default.
  let page = await open(browser, { verified: true, api, tab });
  await ready(page);
  assert(await page.isChecked("#order-updates"));
  // Nothing else sends yet, so nothing else can be switched.
  assert.equal(await page.locator("#notification :is(input, button, select)").count(), 1);
  assert.equal(await page.locator("#notification .settings__soon").count(), 9);

  // A change saves. A failed save goes back and says so.
  await page.click("#notification .toggle");
  await has(page, "#notification .settings__saved", "Saved");
  assert.deepEqual(await page.evaluate(() => window.profileSave), { "notificationPreferences.orderUpdates": false });
  await page.evaluate(() => { window.failSave = true; });
  await page.click("#notification .toggle");
  await has(page, "#order-updates-text", "Couldn't save");
  assert(!await page.isChecked("#order-updates"));
  await page.close();

  // Turned off earlier: still off.
  page = await open(browser, { verified: true, api, tab, profile: { notificationPreferences: { orderUpdates: false } } });
  await ready(page);
  assert(!await page.isChecked("#order-updates"));
  await page.close();

  // Can't load: the switch stays off limits rather than showing a guess.
  page = await open(browser, { verified: true, api, tab, profile: null });
  await has(page, "#order-updates-text", "Couldn't load");
  assert(await page.isDisabled("#order-updates"));
  await page.close();

  for (const width of [320, 390, 768, 1000, 1440]) {
    page = await open(browser, { verified: true, width, api, tab });
    await ready(page);
    const gap = width > 768 ? 24 : 16;
    const found = await page.evaluate(() => {
      const box = (el) => el.getBoundingClientRect();
      const tab = document.querySelector("#notification");
      const cards = [...tab.querySelectorAll(".settings__card")];
      return {
        left: box(cards[0]).left - box(tab).left,
        right: innerWidth - box(cards[0]).right,
        title: box(cards[0]).top - box(tab.querySelector(".settings__title")).bottom,
        between: cards.slice(1).map((card, i) => box(card).top - box(cards[i]).bottom),
        padding: cards.map((card) => getComputedStyle(card).padding),
        tall: [...tab.querySelectorAll("label")].every((label) => box(label).height >= 44),
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    assert.deepEqual(found, {
      left: gap, right: gap, title: gap, between: [gap, gap], padding: Array(3).fill(`${gap}px`),
      tall: true, overflow: false,
    }, `notifications at ${width}px`);
    await preview(page, `notifications-${width}`);
    await page.close();
  }
}

async function run(engine) {
  const browser = await engine.launch();
  try {
    await Promise.all([check(browser), checkNotifications(browser)]);
    console.log(`${engine.name()}: settings and notifications tabs OK`);
  } finally { await browser.close(); }
}

Promise.all([chromium, webkit].map(run)).catch((error) => { console.error(error); process.exitCode = 1; });
