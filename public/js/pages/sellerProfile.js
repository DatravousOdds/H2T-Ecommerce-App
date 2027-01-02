"use strict";

import { collection, db, getDocs, query, where } from "../api/firebase-client.js";
import { checkUserStatus } from "../auth/auth.js";
import { getUserProfile, renderRatingStars } from "../core/global.js";
import { initCartDrawer } from "../components/cartDrawer.js";
import { isFollowing, toggleFollow } from "../services/follow.js";
import { initSellerShare } from "./sellerShare.js";
import { initSellerShop } from "./sellerShop.js";
import { initSellerTabs } from "./sellerTabs.js";
import { initPublicReviews } from "./profile/reviews.js";
import { formatFollowers, createWebsiteLinkAnchor } from "./profile/ui-helpers.js";

/**
 * Real listing shape (same schema documented in
 * profile/selling/products/products.js, written by seller.js):
 *   { userId, productName, listingPrice, originalPrice, status, brand,
 *     condition, size, category, categoryMeta, description,
 *     availableForTrade, createdAt, listingId,
 *     images: [{ url, path, isPrimary, index }] }
 */

function firstImageUrl(listing) {
  return listing.images && listing.images[0] && listing.images[0].url
    ? listing.images[0].url
    : "/images/HypebeastBG.jpeg";
}

// Listing fields are seller-typed text going into innerHTML below, some of
// it inside quoted attributes (alt/src/href). The textContent->innerHTML
// trick used elsewhere only escapes & < >, not quotes, so a product named
// `x" onload="...` would break out of alt="" -- escape quotes too.
function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Each item says how it ships. Only the prepaid label path saves a carrier on
// the listing (same rule as product.js). Buyers pay $0 either way (see
// `delivery` in server.js), so "Free" is true for both.
function shippingText(listing) {
  // Without the ® it fits on one line on phones.
  const service = String(listing.shipping?.service_name ?? "").replace(/[®™]/g, "");
  return service ? `Free ${service} shipping` : "Free shipping from seller";
}

function listingTile(listing) {
  // Same rule as displayProducts's card meta (core/global.js): collectibles'
  // "size" field holds the sub-type (e.g. "Trading Cards"), not a wearable
  // size, so those tiles show nothing extra here -- brand already leads.
  const isCollectibles = listing.category === "collectibles";
  const sizeText = !isCollectibles && listing.size ? `Size ${escapeHtml(listing.size)}` : "";
  const name = escapeHtml(listing.productName || "Listing");

  return `
    <a class="seller-listing-tile" href="/shop/product.html?id=${encodeURIComponent(listing.id)}">
      <div class="seller-listing-media">
        <img src="${escapeHtml(firstImageUrl(listing))}" alt="${name}" loading="lazy" />
      </div>
      <div class="seller-listing-info">
        ${listing.brand ? `<span class="seller-listing-brand">${escapeHtml(listing.brand)}</span>` : ""}
        <span class="seller-listing-name">${name}</span>
        <div class="seller-listing-meta">
          <span class="seller-listing-price">$${Number(listing.listingPrice || 0).toFixed(2)}</span>
          ${sizeText ? `<span class="seller-listing-size">${sizeText}</span>` : ""}
        </div>
        <span class="seller-listing-shipping"><i class="fa-solid fa-truck" aria-hidden="true"></i> ${escapeHtml(shippingText(listing))}</span>
      </div>
    </a>
  `;
}

function renderListingsGrid(listings, containerEl) {
  if (!containerEl) return;

  if (listings.length === 0) {
    containerEl.innerHTML = `
      <div class="seller-listings-state">
        <i class="fa-solid fa-box-open" aria-hidden="true"></i>
        <h3>No active listings</h3>
        <p>This seller doesn't have anything for sale right now. Follow them to see new drops.</p>
      </div>
    `;
    return;
  }

  initSellerShop(listings, listingTile);
}

