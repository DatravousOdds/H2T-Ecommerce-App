import { escapeHtml } from "./escapeHtml.js";

function slugify(name) {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}


export function brandHref(name) {
  return `/shop/?brand=${encodeURIComponent(slugify(name))}`;
}

// Type-only tile for Upcoming brands without a photo. Seller brand names run
// up to 60 chars, which overflow the card at display size, so long ones get a
// smaller size (24 chars ~ the most that fits in 2-3 lines at full size).
function renderWordmark(name) {
  const longClass = name.length > 24 ? " brand-card__wordmark--long" : "";
  return `<span class="brand-card__wordmark${longClass}" aria-hidden="true">${escapeHtml(name)}</span>`;
}

// The whole card is one <a> and the "Shop the brand" CTA is a <span> inside
// it, not a second link -- nested links are invalid HTML, and one big target
// is easier to tap than a small button over an image.
export function renderUpcomingBrandCard(brand) {
  const name = escapeHtml(brand.name);
  const handle = escapeHtml(brand.founderHandle);
  const category = escapeHtml(brand.category);

  return `
    <a class="brand-card" href="${brandHref(brand.name)}">
      <div class="brand-card__media">
        ${brand.image
          ? `<img src="${escapeHtml(brand.image)}" alt="" width="400" height="500" loading="lazy" decoding="async">`
          : renderWordmark(brand.name)}
      </div>
      ${brand.isNew ? '<span class="brand-card__badge">New</span>' : ""}
      <div class="brand-card__body">
        <p class="brand-card__category">${category}</p>
        <h3 class="brand-card__name">${name}</h3>
        <p class="brand-card__founder">by @${handle}</p>
        <span class="brand-card__cta">Shop the brand <i class="fa-solid fa-arrow-right" aria-hidden="true"></i></span>
      </div>
    </a>
  `;
}

// Featured/sponsor brands: always shown on this page, even with 0 listings.
// Everything else is discovered from real listings and appended below them.
const FEATURED_BRANDS = [
  { name: "Jordan", note: "Sneakers", image: "../images/IMG_2604.jpg", dark: false },
  { name: "Gucci", note: "Apparel", image: "../images/brand_2.jpg", dark: true },
  { name: "Vlone", note: "Apparel", image: "../images/brand_1.jpg", dark: true },
  { name: "Chrome Hearts", note: "Sneakers", image: "../images/chrome_banner_01.jpeg", dark: false },
];


export function brandGrids(names) {
  const counts = new Map();
  const normalize = name => name.toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const raw of names) {
    if (typeof raw !== "string") continue;
    const name = raw.trim();
    const key = normalize(name);
    if (!key) continue;
    if (!counts.has(key)) counts.set(key, { name, count: 0 });
    counts.get(key).count++;
  }

  const featured = FEATURED_BRANDS.map(brand => {
    const key = normalize(brand.name);
    const count = counts.get(key)?.count || 0;
    counts.delete(key);
    const name = escapeHtml(brand.name);
    return `<a href="${brandHref(brand.name)}">
      <div class="brand-banner ${brand.dark ? "black-banner" : ""}" data-brand="${name}">
        <div class="card_text">
          <h2 class="${brand.dark ? "hdr-w-text" : ""}">${name}</h2>
          <p class="total-listings ${brand.dark ? "tl-d-text" : ""}">${count.toLocaleString()} listing${count === 1 ? "" : "s"}</p>
          <p class="card_note">${escapeHtml(brand.note)}</p>
        </div>
        <div class="banner-brand-logo">
          <img src="${brand.image}" alt="${name} Brand">
        </div>
      </div>
    </a>`;
  }).join("");

  const other = [...counts.values()]
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .map(brand => `<a class="brand-tile" href="${brandHref(brand.name)}">
      <span class="brand-tile-name">${escapeHtml(brand.name)}</span>
      <span class="brand-tile-count">${brand.count.toLocaleString()} listing${brand.count === 1 ? "" : "s"}</span>
    </a>`).join("");
  return { featured, other };
}
