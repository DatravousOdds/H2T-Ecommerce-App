// The "Filter by" panel shared by the shop, men, women, accessories and collectibles pages.
// Loaded on its own in the page head, so the filters show without waiting for Firebase.
const filterPanel = document.querySelector(".shop-filters");
const desktop = window.matchMedia("(min-width: 992px)");
const syncFilterPanel = () => {
  filterPanel.open = desktop.matches;
  // On desktop the summary is only a heading, so keyboard users skip it too.
  filterPanel.querySelector("summary").tabIndex = desktop.matches ? -1 : 0;
};
syncFilterPanel();
desktop.addEventListener("change", syncFilterPanel);

// The panel follows the shopper down the page, so a filter picked far down could
// shorten the list and leave its results off screen. Go back to the first result.
const showFirstResults = () => {
  const productPage = filterPanel.closest(".product-page");
  if (productPage.getBoundingClientRect().top < 0) productPage.scrollIntoView({ behavior: "instant" });
};
filterPanel.addEventListener("change", showFirstResults);
filterPanel.addEventListener("click", (event) => {
  if (event.target.closest(".color")) showFirstResults();
});

// Left open, the panel covers most of a small phone, so swiping the products closes it.
// Listens for the swipe, not the scroll, because showFirstResults scrolls the page too.
document.addEventListener("touchmove", (event) => {
  if (!desktop.matches && !filterPanel.contains(event.target)) filterPanel.open = false;
}, { passive: true });
