// Run with node scripts/testProfileReviews.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { chromium } = require("playwright");

async function test(browser) {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  const html = fs.readFileSync("public/account/profile.html", "utf8");
  let reviews = [];
  let ratingCount = {};
  let requests = 0;
  const preview = process.env.REVIEW_PREVIEW;
  await page.route("**/*", route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/api/profile/reviews") {
      requests++;
      assert.equal(route.request().headers().authorization, "Bearer test");
      return route.fulfill({ json: {reviews, ratingCount} });
    }
    if (preview && /^https:\/\/(cdnjs.cloudflare.com|fonts.googleapis.com|fonts.gstatic.com|rsms.me)\//.test(route.request().url())) return route.continue();
    if (pathname === "/profile") return route.fulfill({
      contentType: "text/html",
      body: html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    });
    if (pathname === "/js/api/firebase-client.js") return route.fulfill({
      contentType: "text/javascript",
      body: `export const auth = {currentUser:{uid:"seller",getIdToken: async () => "test"}}, db = {}, doc = (_, collection, id) => collection + "/" + id;
        export function onAuthStateChanged(auth, callback) {
          window.switchAccount = () => {
            auth.currentUser = { uid: "other", getIdToken: async () => "other" };
            callback(auth.currentUser);
          };
          return () => {};
        }
        export function onSnapshot(path, callback) {
          window.profilePath = path;
          window.updateRatings = ratings => callback({data: () => ({ratings})});
          // Simulate a listener that has not delivered its first snapshot yet.
          return () => { window.updateRatings = null; };
        }`
    });
    if (pathname === "/js/pages/profile/reviews.js" || pathname === "/js/pages/profile/accountList.js" ||
        (pathname.startsWith("/css/") && fs.existsSync("public" + pathname)) ||
        pathname === "/images/default-avatar.svg" || pathname === "/images/profilePic_test.jpg") {
      return route.fulfill({ path: "public" + pathname });
    }
    return route.abort();
  });
  await page.goto("https://local.test/profile");
  await page.evaluate(async () => {
    const { initReviews } = await import("/js/pages/profile/reviews.js");
    await import("/js/pages/profile/accountList.js");
    initReviews({ userId: "seller" });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const summary = page.locator("#review-content .review-wrapper");
  assert.equal(await page.evaluate(() => window.profilePath), undefined, "Hidden profile subscribed to ratings");
  assert.equal(requests, 0);
  const initial = page.waitForResponse("**/api/profile/reviews");
  await page.click('.tab-btn[data-tab="profile"] a');
  await initial;
  await page.locator("#review-status").waitFor();
  assert.equal(await page.evaluate(() => window.profilePath), "userProfiles/seller");
  assert.equal(await page.textContent("#review-status"), "No reviews yet.");
  assert.equal(await summary.evaluate(el => getComputedStyle(el).display), "none");
  assert.doesNotMatch(await page.textContent("#review-content"), /Cleanliness|Safety & Security|Alexander Rity/);

  await page.evaluate(() => updateRatings({
    metrics: { totalRatings: 1, averageRating: 1000 }, ratingCount: { 1: 10 }
  }));
  assert.equal(await page.textContent("#average-rating"), "1.0");
  assert.equal(await page.textContent("#total-ratings"), "10 ratings");
  assert.equal(await summary.locator(".fa-solid").count(), 1);
  assert.equal(await summary.locator('[data-rating="1"]').evaluate(el => el.style.width), "100%");

  await page.evaluate(() => updateRatings({ ratingCount: { 5: 1 } }));
  assert.equal(await page.textContent("#total-ratings"), "1 rating");
  assert.equal(await page.textContent("#rating-count-5"), "1 rating");
  assert.equal(await page.textContent("#rating-count-1"), "0 ratings");
  await page.evaluate(() => updateRatings({ ratingCount: { 4: 1, 5: 1 } }));
  assert.equal(await page.textContent("#current-rating"), "4.5");
  assert.equal(await summary.locator(".fa-star-half-stroke").count(), 1);
  assert.equal(await summary.locator('[data-rating="5"]').evaluate(el => el.style.width), "50%");

  await page.evaluate(() => updateRatings({ metrics: { totalRatings: 2, averageRating: 3 } }));
  assert.equal(await page.textContent("#average-rating"), "3.0");
  assert.equal(await summary.locator(".rating-breakdown").evaluate(el => el.hidden), true);
  // A new star bucket can cover fewer orders than the historical summary.
  await page.evaluate(() => updateRatings({
    metrics: {totalRatings: 3, averageRating: 3.7}, ratingCount: {5: 1}
  }));
  assert.equal(await page.textContent("#total-ratings"), "3 ratings");
  assert.equal(await page.textContent("#average-rating"), "3.7");
  assert.equal(await summary.locator(".rating-breakdown").isVisible(), false);

  // Delivery approval can succeed without a corresponding profile update.
  ratingCount = {4: 1};
  await page.evaluate(() => updateRatings({ ratingCount: {} }));
  await page.waitForFunction(() => document.querySelector("#total-ratings").textContent === "1 rating");
  assert.equal(await summary.isVisible(), true);
  assert.equal(await page.textContent("#average-rating"), "4.0");
  reviews = [{username: "Buyer", rating: 5, comment: "Great", profileImage: ""}];
  ratingCount = {4: 1, 5: 1};
  await page.evaluate(() => updateRatings({ratingCount: {4: 1}}));
  await page.locator(".buyer-review").first().waitFor();
  assert.equal(await page.textContent("#current-rating"), "4.5");
  assert.equal(await page.textContent("#total-ratings"), "2 ratings");
  ratingCount = {};
  reviews = [];
  await page.evaluate(() => updateRatings({ ratingCount: {} }));
  await page.locator("#review-status").waitFor();
  assert.equal(await summary.isVisible(), false);
  reviews = [
    ["maya.k", 5, "The jacket looks exactly like the photos. Even the original tags were still attached.", "/images/profilePic_test.jpg"],
    ["jayden_23", 4, "Took a couple of days to ship, but the seller kept me updated. Sneakers arrived double boxed and in great shape.", ""],
    ["livwears", 5, "Sent me measurements before I ordered. The jeans fit perfectly!", "/images/broken.jpg"],
    ["Buyer", 3, "The tag said <b>large</b>.", ""]
  ].map(([username, rating, comment, profileImage], i) => ({
    username, rating, comment, profileImage, createdAt: Date.UTC(2026, 11, 21 - i * 4, 12)
  }));
  await page.evaluate(() => updateRatings({ ratingCount: { 5: 10, 4: 1, 3: 1 } }));
  const cards = page.locator(".buyer-review");
  await cards.first().waitFor();
  assert.equal(await cards.count(), 3);
  const avatars = cards.locator("img");
  await avatars.first().scrollIntoViewIfNeeded();
  await page.waitForFunction(() => [...document.querySelectorAll(".buyer-review img")].every(img => img.naturalWidth));
  assert.deepEqual(await avatars.evaluateAll(images => images.map(img => img.getAttribute("src"))),
    ["/images/profilePic_test.jpg", "/images/default-avatar.svg", "/images/default-avatar.svg"]);
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 1220 });
    const panel = page.locator("#review-content");
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "Review overflow at " + width);
    const bar = await panel.locator(".rating-bar").first().boundingBox();
    const score = await panel.locator(".review-overall").first().boundingBox();
    assert.ok(score.x - bar.x - bar.width <= 13, "Unexpected gap after rating bar at " + width);
    assert.ok((await page.locator("#buyer-review-sort").boundingBox()).height >= (width < 768 ? 44 : 40));
    assert.equal(await cards.first().locator(".rating-stars").evaluate(el => getComputedStyle(el).fontSize), "14px");
    if (preview && width !== 320) {
      await page.evaluate(() => document.fonts.ready);
      await panel.evaluate(el => el.scrollIntoView({block: "center", behavior: "instant"}));
      await panel.screenshot({path: preview + "/updated-reviews-" + width + ".png"});
    }
  }
  await page.selectOption("#buyer-review-sort", "lowest");
  assert.equal(await cards.first().locator("strong").textContent(), "Buyer");
  assert.equal(await cards.first().locator("p").textContent(), "The tag said <b>large</b>.");
  assert.equal(await cards.locator("p b").count(), 0);
  await page.click("#buyer-review-toggle");
  assert.equal(await cards.count(), 4);
  await page.selectOption("#buyer-review-sort", "highest");
  assert.equal(await cards.first().locator("strong").textContent(), "maya.k");
  await page.click("#buyer-review-toggle");
  assert.equal(await cards.count(), 3);
  reviews = [];
  await page.evaluate(() => updateRatings({ ratingCount: { 5: 1 } }));
  await page.locator("#buyer-reviews").waitFor({state: "hidden"});
  await page.setViewportSize({ width: 390, height: 1100 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  let fail;
  const pending = new Promise(resolve => { fail = resolve; });
  await page.route("**/api/profile/reviews", async route => {
    await pending;
    await route.fulfill({ status: 503 });
  }, { times: 1 });
  await page.evaluate(() => updateRatings({ ratingCount: {5: 10, 4: 1, 3: 1} }));
  const loading = page.locator("#buyer-review-loading");
  await loading.waitFor();
  assert.equal(await loading.locator(".skeleton").first().evaluate(el => getComputedStyle(el).animationName), "none");
  const panel = page.locator("#review-content");
  if (preview) await panel.screenshot({path: preview + "/updated-reviews-loading.png"});
  fail();
  const retry = page.locator("#buyer-review-retry");
  await retry.waitFor();
  if (preview) await panel.screenshot({path: preview + "/updated-reviews-error.png"});
  reviews = [{ username: "avery", rating: 5, comment: "Excellent! ".repeat(80), profileImage: "" }];
  await retry.press("Enter");
  await cards.first().waitFor();
  assert.equal(await retry.isVisible(), false);
  assert.equal(await loading.isVisible(), false);
  assert.equal(await page.textContent("#buyer-review-status"), "");
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  // Stalled token refreshes must time out without dropping the current list.
  await page.clock.install();
  await page.evaluate(async () => {
    const { auth } = await import("/js/api/firebase-client.js");
    const original = auth.currentUser.getIdToken;
    auth.currentUser.getIdToken = () => new Promise(resolve => {
      window.restoreToken = () => {
        auth.currentUser.getIdToken = original;
        resolve("test");
      };
    });
    updateRatings({ratingCount: {5: 11}});
  });
  const beforeTimeout = requests;
  await page.clock.fastForward(21000);
  await retry.waitFor();
  assert.equal(await cards.count(), 1);
  assert.equal(await retry.isEnabled(), true);
  await page.evaluate(() => restoreToken());
  await retry.click();
  await retry.waitFor({state: "hidden"});
  assert.equal(requests, beforeTimeout + 1, "A late token must not start another request");

  // A newer rating change or account switch cancels any pending response.
  async function checkCancellation(count, action) {
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await page.route("**/api/profile/reviews", async route => {
      await held;
      await route.fulfill({json: {reviews}});
    }, {times: 1});
    const started = page.waitForRequest("**/api/profile/reviews");
    await page.evaluate(n => updateRatings({ratingCount: {5: n}}), count);
    await started;
    const cancelled = page.waitForEvent("requestfailed", req => req.url().endsWith("/api/profile/reviews"));
    await page.evaluate(action);
    release();
    await cancelled;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  await checkCancellation(12, () => updateRatings({ratingCount: {5: 13}}));
  await page.waitForFunction(() => document.querySelector("#buyer-review-status").textContent === "");
  assert.equal(await cards.count(), 1);
  assert.equal(await retry.isVisible(), false);
  await checkCancellation(14, () => switchAccount());
  assert.equal(await cards.count(), 0);
  assert.equal(await summary.isVisible(), false);
  assert.equal(await page.evaluate(() => window.updateRatings), null);
  console.log("Profile review checks passed");
}

(async () => {
  const browser = await chromium.launch();
  try { await test(browser); } finally { await browser.close(); }
})();
