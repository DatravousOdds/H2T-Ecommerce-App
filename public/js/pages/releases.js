
import { checkUserStatus } from '../auth/auth.js';
import { loadProducts, loadNewestProducts, displayProducts as displayListings, matchesPriceBuckets, updateResultsCount, deleteMapEntry, colors, resetFilterUI, renderFilterTags } from '../core/global.js';
import { setButtonLoading } from '../components/pageLoader.js';
import { initCartDrawer } from '../components/cartDrawer.js';
import { releasesProductTemplate, emptyReleases, calendarReleases, noMatchingReleases, newestNote, listedDay, listedTag, dayButtons } from '../core/releaseCards.js';

initCartDrawer();

const sortSelect = document.getElementById("sort-select");
const sortIcon = document.querySelector("#sort-btn i");
const defaultSort = document.getElementById("defaultSort");
const sortOption = document.querySelectorAll("#sort-container .sort-content a");
const sortContainer = document.getElementById("sort-container");

const filterSection = document.getElementById("filter-section");

// Same panel as shop.js: open beside the grid on desktop, folded on phones.
const filterPanel = document.querySelector(".shop-filters");
const desktop = window.matchMedia("(min-width: 992px)");
const syncFilterPanel = () => {
  filterPanel.open = desktop.matches;
  filterPanel.querySelector("summary").tabIndex = desktop.matches ? -1 : 0;
};
syncFilterPanel();
desktop.addEventListener("change", syncFilterPanel);

const appliedFilters = document.getElementById("appliedFilters");
const filterDisplay = document.getElementById("filterDisplay");

const picker = document.getElementById("colorPicker");

const categoryFilter = document.querySelectorAll("#category-filter input[type='checkbox']");
const productsContainer = document.getElementById("productsContainer");
const loadMoreBtn = document.getElementById("loadMoreBtn");

document
  .querySelectorAll(".filter-option .expand-details")
  .forEach(function (expandDetails) {
    const button = expandDetails.querySelector(".filter-btn");
    button.setAttribute("aria-expanded", "false");
    expandDetails.addEventListener("click", function () {
      let dropDownFilterOptions = this.nextElementSibling;
      if (dropDownFilterOptions) {
        button.setAttribute("aria-expanded", dropDownFilterOptions.classList.toggle("show"));
        let icon = this.querySelector("i");
        if (icon.classList.contains("fa-plus")) {
          icon.classList.remove("fa-plus");
          icon.classList.add("fa-minus"); // change to a minus icon
        } else {
          icon.classList.remove("fa-minus");
          icon.classList.add("fa-plus"); // change back to plus icon
        }
      }
    });
});

const currentUser = checkUserStatus();

const state = {
  filters: new Map(),
};

// True when there are no dated releases, so the page shows the newest listings.
let showingNewest = false;

// The day button that is pressed; "" means every day.
let selectedDay = "";
const dayButtonsContainer = document.getElementById("dayButtons");
const drawDayButtons = () => {
  dayButtonsContainer.innerHTML = dayButtons(products.map(doc => doc.data()), selectedDay, paging.hasMore);
  dayButtonsContainer.hidden = false;
  syncDayArrows();
};

// Arrows for people with a mouse: each shows only while there is more that way.
const dayPrev = document.getElementById("dayPrev");
const dayNext = document.getElementById("dayNext");
const syncDayArrows = () => {
  const { scrollLeft, clientWidth, scrollWidth } = dayButtonsContainer;
  dayPrev.hidden = scrollLeft < 2;
  dayNext.hidden = scrollLeft + clientWidth > scrollWidth - 2;
};
const slideDays = (direction) => dayButtonsContainer.scrollBy({
  left: direction * dayButtonsContainer.clientWidth * 0.8,
  behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
});
dayPrev.addEventListener("click", () => slideDays(-1));
dayNext.addEventListener("click", () => slideDays(1));
dayButtonsContainer.addEventListener("scroll", syncDayArrows, { passive: true });
window.addEventListener("resize", syncDayArrows);

const displayProducts = (products, template) => {
  if (showingNewest && products.length) {
    displayListings(products, "productsContainer");
    // The shop's cards have no date, so this page adds its tag to each photo.
    document.querySelectorAll("#productsContainer .product-image").forEach((photo, i) =>
      photo.insertAdjacentHTML("afterbegin", listedTag(products[i].data())));
    return;
  }

  const productsContainer = document.getElementById("productsContainer");
  // clear existing products
  productsContainer.innerHTML = "";
  // display
  if (products.length === 0) {
    // Reuses .chart-empty-state so this matches the price-history empty state on product.html.
    const filtering = [...state.filters.keys()].some(key => key !== "sort");
    productsContainer.innerHTML = filtering ? noMatchingReleases(canLoadMore()) : emptyReleases;
    updateResultsCount(products.length);
    return;
  }
  products.forEach((doc) => {
    const productData = doc.data();
    const productElement = document.createElement("div");
    productElement.classList.add("pro", "pro-upcoming");
    productElement.innerHTML = template(productData);
    productsContainer.appendChild(productElement);
  });

  // update results count
  updateResultsCount(products.length);
}

