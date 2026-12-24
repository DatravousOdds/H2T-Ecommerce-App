import { checkUserStatus } from '../auth/auth.js';
import { db, collection, where, query, getDocs } from '../api/firebase-client.js';
import { initCartDrawer } from '../components/cartDrawer.js';
import { fetchUpcomingBrands } from '../core/upcomingBrands.js';
import { brandGrids, renderUpcomingBrandCard } from '../core/brandCards.js';

initCartDrawer();
checkUserStatus();

// The home carousel's "View all" lands here, so this shows the full list
// (no 7-card cap) using the same card renderer, keeping both looks in sync.
// The section starts hidden and only appears once a brand is published.
async function renderUpcomingBrands() {
  const section = document.getElementById("upcoming");
  const grid = document.getElementById("upcomingBrandGrid");
  if (!section || !grid || grid.childElementCount) return;

  const brands = await fetchUpcomingBrands();
  if (brands.length === 0) return;

  grid.innerHTML = brands
    .map((brand) => `<li>${renderUpcomingBrandCard(brand)}</li>`)
    .join("");
  section.hidden = false;

  // The browser's own #upcoming jump ran while the section was still hidden
  // (nothing to scroll to), so redo it now that it exists
  if (location.hash === "#upcoming") section.scrollIntoView();
}

renderUpcomingBrands();

function renderBrandTileSkeletons(grid, count = 8) {
  if (!grid) return;
  grid.innerHTML = Array.from({ length: count }, () => `
    <div class="brand-tile skeleton-item">
      <span class="skeleton skeleton-line medium"></span>
      <span class="skeleton skeleton-line short"></span>
    </div>
  `).join("");
}

async function loadBrands() {
  const featuredGrid = document.getElementById("featuredBrandGrid");
  const allBrandsSection = document.getElementById("all-brands");
  const allBrandsGrid = document.getElementById("allBrandsGrid");

  if (featuredGrid.childElementCount) return;
  renderBrandTileSkeletons(allBrandsGrid);

  try {
    const q = query(collection(db, "listings"), where("status", "==", "active"));
    const querySnapshot = await getDocs(q);

    const { featured, other } = brandGrids(querySnapshot.docs.map(doc => doc.data().brand));
    featuredGrid.innerHTML = featured;
    allBrandsGrid.innerHTML = other;
    allBrandsSection.hidden = !other;
  } catch (error) {
    console.error("Error loading brands:", error);
  }
}

loadBrands();
