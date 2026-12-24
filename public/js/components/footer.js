import { db, collection, query, where, orderBy, limit, getDocs } from '../api/firebase-client.js';
import { isReleaseLive } from '../core/global.js';

// Same query/live-filter as home.js's justDropped() -- limit(7) rather than
// 5 for the same reason: isReleaseLive() can still exclude a few (scheduled-
// but-not-yet-live drops), so overfetching a little keeps this from
// regularly coming up short of 5 real items.
async function fetchNewReleases() {
  try {
    const q = query(
      collection(db, "listings"),
      where("status", "==", "active"),
      orderBy("createdAt", "desc"),
      limit(7)
    );

    const snapshot = await getDocs(q);
    return snapshot.docs
      .filter(doc => isReleaseLive(doc.data()))
      .slice(0, 5)
      .map(doc => ({ id: doc.id, productName: doc.data().productName || "Untitled listing" }));
  } catch (error) {
    console.error("Error fetching new releases for footer:", error);
    return [];
  }
}

const createFooter = async () => {
  const footer = document.querySelector("footer");
  if (!footer) return;

  footer.innerHTML = `
    <div class="col">
      <h4>Shop</h4>
      <a href="/releases" data-releases>View all releases</a>
      <a href="/accessories">Accessories</a>
    </div>

    <div class="col">
      <div class="follow">
        <h4>Follow Us</h4>
        <div class="icon">
          <a href="https://x.com/hexxostore?s=11" target="_blank" rel="noopener noreferrer" aria-label="Hexxo on X"><i class="fab fa-twitter"></i></a>
          <a href="https://www.instagram.com/hexxo.store" target="_blank" rel="noopener noreferrer" aria-label="Hexxo on Instagram"><i class="fab fa-instagram"></i></a>
          <a href="https://www.tiktok.com/@hexxo.shop" target="_blank" rel="noopener noreferrer" aria-label="Hexxo on TikTok"><i class="fa-brands fa-tiktok"></i></a>
          <a href="https://www.linkedin.com/company/hexxo.store/" target="_blank" rel="noopener noreferrer" aria-label="Hexxo on LinkedIn"><i class="fab fa-linkedin-in" aria-hidden="true"></i></a>
        </div>
      </div>
    </div>

    <!-- gird-container-3 -->
    <div class="col">
      <h4>Company</h4>
      <a href="/about">About Us</a>
      <a href="/how-it-works">How It Works</a>
      <a href="/authenticate">Authentication</a>
    </div>

    <!-- gird-container-4 -->
    <div class="col">
      <h4>Help</h4>
      <a href="/contact">Contact Us</a>
      <a href="/terms">Terms of Service</a>
      <a href="/privacy">Privacy Policy</a>
    </div>

    <div class="col">
      <h4>Sell</h4>
      <a href="/seller">Sell on Hexxo</a>
      <a href="/brand-onboarding">Launch your brand</a>
    </div>

    <div class="rights">
      <p>&copy; 2026, Hexxo etc - Ecommerce website. All rights Reserved.</p>
    </div>
  `;

  // Product data is optional. Keep the permanent links available while it loads.
  const releases = footer.querySelector("[data-releases]");
  for (const listing of await fetchNewReleases()) {
    const link = document.createElement("a");
    link.href = `/shop/product.html?id=${encodeURIComponent(listing.id)}`;
    link.textContent = listing.productName;
    releases.before(link);
  }
};

createFooter();
