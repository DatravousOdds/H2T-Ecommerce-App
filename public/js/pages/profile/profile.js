"use strict";

import { checkUserStatus, logout } from "../../auth/auth.js";
import { initCartDrawer } from "../../components/cartDrawer.js";
import {
  formatFirebaseDate,
  formatFollowers,
  initGenericDropdowns,
  initProductFilterDropdown,
  initCountryDropdown,
  initStatesDropdown
} from "./ui-helpers.js";

import { showLoader, hideLoader } from "../../components/pageLoader.js";  

import {
  initProfileInfo,
  loadPersonalInfoData,
  loadShippingInfoData
} from "./profile-info.js";
import { showAccountOwner } from "./accountList.js";
import { initProfileMedia } from "./profile-media.js";
import { initBio } from "./bio.js";
import { initFavorites } from "../profile/favorites/favorites.js";
import { initPurchases } from "../profile/purchases/purchases.js"
import { initCertificates } from "../profile/certificates/certificates.js";
import { initNotifications } from "../profile/notifications/notifications.js";
import { initSettings } from "../profile/settings/settings.js";
import { initAdmin } from "../profile/admin/admin.js";
import { initPaymentMethods } from "./payment-methods.js";
import { initPayouts } from "./payouts.js";
import { initWallet, loadPaymentInfoData } from "./wallet.js";
import {
  initStatementsTax,
  loadStatements,
  loadTaxDocuments,
  loadYearFilters
} from "./statements-tax.js";
import { initReviews, loadReviewData } from "./reviews.js";



// ---------------------------------------------------------------------------
// Display-only profile header data (avatar, username, stats, join date)
// ---------------------------------------------------------------------------

function loadProfileDisplayData(userData) {
  // console.log("loading with userdata:", userData)
  const profileBackground = document.querySelector(".profile-background");
  if (userData.backgroundImage) {
    profileBackground.style.backgroundImage = `url('${userData.backgroundImage}')`;
  }
  // Remove the shimmer regardless of whether a background image exists --
  // "no background set" is a real end state, not still-loading.
  profileBackground?.classList.remove("skeleton");

  // Empty profileImage used to set src="" directly, which renders as a
  // broken image (visible alt text) instead of falling back to the same
  // default avatar the HTML itself ships with before this ever runs.
  document.querySelector("#profile-picture").src = userData.profileImage || "/images/default-avatar.svg";
  document.querySelector("#profile-picture").classList.remove("hidden");
  document.querySelector(".avatar-skeleton")?.classList.add("hidden");

  showAccountOwner(userData);

  document.querySelector("#username").textContent = `@${userData.username}`;

  // Existing accounts predate `accountInfo`, so guard against it being
  // missing rather than throwing and aborting the rest of this function
  // (which is what shows followers/following/rating below).
  if (userData.accountInfo?.joinedDate) {
    document.querySelector(".timestamp").textContent =
      `Joined ${formatFirebaseDate(userData.accountInfo.joinedDate)}`;
  }

  // Two distinct badges (see server.js's /api/sellers/:id/public-profile for
  // the same split on the "viewing someone else" side): Verified Seller is
  // identity verification at signup, Trusted Seller is a transaction track
  // record. `.value` doesn't exist on a <div>, so toggle visibility instead.
  document.querySelector("#verified-tag").style.display =
    userData.emailVerified && userData.phoneVerified ? "" : "none";
  document.querySelector("#trusted-tag").style.display =
    (userData.cleanSalesCount || 0) >= 5 ? "" : "none";

  const stats = userData.stats || {};
  document.querySelector("#followers-count").textContent = formatFollowers(
    stats.followers || 0
  );
  document.querySelector("#followers-count").classList.remove("hidden");
  document.querySelector("#followers .stat-skeleton")?.classList.add("hidden");

  document.querySelector("#following-count").textContent = formatFollowers(
    stats.following || 0
  );
  document.querySelector("#following-count").classList.remove("hidden");
  document.querySelector("#following .stat-skeleton")?.classList.add("hidden");

  // No ratings yet -> hide the "Rating" stat instead of showing a fake 0/5.
  const totalRatings = userData.ratings?.metrics?.totalRatings || 0;
  const ratingStat = document.querySelector("#rating");
  if (totalRatings > 0) {
    ratingStat.style.display = "";
    document.querySelector("#current-rating").textContent = stats.rating;
  } else {
    ratingStat.style.display = "none";
  }
}

// ---------------------------------------------------------------------------
// Not-yet-implemented sections (kept as stubs, same as the original)
// ---------------------------------------------------------------------------

async function loadSellingData(userData) {
  if (userData) {
    // load selling info
  }
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

async function loadProfileData() {
  const profileDataSection = document.getElementById("profile-data");
  const shippingDataSection = document.getElementById("shipping-data");
  profileDataSection?.classList.add("is-loading");
  shippingDataSection?.classList.add("is-loading");

  try {
    const userData = await checkUserStatus();
    // console.log("Profile Data:", userData)
    const currentYear = new Date().getFullYear();

    if (userData) {
      loadPersonalInfoData(userData);
      loadShippingInfoData(userData);
      profileDataSection?.classList.remove("is-loading");
      shippingDataSection?.classList.remove("is-loading");
      loadProfileDisplayData(userData);
      loadReviewData(userData);
      // Not awaited, and before the awaits below, so its queries don't wait on every earlier tab.
      initCertificates(userData).catch((error) => console.error("Certificates tab failed to load:", error));
      // Not awaited: admin stats shouldn't hold up the rest of the profile.
      initAdmin().catch((error) => console.error("Admin tab failed to load:", error));
      await initFavorites(userData);
      await initNotifications(userData);
      await initPurchases(userData);
      // await loadPaymentInfoData(userData);
      // await initPayouts(userData);
      await initPaymentMethods(userData);

      loadSellingData(userData);
      await initSettings(userData);

      // initStatementsTax(userData);
      // await loadYearFilters(userData);
      // loadStatements(userData, currentYear);
      // loadTaxDocuments(userData, currentYear);
    } else {
      showAccountOwner({});
    }
  } catch (error) {
    console.error("Error happened when loading userData from auth.js", error);
    throw error;
  } finally {
    profileDataSection?.classList.remove("is-loading");
    shippingDataSection?.classList.remove("is-loading");
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function wireLogout() {
  const logoutBtn = document.getElementById("logout-btn");
  if (!logoutBtn) return;

  logoutBtn.addEventListener("click", (e) => {
    e.preventDefault();
    logout();
  });
}

  // Static UI wiring that doesn't depend on fetched profile data
  initGenericDropdowns();
  initProductFilterDropdown();
  initStatesDropdown();
  initCountryDropdown();
  initProfileInfo();
  initProfileMedia();
  initBio();
  initReviews();
  wireLogout();
  initCartDrawer();

  // initWallet();
  // Fetch the user's profile and populate everything else
  loadProfileData();