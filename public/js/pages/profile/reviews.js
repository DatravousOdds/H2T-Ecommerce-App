"use strict";

import { auth, db, doc, onAuthStateChanged, onSnapshot } from "../../api/firebase-client.js";

const scores = [1, 2, 3, 4, 5];

function distribution(buckets) {
  const counts = scores.map(score => {
    const count = Number(buckets?.[score]);
    return Number.isSafeInteger(count) && count > 0 ? count : 0;
  });
  const total = counts.reduce((sum, count) => sum + count, 0);
  const points = counts.reduce((sum, count, index) => sum + count * scores[index], 0);
  return { counts, total, average: total ? points / total : 0 };
}

function renderReviews({ ratings, stats } = {}, approvedCounts) {
  // The two distributions overlap. Never add them together.
  const profile = distribution(ratings?.ratingCount);
  const approved = distribution(approvedCounts);
  const best = approved.total >= profile.total ? approved : profile;
  const historicalTotal = Number(ratings?.metrics?.totalRatings);
  const historicalAverage = Number(ratings?.metrics?.averageRating ?? stats?.rating);
  const useHistory = Number.isSafeInteger(historicalTotal) && historicalTotal > best.total
    && historicalAverage >= 1 && historicalAverage <= 5;
  const { counts } = best;
  const total = useHistory ? historicalTotal : best.total;
  const average = useHistory ? historicalAverage : best.average;

  const hasReviews = Number.isSafeInteger(total) && total > 0 && average >= 1 && average <= 5;
  const status = document.querySelector("#review-status");
  status.textContent = hasReviews ? "" : "No reviews yet.";
  status.hidden = hasReviews || !document.querySelector("#buyer-reviews").hidden;
  document.querySelector("#review-content .review-wrapper").hidden = !hasReviews;
  document.querySelector("#rating").style.display = hasReviews ? "" : "none";
  if (!hasReviews) return;

  const value = average.toFixed(1);
  document.querySelector("#current-rating").textContent = value;
  document.querySelector("#average-rating").textContent = value;
  document.querySelector("#total-ratings").textContent =
    `${total.toLocaleString()} ${total === 1 ? "rating" : "ratings"}`;

  const stars = document.querySelector("#review-content .rating-stars");
  renderStars(stars, average);

  // Profiles with only summary metrics have no known breakdown.
  const breakdown = document.querySelector("#review-content .rating-breakdown");
  breakdown.hidden = useHistory;
  if (useHistory) return;
  scores.forEach((score, index) => {
    const count = counts[index];
    breakdown.querySelector(`#rating-count-${score}`).textContent =
      `${count.toLocaleString()} ${count === 1 ? "rating" : "ratings"}`;
    breakdown.querySelector(`[data-rating="${score}"]`).style.width = `${count / total * 100}%`;
  });
}

function renderStars(stars, average) {
  stars.setAttribute("aria-label", `${average.toFixed(1)} out of 5 stars`);
  const rounded = Math.round(average * 2) / 2;
  stars.replaceChildren(...scores.map(score => {
    const icon = document.createElement("i");
    icon.className = score <= rounded ? "fa-solid fa-star"
      : score === rounded + 0.5 ? "fa-solid fa-star-half-stroke" : "fa-regular fa-star";
    icon.setAttribute("aria-hidden", "true");
    return icon;
  }));
}

const defaultAvatar = "/images/default-avatar.svg";
const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });

function reviewCard(review) {
  const card = document.createElement("article");
  card.className = "buyer-review";
  const avatar = document.createElement("img");
  avatar.alt = "";
  avatar.width = avatar.height = 40;
  avatar.loading = "lazy";
  avatar.referrerPolicy = "no-referrer";
  avatar.addEventListener("error", () => { avatar.src = defaultAvatar; }, { once: true });
  avatar.src = /^(https:\/\/|\/(?!\/))/.test(review.profileImage) ? review.profileImage : defaultAvatar;

  const author = document.createElement("div");
  const name = document.createElement("strong");
  name.textContent = review.username;
  const stars = document.createElement("div");
  stars.className = "rating-stars";
  stars.setAttribute("role", "img");
  renderStars(stars, review.rating);
  author.append(name, stars);
  card.append(avatar, author);
  if (review.createdAt) {
    const date = document.createElement("time");
    date.dateTime = new Date(review.createdAt).toISOString();
    date.textContent = dateFormat.format(review.createdAt);
    card.append(date);
  }
  const comment = document.createElement("p");
  comment.textContent = review.comment;
  card.append(comment);
  return card;
}

// Include authentication and response parsing in the timeout. Firebase token
// refresh does not accept an AbortSignal, so check again before starting HTTP.
const REVIEW_TIMEOUT_MS = 20000;

