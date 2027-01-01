// Puts a listing's name, description and price into product.html before it is
// sent. Crawlers read the raw HTML, and the page's own script only fills these
// in later, so without this every product looks the same to them.
const { canPurchase } = require('../public/js/core/inventory.mjs');
const SITE_URL = "https://www.hexxo.store";

// Listing text is typed by sellers, so everything going into HTML is escaped.
const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);

const productUrl = (id) => `${SITE_URL}/shop/product.html?id=${encodeURIComponent(id)}`;

function productImages(listing) {
  return (Array.isArray(listing.images) ? listing.images : [])
    .filter((image) => typeof image?.url === "string" && /^https:\/\//.test(image?.url))
    .sort((a, b) => Number(b.isPrimary === true) - Number(a.isPrimary === true))
    .map((image) => image.url);
}

function renderProductPage(template, id, listing) {
  const name = String(listing.productName || "Product").trim();
  const description = String(listing.description || "").trim();
  const url = productUrl(id);
  const price = Number(listing.listingPrice) > 0 ? Number(listing.listingPrice).toFixed(2) : null;

  // Collectibles keep their sub-type ("Trading Cards") in `size`.
  const size = listing.size && (listing.category === "collectibles" ? listing.size : `size ${listing.size}`);
  const details = [listing.brand, size, listing.condition].filter(Boolean).join(", ");
  const summary = [
    `${name} on Hexxo.`,
    details && `${details}.`,
    price && `$${price} with free shipping.`,
    description,
  ].filter(Boolean).join(" ").slice(0, 300);

  const images = productImages(listing);

  const condition = `https://schema.org/${listing.condition === "new" ? "NewCondition" : "UsedCondition"}`;
  // JSON.stringify drops the undefined fields.
  const productData = {
    "@context": "https://schema.org",
    "@type": "Product",
    name,
    description: description || summary,
    url,
    sku: id,
    image: images.length ? images : undefined,
    brand: listing.brand ? { "@type": "Brand", name: listing.brand } : undefined,
    category: listing.category || undefined,
    color: listing.color || undefined,
    size: (listing.category !== "collectibles" && listing.size) || undefined,
    itemCondition: condition,
    offers: price
      ? { "@type": "Offer", url, price, priceCurrency: "USD", availability: canPurchase(listing) ? "https://schema.org/InStock" : "https://schema.org/OutOfStock", itemCondition: condition }
      : undefined,
  };

  const head = [
    `<title>${escapeHtml(name)} | Hexxo</title>`,
    `<meta name="description" content="${escapeHtml(summary)}">`,
    `<link rel="canonical" href="${escapeHtml(url)}">`,
    `<meta property="og:type" content="product">`,
    `<meta property="og:site_name" content="Hexxo">`,
    `<meta property="og:title" content="${escapeHtml(name)}">`,
    `<meta property="og:description" content="${escapeHtml(summary)}">`,
    `<meta property="og:url" content="${escapeHtml(url)}">`,
    ...(images.length ? [`<meta property="og:image" content="${escapeHtml(images[0])}">`] : []),
    `<meta name="twitter:card" content="${images.length ? "summary_large_image" : "summary"}">`,
    // "<" is escaped so seller text can't close the script tag.
    `<script type="application/ld+json">${JSON.stringify(productData).replace(/</g, "\\u003c")}</script>`,
  ].join("\n    ");

  // product.js overwrites the body fields with the same values once it runs.
  // Replacements are functions because "$1" in a string one is a match reference.
  return [
    ["<title>Hexxo : Product</title>", head],
    ['<h1 class="prod-title"></h1>', `<h1 class="prod-title">${escapeHtml(name)}</h1>`],
    ['<p class="prod-price" aria-label="Price"></p>', `<p class="prod-price" aria-label="Price">${price ? `$${price}` : ""}</p>`],
    ['<p class="detail-text" id="detail-product"></p>', `<p class="detail-text" id="detail-product">${escapeHtml(description || "No description provided.")}</p>`],
  ].reduce((html, [slot, filled]) => html.replace(slot, () => filled), template);
}

// listings: [{ id, updatedAt: Date | undefined }]
function renderProductSitemap(listings) {
  const urls = listings.map(({ id, updatedAt }) => {
    const lastmod = updatedAt ? `<lastmod>${updatedAt.toISOString()}</lastmod>` : "";
    return `  <url><loc>${escapeHtml(productUrl(id))}</loc>${lastmod}</url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join("\n")}
</urlset>
`;
}

module.exports = { SITE_URL, productImages, productUrl, escapeHtml, renderProductPage, renderProductSitemap };