// Same query shape as fetchSellerListings in profile/selling/products/products.js,
// narrowed to "active" -- this is a public page, so drafts/sold/out-of-stock
// listings shouldn't show up in someone else's grid.
async function fetchActiveListings(sellerId) {
  const listingsRef = collection(db, "listings");
  const q = query(
    listingsRef,
    where("userId", "==", sellerId),
    where("status", "==", "active")
  );
  const snapshot = await getDocs(q);

  // Newest first. Sorted here because orderBy() in the query would drop any
  // listing that has no createdAt.
  const created = (listing) => listing.createdAt?.toMillis?.() ?? 0;
  return snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }))
    .sort((a, b) => created(b) - created(a));
}

// Mirrors listingTile's shape (image + brand/name/price lines) so the grid
// doesn't reflow when real tiles swap in.
function renderListingSkeletons(containerEl, count = 8) {
  if (!containerEl) return;
  containerEl.innerHTML = Array.from({ length: count }, () => `
    <div class="seller-listing-tile skeleton-item" aria-hidden="true">
      <div class="seller-listing-media"><div class="skeleton skeleton-image"></div></div>
      <div class="seller-listing-info">
        <span class="skeleton skeleton-line short"></span>
        <span class="skeleton skeleton-line long"></span>
        <span class="skeleton skeleton-line short"></span>
      </div>
    </div>
  `).join("");
}

// Returns the listings so the header can build its photo wall from them.
async function loadSellerListings(sellerId, containerEl) {
  if (!sellerId) {
    console.error("loadSellerListings: no sellerId provided");
    return [];
  }

  renderListingSkeletons(containerEl);

  const listingsCountEl = document.getElementById("seller-listings-count");

  try {
    const listings = await fetchActiveListings(sellerId);
    renderListingsGrid(listings, containerEl);
    if (listingsCountEl) listingsCountEl.textContent = listings.length;
    return listings;
  } catch (error) {
    console.error("Error loading seller listings:", error);
    // Without this the skeletons above shimmer forever, which reads as
    // "still loading" rather than "failed".
    if (containerEl) {
      containerEl.innerHTML = `
        <div class="seller-listings-state" role="alert">
          <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
          <h3>Couldn't load listings</h3>
          <p>Check your connection and refresh the page to try again.</p>
        </div>
      `;
    }
    return [];
  }
}

// ---------------------------------------------------------------------------
// Header (cover + avatar + @username + verified badge + rating)
// ---------------------------------------------------------------------------

// The sharp photo and a blurred copy behind it. An <img> (not a CSS
// background) so a broken photo is noticed and the dark gradient shows instead.
function showCover(urls, className) {
  const backdropEl = document.getElementById("seller-hero-backdrop");
  const photosEl = document.getElementById("seller-hero-photos");
  if (!backdropEl || !photosEl) return;

  // Not encodeURI -- Storage download URLs already contain %2F, which it
  // would double-encode. Only a stray quote could break out of url("").
  backdropEl.style.backgroundImage = `url("${urls[0].replace(/"/g, "%22")}")`;
  photosEl.classList.add(className);
  photosEl.replaceChildren(...urls.map((url) => {
    const photo = document.createElement("img");
    photo.alt = "";
    photo.decoding = "async";
    // Phones hide the wall's last photos, and lazy skips downloading those.
    if (urls.length > 1) photo.loading = "lazy";
    photo.addEventListener("error", () => {
      photo.remove();
      if (!photosEl.childElementCount) backdropEl.style.backgroundImage = "";
    });
    photo.src = url;
    return photo;
  }));
}

const WALL_PHOTOS = 12;
const WALL_MIN_LISTINGS = 4;

// Sellers with no cover get a wall of their own listing photos. These are the
// first photos in the grid below, so most are downloaded anyway. Small shops
// repeat theirs to fill the wall; under four, repeats look like a mistake.
function showListingWall(listings) {
  const photos = listings.filter((listing) => listing.images?.[0]?.url).slice(0, WALL_PHOTOS).map(firstImageUrl);
  if (photos.length < WALL_MIN_LISTINGS) return;
  showCover(Array.from({ length: WALL_PHOTOS }, (_, i) => photos[i % photos.length]), "is-wall");
}