async function loadComments(seller, signal) {
  const token = await seller.getIdToken();
  if (signal.aborted) return;
  const response = await fetch("/api/profile/reviews", {
    headers: { Authorization: `Bearer ${token}` },
    signal
  });
  if (!response.ok) throw new Error("Review request failed");
  const data = await response.json();
  if (!Array.isArray(data?.reviews)) throw new Error("Invalid review response");
  return data;
}

export function initReviews(userData) {
  const section = document.querySelector("#buyer-reviews");
  const list = document.querySelector("#buyer-review-list");
  const sort = document.querySelector("#buyer-review-sort");
  const toggle = document.querySelector("#buyer-review-toggle");
  const status = document.querySelector("#buyer-review-status");
  const loading = document.querySelector("#buyer-review-loading");
  const retry = document.querySelector("#buyer-review-retry");
  const failure = document.querySelector("#buyer-review-error");
  const retryLabel = retry.querySelector("span");
  let reviews = [];
  let expanded = false;
  let currentProfile = userData;
  let lastRatings = JSON.stringify(userData.ratings ?? {});
  let activeRequest;

  function displayComments() {
    section.hidden = !reviews.length;
    document.querySelector("#review-status").hidden =
      reviews.length > 0 || !document.querySelector("#review-content .review-wrapper").hidden;
    document.querySelector("#buyer-review-count").textContent = `(${reviews.length})`;
    const sorted = reviews.slice();
    if (sort.value === "highest") sorted.sort((a, b) => b.rating - a.rating);
    if (sort.value === "lowest") sorted.sort((a, b) => a.rating - b.rating);
    list.replaceChildren(...(expanded ? sorted : sorted.slice(0, 3)).map(reviewCard));
    sort.hidden = reviews.length < 2;
    toggle.hidden = reviews.length <= 3;
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.textContent = expanded ? "Show fewer reviews" : `Show all ${reviews.length} reviews`;
  }

  async function refreshComments() {
    const seller = auth.currentUser;
    if (seller?.uid !== userData.userId) return;
    activeRequest?.abort();
    const request = new AbortController();
    activeRequest = request;
    const timeout = setTimeout(() => request.abort(), REVIEW_TIMEOUT_MS);
    loading.hidden = reviews.length > 0 || !failure.hidden;
    status.textContent = reviews.length ? "Updating reviews…" : "Loading written reviews…";
    retry.disabled = true;
    retryLabel.textContent = "Trying again…";
    document.querySelector("#review-status").hidden = true;
    try {
      const aborted = new Promise((_, reject) => {
        request.signal.addEventListener("abort", () => reject(new Error("Review request cancelled or timed out")), { once: true });
      });
      const next = await Promise.race([loadComments(seller, request.signal), aborted]);
      if (activeRequest !== request) return;
      reviews = next.reviews;
      renderReviews(currentProfile, next.ratingCount);
      status.textContent = "";
      failure.hidden = true;
      displayComments();
    } catch (error) {
      if (activeRequest !== request) return;
      status.textContent = "Couldn’t load written reviews.";
      failure.hidden = false;
      console.error(error);
    } finally {
      clearTimeout(timeout);
      if (activeRequest === request) {
        activeRequest = null;
        loading.hidden = true;
        retry.disabled = false;
        retryLabel.textContent = "Try again";
      }
    }
  }

  retry.addEventListener("click", refreshComments);
  sort.addEventListener("change", displayComments);
  toggle.addEventListener("click", () => {
    expanded = !expanded;
    displayComments();
  });

  // All account tabs share this entry point. Wait until the seller opens
  // the profile before subscribing and reading their order history.
  renderReviews(userData);
  let stopRatings;
  const observer = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    observer.disconnect();
    if (auth.currentUser?.uid !== userData.userId) return;
    // A slow first Firestore snapshot must not block the independent API.
    refreshComments();
    stopRatings = onSnapshot(doc(db, "userProfiles", userData.userId), snapshot => {
      const profile = snapshot.data();
      const key = JSON.stringify(profile?.ratings ?? {});
      if (key === lastRatings) return;
      lastRatings = key;
      currentProfile = profile;
      renderReviews(profile);
      refreshComments();
    }, error => {
      console.error("Could not refresh profile reviews", error);
    });
  });
  observer.observe(document.querySelector("#profile"));

  // Firebase sign-in persists across tabs. Discard pending results and
  // private comments if the account changes while this page is open.
  const stopAuth = onAuthStateChanged(auth, user => {
    if (user?.uid === userData.userId) return;
    observer.disconnect();
    stopRatings?.();
    stopAuth();
    activeRequest?.abort();
    activeRequest = null;
    reviews = [];
    list.replaceChildren();
    document.querySelector("#review-content").hidden = true;
    document.querySelector("#rating").style.display = "none";
  });
}
