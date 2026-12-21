// Browser check for the Account page list and the phone tab bar:
//   node scripts/checkAccountPage.js
// Runs in your installed Chrome and in Safari's engine (npx playwright install webkit).
// Firebase is faked and every outside request is blocked, so no real data is touched.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { chromium, webkit } = require("playwright");

const PUBLIC = path.join(__dirname, "../public");
const SITE = "http://account.test";
const PAGES = { "/": "index.html", "/profile": "account/profile.html", "/shop/": "shop/shop.html", "/mens": "shop/mens.html", "/contact": "static/contact.html" };
const PHONE = { width: 390, height: 844 };
const SIDEWAYS = { width: 844, height: 390 };
const TABLET = { width: 1024, height: 768 };
const COMPUTER = { width: 1440, height: 900 };
const BOB = { uid: "bob", firstName: "Bob", lastName: "Jones", username: "bob" };
const AMY = { firstName: "Amy", lastName: "Earlier", username: "amy" };

// Same exports as the real file. holdLogin waits for finishLogin() in the page.
const exported = fs.readFileSync(path.join(PUBLIC, "js/api/firebase-client.js"), "utf8")
  .match(/export \{([^}]+)\}/)[1].split(",").map((name) => name.trim()).filter(Boolean);
const fakeFirebase = (person, holdLogin) => {
  const own = {
    onAuthStateChanged: "(auth, next) => { setTimeout(() => next(user)); return () => {}; }",
    onSnapshot: "(query, next) => { setTimeout(() => next(none)); return () => {}; }",
    getDoc: "async () => ({ exists: () => !!person, data: () => person })",
    getDocs: "async () => none",
    Timestamp: "{ now: () => ({ toDate: () => new Date() }), fromDate: (date) => ({ toDate: () => date }) }",
  };
  return `const person = ${JSON.stringify(person)};
    const user = person && { uid: person.uid, email: "test@example.test", getIdToken: async () => "x", getIdTokenResult: async () => ({ claims: { admin: person.admin } }) };
    const none = { docs: [], empty: true, size: 0, forEach() {} };
    export const app = {}, db = {}, auth = { currentUser: user };
    export const persistenceReady = ${holdLogin ? "new Promise((done) => (window.finishLogin = done))" : "Promise.resolve()"};
    ${exported.map((name) => `export const ${name} = ${own[name] ?? "() => ({})"};`).join("\n")}`;
};

async function open(browser, viewport, { person = BOB, holdLogin = false, slowFade = false } = {}) {
  const context = await browser.newContext({ viewport });
  context.setDefaultTimeout(15000);
  await context.route("**/*", (route) => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== SITE) return route.abort();
    if (pathname === "/js/api/firebase-client.js") return route.fulfill({ contentType: "text/javascript", body: fakeFirebase(person, holdLogin) });
    if (pathname === "/countries" || pathname === "/states") return route.fulfill({ json: { data: [{ iso2: "US", country: "United States", states: [] }] } });
    const file = path.join(PUBLIC, PAGES[pathname] || pathname);
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, json: {} });
    if (slowFade && pathname === "/css/global.css") {
      const slow = "::view-transition-group(*),::view-transition-old(*),::view-transition-new(*){animation-duration:20s!important}";
      return route.fulfill({ contentType: "text/css", body: fs.readFileSync(file, "utf8") + slow });
    }
    return route.fulfill({ path: file });
  });
  return context.newPage();
}

const row = (id) => `.tab-btn[data-tab="${id}"] a`;
const headerReady = (page) => page.waitForFunction(() => document.querySelector("#header .menu-button") && !document.querySelector("#header").inert);
const profileReady = (page) => page.waitForFunction(() => document.querySelector("#username")?.textContent === "@bob");
const name = (page) => page.textContent(".account-name");
// What a person sees: the address, and the list or the open section.
const screen = (page) => page.evaluate(() => {
  const seen = (el) => el.getClientRects().length > 0;
  const section = [...document.querySelectorAll(".nav-wrapper > .tab")].find(seen)?.id;
  return `${location.pathname}${location.search} ${section || "list"}`;
});
const shows = async (page, expected) => assert.strictEqual(await screen(page), expected);
// Back and Forward finish after the call returns.
const back = async (page) => {
  await page.evaluate(() => new Promise((done) => { addEventListener("popstate", () => setTimeout(done), { once: true }); history.back(); }));
};

