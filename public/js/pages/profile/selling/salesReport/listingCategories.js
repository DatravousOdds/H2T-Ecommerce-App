// "Your listings by category" on the Analytics tab. products.js passes in the
// listings it already loaded, again after every pause or delete.
import { escapeHtml } from "../../../../core/escapeHtml.js";

// [name, count] pairs for listings on sale now, biggest first. Same "active"
// rule as the Products tab, so the counts add up to its Active Listings card.
export function countByCategory(listings) {
  const counts = new Map();
  for (const { status, category } of listings) {
    if (status !== "active") continue;
    const slug = String(category || "other").trim().toLowerCase();
    const name = slug.charAt(0).toUpperCase() + slug.slice(1);
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export function renderListingCategories(listings) {
  const rows = countByCategory(listings);
  const most = rows[0]?.[1];
  document.getElementById("analytics-categories").innerHTML = rows.length
    ? rows.map(([name, count]) => `
        <li>
          <span>${escapeHtml(name)}</span>
          <span class="category-bar" aria-hidden="true"><span style="width: ${(count / most) * 100}%"></span></span>
          <span>${count} ${count === 1 ? "item" : "items"}</span>
        </li>`).join("")
    : `<li class="category-note">Nothing for sale right now. List an item and it will show here.</li>`;
}

export function showListingCategoriesUnavailable() {
  document.getElementById("analytics-categories").innerHTML =
    `<li class="category-note">Unable to load your listings. Please reload the page.</li>`;
}
