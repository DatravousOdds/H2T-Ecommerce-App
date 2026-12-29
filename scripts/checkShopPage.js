// Self-check for services/shopPage.js: node scripts/checkShopPage.js
// Seller-typed text goes into raw HTML there, so the escaping gets a check.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { renderShopPage } = require("../services/shopPage");

const listing = {
  id: "abc123", productName: "Jordan 11 Retro Low", listingPrice: 150, brand: "Jordan", category: "sneakers",
  size: "10", condition: "like new", images: [{ url: "https://img.test/a.jpg?x=1&y=2" }], authenticationEligible: true,
};
const card = (html) => html.match(/id="productsContainer">([\s\S]*)<\/div>/)[1];

// Every real template has the slots
for (const page of ["shop", "mens", "women", "accessories", "collectibles"]) {
  const template = fs.readFileSync(path.join(__dirname, `../public/shop/${page}.html`), "utf8");
  assert(template.includes('<details class="shop-filters">') && template.includes('src="/js/components/filterPanel.js"'), `${page} is missing the filter panel or its script`);
  const html = renderShopPage(template, [listing, { ...listing, id: "def456" }]);
  assert.strictEqual(html.match(/class="pro"/g).length, 2, page);
  assert(html.includes('<a href="/shop/product.html?id=abc123">Jordan 11 Retro Low</a>'), page);
  assert(html.includes('id="pageResults">2 results<'), page);
  assert.strictEqual(html.match(/<div/g).length - html.match(/<\/div>/g).length, template.match(/<div/g).length - template.match(/<\/div>/g).length, `${page} has unbalanced tags`);
  assert.strictEqual(renderShopPage(template, []), template, `${page} with nothing listed stays as it is`);
}

const template = '<div id="pageResults">50 Results</div><div class="product-grid" id="productsContainer"></div>';
const one = renderShopPage(template, [listing]);
assert(one.includes(">1 result<"));
assert(one.includes("Size 10 | like new") && one.includes("$150.00") && one.includes("Authenticity Check"));
assert(renderShopPage(template, [{ ...listing, authenticated: true }]).includes("Authenticity Guarantee"));
assert(card(renderShopPage(template, [{ ...listing, category: "collectibles", size: "Trading Cards", brand: "Pokemon" }])).includes("Pokemon | like new"));

// Seller text can't break out of a tag, an attribute or the replacement
const nasty = `"><script>alert(1)</script> $1 $& $'`;
const hostile = renderShopPage(template, [{ ...listing, id: nasty, productName: nasty, size: nasty, condition: nasty, images: [{ url: "javascript:alert(1)" }] }]);
assert(!hostile.includes("<script") && !hostile.includes("javascript:"));
assert(hostile.includes("&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt; $1 $&amp; $&#39;</a>"));

// Sparse listings still render
assert(!/undefined|null|NaN/.test(renderShopPage(template, [{ id: "abc123" }])));

console.log("shop page checks passed");
