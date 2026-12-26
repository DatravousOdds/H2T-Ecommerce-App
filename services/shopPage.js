// Puts real listings into a shop page before it is sent. Crawlers read the raw
// HTML, where the grid is otherwise empty until the page's script runs.
const { escapeHtml } = require("./productPage");

// Same markup as displayProducts() in public/js/core/global.js, which redraws
// these cards once it runs; keep the two in step or the grid will jump. Price
// changes are left for that redraw.
// `tag` is extra markup for the photo's corner; only the release calendar uses it.
function productCard(listing, tag = "") {
  const name = escapeHtml(listing.productName || "Product");
  const isCollectible = listing.category === "collectibles";
  const sizeOrBrand = isCollectible ? listing.brand : listing.size;
  const meta = [sizeOrBrand && (isCollectible ? sizeOrBrand : `Size ${sizeOrBrand}`), listing.condition].filter(Boolean);
  const badge = listing.authenticated ? "Authenticity Guarantee" : listing.authenticationEligible ? "Authenticity Check" : null;
  const photo = listing.images?.[0]?.url;

  // The onclick covers taps on the photo until the page's script takes over.
  return `
          <div class="pro" onclick="if(!event.target.closest('a'))location.href=this.querySelector('a').href">
            <div class="product-image">${tag}
              <div class="liked"><i class="fa-regular fa-heart"></i><span class="favorites-count"></span></div>
              ${/^https:\/\//.test(photo) ? `<img src="${escapeHtml(photo)}" class="image-custom" alt="${name}" loading="lazy" />` : ""}
            </div>
            <div class="des">
              <div class="price-description">
                <p class="product-name"><a href="/shop/product.html?id=${encodeURIComponent(listing.id)}">${name}</a></p>
                ${sizeOrBrand ? `<p class="pro-meta">${escapeHtml(meta.join(" | "))}</p>` : ""}
                <div class="pro-price">
                  <div class="price-list">
                    <span class="listing-price">$${Number(listing.listingPrice || 0).toFixed(2)}</span>
                    <span class="shipping-note">+ Free shipping</span>
                  </div>
                </div>
                ${badge ? `<div class="auth-badge auth-badge--card"><img src="/images/hexxo_auth_badge.png" alt=""><span>${badge}</span></div>` : ""}
              </div>
            </div>
          </div>`;
}

function renderShopPage(template, listings, cardTag = () => "") {
  if (!listings.length) return template;

  const count = `${listings.length} result${listings.length === 1 ? "" : "s"}`;
  // Replacements are functions because "$1" in a string one is a match reference.
  return template
    .replace(/(<div class="product-grid" id="productsContainer">)[\s\S]*?(<\/div>)/, (_, open, close) => `${open}${listings.map(listing => productCard(listing, cardTag(listing))).join("")}\n        ${close}`)
    .replace(/(id="pageResults">)[^<]*/, (_, open) => `${open}${count}`);
}

module.exports = { renderShopPage };
