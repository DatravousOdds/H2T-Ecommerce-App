// Self-check for services/productPage.js: node scripts/checkProductPage.js
// Seller-typed text goes into raw HTML there, so the escaping gets a check.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { renderProductPage, renderProductSitemap } = require("../services/productPage");

const template = fs.readFileSync(path.join(__dirname, "../public/shop/product.html"), "utf8");
const listing = {
  status: "active",
  productName: "Jordan 11 Retro Low", description: "Worn twice", listingPrice: 150, brand: "Jordan",
  category: "sneakers", size: "10", condition: "like new", color: null,
  images: [{ url: "https://img.test/b.jpg" }, { url: "https://img.test/a.jpg?x=1&y=2", isPrimary: true }],
};
const productData = (html) => JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]);

// Every slot in the real template is filled
const html = renderProductPage(template, "abc123", listing);
assert(html.includes("<title>Jordan 11 Retro Low | Hexxo</title>"));
assert(html.includes('<h1 class="prod-title">Jordan 11 Retro Low</h1>'));
assert(html.includes('aria-label="Price">$150.00</p>'));
assert(html.includes('id="detail-product">Worn twice</p>'));
assert(html.includes('<link rel="canonical" href="https://www.hexxo.store/shop/product.html?id=abc123">'));
assert(!html.includes("Hexxo : Product"));

const data = productData(html);
assert.strictEqual(data.offers.price, "150.00");
assert.strictEqual(data.offers.priceCurrency, "USD");
assert.strictEqual(data.itemCondition, "https://schema.org/UsedCondition");
assert.deepStrictEqual(data.image, ["https://img.test/a.jpg?x=1&y=2", "https://img.test/b.jpg"]);
assert(!("color" in data));

// Seller text can't break out of the title, an attribute, the script tag or the replacement
const nasty = `"><script>alert(1)</script></title> $1 $& $'`;
const hostile = renderProductPage(template, "abc123", { ...listing, productName: nasty, description: nasty, brand: nasty });
assert(!hostile.includes("<script>alert(1)"));
assert.strictEqual(hostile.match(/<script/g).length, html.match(/<script/g).length);
assert.strictEqual(productData(hostile).name, nasty);

// Sparse listings still render, and no price means no offer
const sparse = renderProductPage(template, "abc123", {});
assert(!/undefined|null|NaN/.test(sparse.match(/<title>[\s\S]*?<\/script>/)[0]));
assert(!("offers" in productData(sparse)));

const sitemap = renderProductSitemap([{ id: "abc123", updatedAt: new Date("2026-12-01T00:00:00Z") }, { id: "def456" }]);
assert(sitemap.includes("<loc>https://www.hexxo.store/shop/product.html?id=abc123</loc><lastmod>2026-12-01T00:00:00.000Z</lastmod>"));
assert.strictEqual(sitemap.match(/<url>/g).length, 2);

console.log("product page checks passed");
