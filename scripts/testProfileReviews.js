// Run with node scripts/testProfileReviews.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { chromium } = require("playwright");

async function test(browser) {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  const html = fs.readFileSync("public/account/profile.html", "utf8");
  let reviews = [];
  const preview = process.env.REVIEW_PREVIEW;
  await page.route("**/*", route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/api/profile/reviews") {
      assert.equal(route.request().headers().authorization, "Bearer test");
      return route.fulfill({ json: {reviews} });
    }
    if (preview && /^https:\/\/(cdnjs.cloudflare.com|fonts.googleapis.com|fonts.gstatic.com|rsms.me)\//.test(route.request().url())) return route.continue();
    if (pathname === "/profile") return route.fulfill({
      contentType: "text/html",
      body: html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    });
    if (pathname === "/js/api/firebase-client.js") return route.fulfill({
      contentType: "text/javascript",
      body: `export const auth = {currentUser:{getIdToken: async () => "test"}}, db = {}, doc = (_, collection, id) => collection + "/" + id;
        export function onSnapshot(path, callback) {
          window.profilePath = path;
          window.updateRatings = ratings => callback({data: () => ({ratings})});
        }`
    });
    if (pathname === "/js/pages/profile/reviews.js" || pathname.startsWith("/css/") && fs.existsSync("public" + pathname) ||
        pathname === "/images/default-avatar.svg" || pathname === "/images/profilePic_test.jpg") {
      return route.fulfill({ path: "public" + pathname });
    }
    return route.abort();
  });
  await page.goto("https://local.test/profile");
  await page.evaluate(async () => {
    const { initReviews } = await import("/js/pages/profile/reviews.js");
    initReviews({ userId: "seller" });
  });
  const summary = page.locator("#review-content .review-wrapper");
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
  assert.equal(await page.textContent("#rating-count-5"), "1 review");
  assert.equal(await page.textContent("#rating-count-1"), "0 reviews");
  await page.evaluate(() => updateRatings({ ratingCount: { 4: 1, 5: 1 } }));
  assert.equal(await page.textContent("#current-rating"), "4.5");
  assert.equal(await summary.locator(".fa-star-half-stroke").count(), 1);
  assert.equal(await summary.locator('[data-rating="5"]').evaluate(el => el.style.width), "50%");

  await page.evaluate(() => updateRatings({ metrics: { totalRatings: 2, averageRating: 3 } }));
  assert.equal(await page.textContent("#average-rating"), "3.0");
  assert.equal(await summary.locator(".rating-breakdown").evaluate(el => el.hidden), true);
  await page.evaluate(() => updateRatings({ ratingCount: {} }));
  assert.equal(await summary.evaluate(el => el.hidden), true);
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
    await page.setViewportSize({ width, height: 1000 });
    const panel = page.locator("#review-content");
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "Review overflow at " + width);
    if (preview && width !== 320) {
      await page.evaluate(() => document.fonts.ready);
      await panel.evaluate(el => el.scrollIntoView({block: "center", behavior: "instant"}));
      await panel.screenshot({path: preview + "/buyer-reviews-" + width + ".png"});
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
  console.log("Profile review checks passed");
}

(async () => {
  const browser = await chromium.launch();
  try { await test(browser); } finally { await browser.close(); }
})();