// Mirrors releasesProductTemplate's shape (image + single name line, no
// price row) -- this page's card is shorter than the shared .pro card in
// global.js, so it gets its own skeleton instead of renderProductSkeletons.
const renderReleaseSkeletons = (count = 12) => {
  const productsContainer = document.getElementById("productsContainer");
  productsContainer.innerHTML = Array.from({ length: count }, () => `
    <div class="pro pro-upcoming skeleton-item">
      <div class="product-image">
        <div class="skeleton skeleton-image"></div>
      </div>
      <div class="des">
        <p class="product-name"><span class="skeleton skeleton-line medium"></span></p>
      </div>
    </div>
  `).join("");
};

// Keep the raw page for switching between upcoming and past dates. UI filters
// must not change the Firestore cursor or query a nonexistent "type" field.
const paging = { lastVisible: null, filters: new Map() };
if (!productsContainer.childElementCount) renderReleaseSkeletons();
let products = await loadProducts("listingType", "release", paging);
let filteredProducts = calendarReleases(products);
showingNewest = !filteredProducts.length;
if (showingNewest) {
  paging.lastVisible = null;
  products = await loadNewestProducts(paging);
  filteredProducts = products;
  if (products.length) {
    document.getElementById("releaseNote").textContent = newestNote;
    drawDayButtons();
  }
} else {
  document.getElementById("typeFilter").hidden = false;
  // Drops are listed by date, so that is what the first sort option means here.
  defaultSort.textContent = sortSelect.textContent = "Release date";
}
displayProducts(filteredProducts, releasesProductTemplate);
updateLoadMoreVisibility();

dayButtonsContainer.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  selectedDay = button.dataset.day;
  dayButtonsContainer.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", b === button));
  filterProducts(products, state.filters);
  updateLoadMoreVisibility();
});

// Clicks inside the menu stop at sortContainer, so these only see clicks elsewhere.
window.addEventListener("click", () => setSortMenu(false));
sortContainer.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  setSortMenu(false);
  document.getElementById("sort-btn").focus();
});

filterDisplay.addEventListener('click', (e) => {
  const btn = e.target.closest('.filter-button');

  if (!btn) return;
  
  const datasetFilterTag = btn.dataset.filterTag;

  if(!datasetFilterTag) return;

  if (datasetFilterTag !== "clear-all") {
    deleteMapEntry(state.filters, datasetFilterTag);
    resetFilterUI(datasetFilterTag);
    if (!state.filters.has("sort")) sortSelect.textContent = defaultSort.textContent;
    btn.remove();
    
    filterProducts(products,state.filters);
    if (state.filters.size === 0) filterDisplay.classList.remove("active");

  } else {
    const filterContainers = document.querySelectorAll(".filter-container");
    const colors = document.querySelectorAll('.color.active');
    
    colors.forEach(color => color.classList.remove('active'));
    
    filterContainers.forEach(container => {
      container.querySelectorAll("input[type='checkbox']:checked").forEach(input => { input.checked = false; });
    })
    sortSelect.textContent = defaultSort.textContent;
    appliedFilters.innerHTML = "";
    filterDisplay.classList.remove("active");
    state.filters = new Map();
    filterProducts(products, state.filters);
    
  }

});

picker.addEventListener("click", e => {
  const btn = e.target.closest(".color");
  if (!btn) return;
  btn.classList.toggle("active");

  const colors = state.filters.get("color") || [];
  const colorValue = btn.dataset.color;

  if(btn.classList.contains("active")) {
    state.filters.set("color", [...colors, colorValue])
  } else {
    const updated = colors.filter(f => f !== colorValue);
    updated.length ? state.filters.set("color", updated) : state.filters.delete("color");
  }
  
  

 
  filterProducts(products, state.filters);
  drawFilterTags();


});

sortContainer.addEventListener("click", (event) => {
  event.stopPropagation();
  setSortMenu(!sortContainer.querySelector(".sort-content").classList.contains("show"));
});

filterSection.addEventListener("change", (event) => {
  const filterType = event.target.closest(".filter-container").dataset.filterType;

  if (!event.target.type === "checkbox") return;
  // append selected filters to active filters array
  if (event.target.checked) {
    if (filterType === "category") {
      state.filters.set("category", [event.target.value]);
    } else {
      // check if filter not already there 
      if(!state.filters.has(filterType)) state.filters.set(filterType, []);
      state.filters.get(filterType).push(event.target.value);
    }
  } else {
    const updated = (state.filters.get(filterType) || []).filter(f => f !== event.target.value);
    updated.length ? state.filters.set(filterType, updated) : state.filters.delete(filterType)
  }
  
  
  filterProducts(products, state.filters);
  drawFilterTags();
  
  // console.log("active filters:",activeFilters)

});