// Long bios stop at four lines, with a button to open the rest.
function renderBio(bio) {
  const bioEl = document.getElementById("seller-bio");
  const toggleEl = document.getElementById("seller-bio-toggle");
  if (!bioEl || !toggleEl || !bio) return;

  bioEl.textContent = bio;
  bioEl.hidden = false;
  toggleEl.hidden = bioEl.scrollHeight <= bioEl.clientHeight + 1;
  toggleEl.addEventListener("click", () => {
    const open = bioEl.classList.toggle("is-open");
    toggleEl.setAttribute("aria-expanded", String(open));
    toggleEl.textContent = open ? "Read less" : "Read more";
  });
}

function renderSellerHeader(sellerProfile) {
  const avatarEl = document.getElementById("seller-picture");
  const usernameEl = document.getElementById("seller-username");
  const verifiedTagEl = document.getElementById("verified-tag");
  const trustedTagEl = document.getElementById("trusted-tag");
  const ratingStatEl = document.getElementById("seller-rating-stat");
  const ratingStarsEl = document.getElementById("seller-rating-stars");
  const ratingEl = document.getElementById("seller-rating");
  const followersCountEl = document.getElementById("seller-followers-count");
  const followingCountEl = document.getElementById("seller-following-count");

  const soldCountEl = document.getElementById("seller-sold-count");

  if (avatarEl) {
    avatarEl.src = sellerProfile?.profileImage || "/images/default-avatar.svg";
    avatarEl.alt = sellerProfile?.username ? `${sellerProfile.username}'s profile picture` : "";
  }
  if (usernameEl) {
    usernameEl.textContent = sellerProfile?.username ? `@${sellerProfile.username}` : "@unknown";
  }
  document.getElementById("seller-bar-picture").src = sellerProfile?.profileImage || "/images/default-avatar.svg";
  document.getElementById("seller-bar-name").textContent = usernameEl.textContent;

  // Both are the seller's own public content, set from their account page
  // (profile-media.js / bio.js).
  if (sellerProfile?.backgroundImage) showCover([sellerProfile.backgroundImage], "is-photo");
  renderBio(sellerProfile?.bio);
  if (soldCountEl) {
    soldCountEl.textContent = formatFollowers(sellerProfile?.salesCount || 0);
  }
  if (verifiedTagEl) {
    verifiedTagEl.style.display = sellerProfile?.isVerifiedSeller ? "" : "none";
  }
  if (trustedTagEl) {
    trustedTagEl.style.display = sellerProfile?.isTrustedSeller ? "" : "none";
  }

  // Same "hide instead of showing a fake 0/5" gate as profile.js's own
  // loadProfileDisplayData -- only render the rating stat once it exists.
  const totalRatings = sellerProfile?.ratings?.metrics?.totalRatings || 0;
  if (ratingStatEl && ratingEl) {
    if (totalRatings > 0) {
      ratingStatEl.style.display = "";
      if (ratingStarsEl) {
        ratingStarsEl.innerHTML = renderRatingStars(sellerProfile.stats?.rating || 0);
      }
      ratingEl.textContent = sellerProfile.stats?.rating;
    } else {
      ratingStatEl.style.display = "none";
    }
  }

  const stats = sellerProfile?.stats || {};
  if (followersCountEl) {
    followersCountEl.textContent = formatFollowers(stats.followers || 0);
  }
  if (followingCountEl) {
    followingCountEl.textContent = formatFollowers(stats.following || 0);
  }
}

// getUserProfile returns {} for a 404 (bad/deleted id) and for a failed
// request alike, so the copy covers both. (A real profile with no username
// yet isn't this case -- it renders normally as "@unknown".) Swaps the whole page body for a
// clear dead end instead of an "@unknown" profile with a live Follow button.
function renderSellerNotFound() {
  const headerEl = document.getElementById("seller-hero");
  const listingsSectionEl = document.getElementById("seller-listings-section");
  document.getElementById("seller-bar").hidden = true;
  const notFoundEl = document.getElementById("seller-not-found");

  if (headerEl) headerEl.hidden = true;
  if (listingsSectionEl) listingsSectionEl.hidden = true;
  if (notFoundEl) notFoundEl.hidden = false;
}

