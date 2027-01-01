"use strict";

/** The Shop and Reviews tabs. `onReviews` runs the first time Reviews opens. */
export function initSellerTabs(onReviews) {
  const barEl = document.getElementById("seller-bar");
  const tabs = [...barEl.querySelectorAll("[role=tab]")];
  const headerHeight = () => parseFloat(getComputedStyle(barEl).top) || 0;
  let reviewsOpened = false;

  function open(tab) {
    tabs.forEach((other) => {
      const selected = other === tab;
      other.setAttribute("aria-selected", String(selected));
      other.tabIndex = selected ? 0 : -1;
      document.getElementById(other.getAttribute("aria-controls")).hidden = !selected;
    });
    // Deep in one tab, the other starts from its top rather than halfway down.
    const top = barEl.previousElementSibling.getBoundingClientRect().bottom + scrollY - headerHeight();
    if (scrollY > top) scrollTo({ top, behavior: "instant" });
    if (tab.id === "seller-tab-reviews" && !reviewsOpened) {
      reviewsOpened = true;
      onReviews();
    }
  }

  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => open(tab));
    tab.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const other = tabs[1 - index];
      open(other);
      other.focus({ preventScroll: true });
    });
  });

  // Name and Follow join the bar once the header's own buttons are above the screen.
  new IntersectionObserver(([entry]) => {
    barEl.classList.toggle("is-stuck", !entry.isIntersecting && entry.boundingClientRect.top < headerHeight());
  }, { rootMargin: `-${headerHeight()}px 0px 0px` }).observe(document.querySelector(".seller-actions"));
}