categoryFilter.forEach((checkbox) => {
  // add event listener to each checkbox
  checkbox.addEventListener("change", (event) => {
    // active categories to only show currently selected category
    
    
    // uncheck all other checkboxes
    categoryFilter.forEach((cb) => {
      if (cb !== event.target) {
        cb.checked = false;
      }
    });


  });
});

colors.forEach(({ name, value, hex }) => {
  const li = document.createElement("li");
  li.className = "color-wrapper";

  const btn = document.createElement("button");
  btn.className = "color";
  btn.dataset.color = value;
  btn.style.setProperty("--swatch", hex);
  btn.setAttribute("aria-label", name);
  // Special case: white needs a border so it's visible
  if (value === "white") btn.dataset.light = "true";

  li.appendChild(btn);
  picker.appendChild(li);
});

function setSortMenu(open) {
  sortContainer.querySelector(".sort-content").classList.toggle("show", open);
  sortIcon.classList.toggle("rotate-down", open);
  document.getElementById("sort-btn").setAttribute("aria-expanded", open);
}

// The shared tags show raw values ("over_150"), so use each checkbox's own label.
function drawFilterTags() {
  renderFilterTags(state.filters);
  appliedFilters.querySelectorAll(".filter-button").forEach(tag => {
    const input = [...filterSection.querySelectorAll(".check")].find(check => check.value === tag.dataset.filterTag);
    if (input) tag.firstChild.data = `${input.labels[0].textContent} `;
  });
}

// Shows the button while Firestore has more pages. Listings load newest first, so
// for a single day only the oldest loaded one can still have listings to come.
function canLoadMore() {
  const dayComplete = selectedDay && selectedDay !== listedDay(products.at(-1).data());
  return paging.hasMore && !dayComplete;
}

function updateLoadMoreVisibility() {
  loadMoreBtn.style.display = canLoadMore() ? "" : "none";
}

loadMoreBtn.addEventListener("click", async () => {
  setButtonLoading(loadMoreBtn, true);

  try {
    const next = showingNewest
      ? await loadNewestProducts(paging)
      : await loadProducts("listingType", "release", paging);
    products.push(...next);
    if (showingNewest) drawDayButtons();
    filterProducts(products, state.filters);
  } catch (error) {
    console.error("Error loading more products:", error);
  } finally {
    setButtonLoading(loadMoreBtn, false);
    updateLoadMoreVisibility();
  }
});

sortOption.forEach((link) => {
  link.addEventListener("click", function (e) {
    e.preventDefault();

    sortSelect.textContent = this.textContent;
    const sortSelection = sortSelect.textContent;

    // The first option is the order the page already has, so it needs no tag.
    if (this === defaultSort) state.filters.delete("sort");
    else state.filters.set("sort", [sortSelection]);

    filterProducts(products, state.filters);
    drawFilterTags();



  });
});


const matchesFilter = (data, key, values) => {
  if (key === "price") return matchesPriceBuckets(data.listingPrice, values);
  // Sellers type the brand, so "New Balance" has to match "new-balance".
  if (key === "brand") return values.includes(data.brand?.trim().toLowerCase().replace(/\s+/g, "-"));
  return values.includes(data[key]);
};

const filterProducts = (products, filters) => {
  const source = showingNewest ? products : calendarReleases(products, filters.get("type"));
  const filtered = source.filter(product => {
    const data = product.data();
    if (selectedDay && listedDay(data) !== selectedDay) return false;
    for (const [key, values] of filters) {
      if (key === "sort" || key === "type") continue;
      if (!matchesFilter(data, key, values)) {
        return false;
      }
    }
    return true;
  });
  filteredProducts = filtered;

  console.log(filters)
  if (filters.has("sort")) {
    sortProducts(filters.get("sort")[0]);
    return;
  }
  displayProducts(filtered, releasesProductTemplate)
};

const sortProducts = (sortType) => {
  if (!sortType) return;

  let sortedProducts = [...filteredProducts];

  console.log("Sorted Products:",sortedProducts)

  if (sortType === "Price: Low-High") {
    sortedProducts = sortedProducts.sort((a, b) => a.data().listingPrice - b.data().listingPrice);
  } else if (sortType === "Price: High-Low") {
    sortedProducts = sortedProducts.sort((a, b) => b.data().listingPrice - a.data().listingPrice);
  }
  
  displayProducts(sortedProducts, releasesProductTemplate)

  
};