function renderSellerWebsiteLinks(sellerProfile) {
  const containerEl = document.getElementById("seller-website-links");
  if (!containerEl) return;

  const links = sellerProfile?.websiteLinks || [];
  if (links.length === 0) {
    containerEl.style.display = "none";
    return;
  }

  containerEl.innerHTML = "";
  links.forEach(({ url, title }) => {
    containerEl.appendChild(createWebsiteLinkAnchor(url, title));
  });
  containerEl.style.display = "flex";
}

// ---------------------------------------------------------------------------
// Follow button
//
// Deliberately NOT the same optimistic-toggle-then-rollback pattern used for
// favorite hearts (core/global.js handleFavoriteClick). toggleFollow() does
// its own fresh read before deciding follow-vs-unfollow, so guessing the
// outcome client-side and flipping the button first can end up mismatched
// with what actually got written (e.g. stale state from a second tab).
// Disabling the button and setting state from toggleFollow's return value
// costs one round trip but is guaranteed correct.
// ---------------------------------------------------------------------------

// While following, the button swaps "Following" for "Unfollow" on
// hover/focus (CSS) so it's clear what a click will do. Only one label is
// ever displayed, so the accessible name stays a single word.
// There are two: in the header, and in the bar that sticks while scrolling.
function setFollowButtonState(buttons, isFollowingNow) {
  buttons.forEach((buttonEl) => {
    buttonEl.innerHTML = isFollowingNow
      ? `<span class="follow-label">Following</span><span class="unfollow-label">Unfollow</span>`
      : "Follow";
    buttonEl.classList.toggle("is-following", isFollowingNow);
    buttonEl.setAttribute("aria-pressed", String(isFollowingNow));
  });
}

// Clears the HTML's initial placeholder state once the real follow state
// has been rendered.
function markFollowButtonReady(buttons) {
  buttons.forEach((buttonEl) => {
    buttonEl.classList.remove("is-pending");
    buttonEl.removeAttribute("aria-busy");
    buttonEl.disabled = false;
  });
}