const shopList = (page) => page.locator(".shop-sheet");
const markedTab = (page) => page.evaluate(() => {
  const tab = document.querySelector(".tab-bar__mark")?.parentElement;
  return tab?.hasAttribute("aria-current") ? tab.textContent : "none";
});
const openCategory = async (page) => {
  await page.click(".tab-bar__item--shop");
  await page.click('.shop-sheet a[href="/mens"]');
  await page.waitForURL(`${SITE}/mens`);
};
// How the next page is arriving: "slides left", "slides right" or "fades".
const arrival = async (page) => {
  const moving = await page.waitForFunction(() => {
    const names = document.getAnimations().filter((a) => a.effect?.pseudoElement === "::view-transition-new(root)").map((a) => a.animationName);
    if (!names.length) return false;
    if (!names.includes("push-in")) return "fades";
    return getComputedStyle(document.documentElement).getPropertyValue("--push").trim() === "-100%" ? "slides left" : "slides right";
  });
  return moving.jsonValue();
};

const checks = {
  async "Shop opens the category list without leaving the page"(browser) {
    const page = await open(browser, PHONE);
    await page.goto(`${SITE}/`);
    await page.click(".tab-bar__item--shop");
    await shopList(page).waitFor();
    assert.strictEqual(new URL(page.url()).pathname, "/");
    const links = await page.$$eval(".shop-sheet a", (all) => all.map((a) => a.getAttribute("href")));
    assert.deepStrictEqual(links, ["/shop/", "/mens", "/women", "/accessories", "/collectibles", "/releases", "/brands", "/authenticate"]);
    assert.match(await markedTab(page), /Shop/, "the red mark moves to Shop");
    await page.keyboard.press("Escape");
    assert.match(await markedTab(page), /Home/, "and back once the list closes");
  },
  async "category pages are fetched early, once the list opens"(browser) {
    const page = await open(browser, PHONE);
    await page.goto(`${SITE}/`);
    const early = () => page.evaluate(() => {
      const rule = JSON.parse(document.querySelector('script[type="speculationrules"]').textContent).prefetch[0].where.selector_matches;
      return [...document.querySelectorAll(rule)].filter((el) => el.getClientRects().length && el.closest(".shop-sheet")).length;
    });
    assert.strictEqual(await early(), 0);
    await page.click(".tab-bar__item--shop");
    assert.strictEqual(await early(), 8);
  },
  async "the Shop list closes on a second tap, Escape or another tab"(browser) {
    const page = await open(browser, PHONE);
    await page.goto(`${SITE}/profile`);
    const shop = ".tab-bar__item--shop";
    await page.click(shop);
    await shopList(page).waitFor();
    await page.click(shop);
    await shopList(page).waitFor({ state: "hidden" });
    await page.click(shop);
    await page.keyboard.press("Escape");
    await shopList(page).waitFor({ state: "hidden" });
    await page.click(shop);
    await page.click('.tab-bar a[href="/"]');
    await page.waitForURL(`${SITE}/`);
  },
  async "a category opens its page and shows as current"(browser) {
    const page = await open(browser, PHONE);
    await page.goto(`${SITE}/`);
    await page.click(".tab-bar__item--shop");
    await page.click('.shop-sheet a[href="/mens"]');
    await page.waitForURL(`${SITE}/mens`);
    await page.click(".tab-bar__item--shop");
    assert.strictEqual(await page.getAttribute('.shop-sheet [aria-current="page"]', "href"), "/mens");
  },
  async "a category slides in, and Back slides the open list back"(browser) {
    const page = await open(browser, PHONE, { slowFade: true });
    await page.goto(`${SITE}/`);
    await openCategory(page);
    assert.strictEqual(await arrival(page), "slides left");
    await page.goBack();
    assert.strictEqual(await arrival(page), "slides right");
    assert.ok(await shopList(page).isVisible());
    assert.match(await markedTab(page), /Shop/);
  },
  async "pages not opened from the Shop list still fade"(browser) {
    const page = await open(browser, PHONE, { slowFade: true });
    await page.goto(`${SITE}/`);
    await openCategory(page);
    await arrival(page); // Chrome doesn't animate away from a page it never drew
    await page.evaluate(() => document.querySelector('.tab-bar a[href="/"]').click());
    await page.waitForURL(`${SITE}/`);
    assert.strictEqual(await arrival(page), "fades");
    await page.goBack();
    await page.waitForURL(`${SITE}/mens`);
    assert.strictEqual(await arrival(page), "fades");
  },
  async "a Shop list closed after Back stays closed"(browser) {
    const page = await open(browser, PHONE);
    await page.goto(`${SITE}/`);
    await openCategory(page);
    await page.goBack();
    await shopList(page).waitFor();
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !history.state.shopList);
    await page.reload();
    assert.strictEqual(await shopList(page).isVisible(), false);
  },
  async "Cmd/Ctrl-click on a category leaves no mark on this page"(browser) {
    const page = await open(browser, PHONE);
    await page.goto(`${SITE}/`);
    await page.click(".tab-bar__item--shop");
    await page.evaluate(() => addEventListener("click", (e) => e.preventDefault()));
    await page.click('.shop-sheet a[href="/mens"]', { modifiers: ["ControlOrMeta"] });
    assert.deepStrictEqual(await page.evaluate(() => [history.state, sessionStorage.getItem("openedFromShopList")]), [null, null]);
  },
  async "computers never see the Shop list"(browser) {
    const page = await open(browser, COMPUTER);
    await page.goto(`${SITE}/`);
    assert.strictEqual(await page.isVisible(".tab-bar"), false);
    await page.evaluate(() => document.querySelector(".shop-sheet")?.showPopover());
    assert.strictEqual(await page.isVisible(".shop-sheet"), false);
  },
  async "login saves whose profile it is"(browser) {
    const page = await open(browser, PHONE);
    await page.goto(`${SITE}/profile`);
    await profileReady(page);
    assert.strictEqual(await page.evaluate(() => localStorage.getItem("userId")), "bob");
    assert.strictEqual(await name(page), "Bob Jones");
  },
  async "an earlier person's name never shows to the next one"(browser) {
    const page = await open(browser, PHONE, { holdLogin: true });
    await page.addInitScript((amy) => { sessionStorage.setItem("profile_amy", amy); localStorage.setItem("userId", "bob"); }, JSON.stringify(AMY));
    await page.goto(`${SITE}/profile`);
    assert.strictEqual(await name(page), "My profile");
  },
  async "the saved name clears when nobody is logged in"(browser) {
    const page = await open(browser, PHONE, { person: null, holdLogin: true });
    await page.goto(`${SITE}/profile`);
    await page.evaluate((amy) => { sessionStorage.setItem("profile_amy", amy); localStorage.setItem("userId", "amy"); }, JSON.stringify(AMY));
    await page.reload();
    assert.strictEqual(await name(page), "Amy Earlier", "a returning person's own name shows right away");
    await page.evaluate(() => finishLogin());
    await page.waitForFunction(() => document.querySelector(".account-name").textContent === "My profile");
    assert.strictEqual(await page.evaluate(() => localStorage.getItem("userId")), null);
  },
  async "Back works after turning the phone sideways"(browser) {
    const page = await open(browser, PHONE);
    await page.goto(`${SITE}/profile`);
    await page.click(row("settings"));
    await page.setViewportSize(SIDEWAYS);
    await back(page);
    await page.setViewportSize(PHONE);
    await shows(page, "/profile list");
  },
  async "a section opened sideways keeps its address upright"(browser) {
    const page = await open(browser, SIDEWAYS);
    await page.goto(`${SITE}/profile`);
    await page.click(row("purchases"));
    await page.setViewportSize(PHONE);
    await shows(page, "/profile?tab=purchases purchases");
    await page.click(".account-back");
    await shows(page, "/profile list");
  },
  async "a quick click on a computer isn't undone by the login check"(browser) {
    const page = await open(browser, COMPUTER, { holdLogin: true });
    await page.goto(`${SITE}/profile?tab=purchases`);
    await page.click(row("settings"));
    await page.evaluate(() => finishLogin());
    await Promise.all([headerReady(page), profileReady(page)]);
    await shows(page, "/profile?tab=settings settings");
  },
  async "the slide-out menu switches sections without a reload"(browser) {
    const page = await open(browser, TABLET);
    await page.goto(`${SITE}/profile`);
    await headerReady(page);
    await page.evaluate(() => { window.sameLoad = true; document.querySelector('#header .submenu a[data-section="favorites"]').click(); });
    await shows(page, "/profile?tab=favorites favorites");
    assert.ok(await page.evaluate(() => window.sameLoad));
  },
  async "a tap during the page fade reaches a product card"(browser) {
    const page = await open(browser, PHONE, { slowFade: true });
    await page.goto(`${SITE}/shop/`);
    await page.click('.tab-bar a[href="/"]');
    await page.waitForURL(`${SITE}/`);
    await page.waitForFunction(() => document.getAnimations().some((a) => a.effect?.pseudoElement?.startsWith("::view-transition")));
    // Cards open from a click handler on a div, and the icon on top is an SVG.
    await page.evaluate(() => {
      const card = document.createElement("div");
      card.innerHTML = '<svg width="120" height="120"></svg>';
      card.style.cssText = "position:fixed;top:300px;left:100px;z-index:2147483647";
      card.onclick = () => { window.cardTaps = (window.cardTaps || 0) + 1; };
      document.body.append(card);
    });
    await page.mouse.click(160, 360);
    await page.waitForFunction(() => window.cardTaps);
    assert.strictEqual(await page.evaluate(() => window.cardTaps), 1);
  },
  async "the Shipping form updates the name on the list"(browser) {
    const page = await open(browser, PHONE);
    await page.goto(`${SITE}/profile?tab=profile`);
    await profileReady(page);
    await page.evaluate(() => {
      const values = { fname: "Zoe", lname: "Reed", address: "1 Main St", city: "Reno", postal: "89501", phoneNumber: "7755551234", country: "US", state: "Nevada" };
      for (const [field, value] of Object.entries(values)) {
        const input = document.getElementById(`shipping-${field}`);
        if (input.matches("select")) input.append(new Option(value, value));
        input.disabled = false;
        input.value = value;
      }
      document.getElementById("shippingInformation").requestSubmit();
    });
    await page.waitForFunction(() => JSON.parse(sessionStorage.getItem("profile_bob")).firstName === "Zoe");
    await page.evaluate(() => new Promise((done) => setTimeout(done)));
    assert.strictEqual(await name(page), "Zoe Reed");
  },
  async "See all reviews adds no extra Back step"(browser) {
    const page = await open(browser, PHONE);
    await page.goto(`${SITE}/profile`);
    await profileReady(page);
    await page.click(row("profile"));
    const steps = await page.evaluate(() => history.length);
    await page.evaluate(() => document.querySelector("#see-all-reviews a").click());
    assert.ok(await page.isVisible("#reviews-modal"), "the reviews still open");
    assert.strictEqual(await page.evaluate(() => history.length), steps);
  },
  async "phones have the tab bar instead of the menu button"(browser) {
    for (const person of [BOB, null]) {
      const page = await open(browser, PHONE, { person });
      await page.goto(`${SITE}/`);
      await headerReady(page);
      for (const width of [320, 390, 768]) {
        await page.setViewportSize({ width, height: 844 });
        assert.strictEqual(await page.isVisible(".menu-button"), false, `${width}px wide`);
        const [before, after] = await page.evaluate(() => {
          const bag = document.querySelector("#header .cart-link svg").getBoundingClientRect();
          return [bag.left - document.querySelector("#header .input-icon-wrapper").getBoundingClientRect().right, innerWidth - bag.right].map(Math.round);
        });
        assert.strictEqual(before, after, `${width}px wide: even space on both sides of the bag`);
      }
      for (const viewport of [{ width: 769, height: 1024 }, TABLET]) {
        await page.setViewportSize(viewport);
        assert.strictEqual(await page.isVisible(".tab-bar"), false);
        await page.click(".menu-button");
        await page.click(".close-slide-menu");
      }
    }
  },
  async "Contact us sits above Log out on phones only"(browser) {
    const page = await open(browser, PHONE);
    await page.goto(`${SITE}/profile`);
    const lastTwo = await page.$$eval("#left-nav-wrapper .account-label", (all) => all.filter((el) => el.getClientRects().length).slice(-2).map((el) => el.textContent));
    assert.deepStrictEqual(lastTwo, ["Contact us", "Log out"]);
    await page.setViewportSize(COMPUTER);
    assert.strictEqual(await page.isVisible("#contact-row"), false);
    await page.setViewportSize(PHONE);
    await page.click("#contact-row a");
    await page.waitForURL(`${SITE}/contact`);
  },
  async "admins can open every review page, even when the stats fail"(browser) {
    const page = await open(browser, PHONE, { person: { ...BOB, admin: true } });
    await page.goto(`${SITE}/profile`);
    await page.click(row("admin"));
    await page.locator("#admin-error").waitFor();
    const links = await page.$$eval(".admin-review-links a", (all) => all.filter((a) => a.getBoundingClientRect().height >= 44).map((a) => a.getAttribute("href")));
    assert.deepStrictEqual(links, ["authentication", "delivery-confirmation", "order-authentication", "brand"].map((name) => `/admin/${name}-review.html`));
  },
  async "only admins see the review pages"(browser) {
    const page = await open(browser, PHONE);
    await page.goto(`${SITE}/profile?tab=admin`);
    await profileReady(page);
    assert.strictEqual(await page.isVisible(".admin-review-links"), false);
  },
  async "the Account link sits right above its section"(browser) {
    const page = await open(browser, PHONE);
    await page.goto(`${SITE}/profile?tab=purchases`);
    for (const width of [390, 600, 767, 768]) {
      await page.setViewportSize({ width, height: 844 });
      const gap = await page.evaluate(() => document.querySelector("#purchases").getBoundingClientRect().top - document.querySelector(".account-back").getBoundingClientRect().bottom);
      assert.strictEqual(Math.round(gap), 0, `${width}px wide: gap is ${gap}px`);
    }
  },
  async "Cmd/Ctrl-click leaves the current section alone"(browser) {
    const page = await open(browser, COMPUTER);
    await page.goto(`${SITE}/profile`);
    await Promise.all([headerReady(page), profileReady(page)]);
    // Last in line, so the page's own handlers still run. Playwright's WebKit crashes on the new tab.
    await page.evaluate(() => addEventListener("click", (e) => e.preventDefault()));
    await page.click(row("purchases"), { modifiers: ["ControlOrMeta"] });
    await shows(page, "/profile profile");
  },
  async "sections are read in the order they appear"(browser) {
    const page = await open(browser, PHONE);
    await page.goto(`${SITE}/profile`);
    for (const viewport of [PHONE, COMPUTER]) {
      await page.setViewportSize(viewport);
      const [inHtml, onScreen] = await page.evaluate(() => {
        const rows = [...document.querySelectorAll("#left-nav-wrapper li")].filter((el) => el.getClientRects().length);
        const at = (el) => el.getBoundingClientRect();
        const label = (el) => el.dataset.tab || el.id;
        return [rows.map(label), [...rows].sort((a, b) => at(a).top - at(b).top || at(a).left - at(b).left).map(label)];
      });
      assert.deepStrictEqual(inHtml, onScreen, `${viewport.width}px wide`);
    }
  },
};

(async () => {
  let failed = 0;
  // Not Playwright's own Chromium: it never draws the next page when a page fade runs.
  await Promise.all([[chromium, { channel: "chrome" }], [webkit]].map(async ([engine, options]) => {
    const browser = await engine.launch(options);
    // One at a time: with every page open at once, Chrome stops loading them.
    for (const [title, check] of Object.entries(checks)) {
      const error = await check(browser).then(() => null, (reason) => reason);
      await Promise.all(browser.contexts().map((context) => context.close()));
      if (error) failed++;
      console.log(`${error ? "FAIL" : "pass"} ${engine.name()}: ${title}${error ? `\n     ${error.message.split("\n").slice(0, 6).join(" ")}` : ""}`);
    }
    await browser.close();
  }));
  console.log(failed ? `${failed} failed` : "Account page check passed");
  process.exit(failed ? 1 : 0);
})();