function wireFollowButton(buttons, currentUserId, sellerId, followersCountEl, initialFollowerCount) {
  // Raw count, tracked separately from followersCountEl's formatted text
  // ("12.3k" can't be parsed back into a number to increment/decrement).
  let followerCount = initialFollowerCount;
  const errorEl = document.getElementById("follow-error");

  async function handleClick(buttonEl) {
    if (!currentUserId) {
      window.location.href = "/login";
      return;
    }

    if (errorEl) errorEl.hidden = true;
    buttons.forEach((button) => { button.disabled = true; });
    buttonEl.setAttribute("aria-busy", "true");
    try {
      const nowFollowing = await toggleFollow(currentUserId, sellerId);
      setFollowButtonState(buttons, nowFollowing);
      // Only while still hovered/focused -- if the pointer already left during
      // the request, mouseleave has fired and nothing would clear the class.
      if (buttonEl.matches(":hover, :focus")) {
        buttonEl.classList.add("just-toggled");
      }

      followerCount += nowFollowing ? 1 : -1;
      if (followersCountEl) {
        followersCountEl.textContent = formatFollowers(followerCount);
      }
    } catch (error) {
      console.error("Error toggling follow:", error);
      if (errorEl) {
        errorEl.textContent = "Couldn't update follow. Please try again.";
        errorEl.hidden = false;
        // From the sticky bar, the message is above the screen.
        if (buttonEl.closest(".seller-bar")) errorEl.scrollIntoView({ block: "center" });
      }
    } finally {
      buttons.forEach((button) => { button.disabled = false; });
      buttonEl.removeAttribute("aria-busy");
    }
  }

  buttons.forEach((buttonEl) => {
    // Right after a toggle the pointer (or keyboard focus) is still on the
    // button, which would immediately swap the fresh "Following" for a red
    // "Unfollow". .just-toggled holds the swap off until the user moves away.
    const clearJustToggled = () => buttonEl.classList.remove("just-toggled");
    buttonEl.addEventListener("mouseleave", clearJustToggled);
    buttonEl.addEventListener("blur", clearJustToggled);
    buttonEl.addEventListener("click", () => handleClick(buttonEl));
  });
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

async function initSellerProfilePage() {
  const sellerId = new URLSearchParams(window.location.search).get("id");
  if (!sellerId) {
    console.error("No seller id in URL. Redirecting...");
    window.location.href = "/";
    return;
  }

  const listingsGrid = document.getElementById("seller-listings-grid");
  const followButtons = document.querySelectorAll(".follow-btn");
  const hideFollow = () => followButtons.forEach((button) => { button.style.display = "none"; });
  const viewOffersLink = document.getElementById("view-offers-link");

  const [sellerProfile, currentUser] = await Promise.all([
    getUserProfile(sellerId),
    // This is a public page, so a failed viewer-profile load (checkUserStatus
    // rejects if fetchUserProfile throws) degrades to "signed out" instead of
    // rejecting the whole Promise.all and freezing the page on skeletons.
    checkUserStatus().catch((error) => {
      console.error("Error checking viewer auth on seller profile:", error);
      return null;
    }),
  ]);

  // Not `!sellerProfile.username`: signup creates profiles with
  // username: "" (auth.js) until the user sets one, and the endpoint returns
  // the full object for every existing profile. Only a missing/failed
  // profile comes back as {}, so emptiness is the real "not found" signal
  // -- a username-less seller still gets their page and listings.
  if (!sellerProfile || Object.keys(sellerProfile).length === 0) {
    // Nothing below is visible in this state, so skip the listings query
    // and follow-state read entirely.
    renderSellerNotFound();
    return;
  }

  renderSellerHeader(sellerProfile);
  renderSellerWebsiteLinks(sellerProfile);
  initSellerShare(sellerId, sellerProfile.username);
  const loadReviews = initPublicReviews(sellerId, sellerProfile);
  initSellerTabs(() => loadReviews());
  const listings = await loadSellerListings(sellerId, listingsGrid);
  if (!sellerProfile.backgroundImage) showListingWall(listings);

  const isOwnProfile = currentUser?.userId === sellerId;

  // Only the seller themselves gets a link into their offers conversation --
  // a shopper viewing someone else's profile has no reason to see it here
  // (they land on their own thread via the "View offers" link after making
  // an offer instead, see product.js).
  if (viewOffersLink) {
    if (isOwnProfile) {
      viewOffersLink.href = `/sellerProfile/offers?id=${sellerId}`;
      viewOffersLink.style.display = "";
    } else {
      viewOffersLink.style.display = "none";
    }
  }

  // Following yourself isn't a real action -- hide the button rather than
  // wire it up and rely on follow.js's self-follow guard to silently no-op.
  if (isOwnProfile) {
    hideFollow();
  } else {
    try {
      const alreadyFollowing = currentUser?.userId
        ? await isFollowing(currentUser.userId, sellerId)
        : false;
      setFollowButtonState(followButtons, alreadyFollowing);
      wireFollowButton(
        followButtons,
        currentUser?.userId,
        sellerId,
        document.getElementById("seller-followers-count"),
        sellerProfile?.stats?.followers || 0
      );
      markFollowButtonReady(followButtons);
    } catch (error) {
      // e.g. offline or permission-denied. Falling back to "Follow" would
      // mislead an existing follower -- toggleFollow re-reads before
      // writing, so their click would actually unfollow. Hide the button
      // and say why rather than leave the placeholder spinning forever.
      console.error("Error loading follow state:", error);
      hideFollow();
      const followErrorEl = document.getElementById("follow-error");
      if (followErrorEl) {
        followErrorEl.textContent = "Couldn't load follow status. Refresh to try again.";
        followErrorEl.hidden = false;
      }
    }
  }
}

initSellerProfilePage();
initCartDrawer();

export { fetchActiveListings, renderListingsGrid, loadSellerListings };
