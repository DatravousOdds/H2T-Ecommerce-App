
import { checkUserStatus } from '../auth/auth.js';
import { loadProducts, loadNewestProducts, displayProducts as displayListings, matchesPriceBuckets, updateResultsCount, deleteMapEntry, colors, resetFilterUI, renderFilterTags } from '../core/global.js';
import { setButtonLoading } from '../components/pageLoader.js';
import { initCartDrawer } from '../components/cartDrawer.js';
import { releasesProductTemplate, emptyReleases, calendarReleases, noMatchingReleases, newestNote } from '../core/releaseCards.js';

initCartDrawer();

const sortSelect = document.getElementById("sort-select");
const sortIcon = document.querySelector("#sort-btn i");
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
    expandDetails.addEventListener("click", function () {
      let dropDownFilterOptions = this.nextElementSibling;
      if (dropDownFilterOptions) {
        dropDownFilterOptions.classList.toggle("show");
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

const displayProducts = (products, template) => {
  if (showingNewest && products.length) return displayListings(products, "productsContainer");

  const productsContainer = document.getElementById("productsContainer");
  // clear existing products
  productsContainer.innerHTML = "";
  // display
  if (products.length === 0) {
    // Reuses .chart-empty-state so this matches the price-history empty state on product.html.
    const filtering = [...state.filters.keys()].some(key => key !== "sort");
    productsContainer.innerHTML = filtering ? noMatchingReleases : emptyReleases;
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
  if (products.length) document.getElementById("releaseNote").textContent = newestNote;
} else {
  document.getElementById("typeFilter").hidden = false;
}
displayProducts(filteredProducts, releasesProductTemplate);
updateLoadMoreVisibility();

window.onclick = (event) => {
  if (!event.target.matches(".dropdown-btn")) {
    let dropdowns = document.getElementsByClassName("sort-content");
    for (let i = 0; i < dropdowns.length; i++) {
      let openDropdown = dropdowns[i];

      if (openDropdown.classList.contains("show")) {
        openDropdown.classList.remove("show");
      }
    }
  }
};

filterDisplay.addEventListener('click', (e) => {
  const btn = e.target.closest('.filter-button');

  if (!btn) return;
  
  const datasetFilterTag = btn.dataset.filterTag;

  if(!datasetFilterTag) return;

  if (datasetFilterTag !== "clear-all") {
    deleteMapEntry(state.filters, datasetFilterTag);
    resetFilterUI(datasetFilterTag);
    btn.remove();
    
    filterProducts(products,state.filters);
    if (state.filters.size === 0) filterDisplay.classList.remove("active");

  } else {
    const filterContainers = document.querySelectorAll(".filter-container");
    const colors = document.querySelectorAll('.color.active');
    
    colors.forEach(color => color.classList.remove('active'));
    
    filterContainers.forEach(container => {
      const input = container.querySelector("input[type='checkbox']:checked");

      if (input) {
        input.checked = false;
      } 

      if (container.classList.contains('show')) {
    
        container.classList.remove('show');
        
      }
    })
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
  renderFilterTags(state.filters); 


});

sortContainer.addEventListener("click", (event) => {
  event.stopPropagation();
  toggleDropdown(sortContainer, sortIcon);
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
  renderFilterTags(state.filters);
  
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

const toggleDropdown = (container, icon) => {
  container.querySelector(".sort-content").classList.toggle("show");
  icon.classList.toggle("rotate-down");
};

// shows the load more button only while Firestore has more pages left for the active category
function updateLoadMoreVisibility() {
  loadMoreBtn.style.display = paging.hasMore ? "" : "none";
}

loadMoreBtn.addEventListener("click", async () => {
  setButtonLoading(loadMoreBtn, true);

  try {
    const next = showingNewest
      ? await loadNewestProducts(paging)
      : await loadProducts("listingType", "release", paging);
    products.push(...next);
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

    state.filters.set("sort", [sortSelection]);

    sortProducts(sortSelection);
    
    renderFilterTags(state.filters); 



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
  } else if (sortType === "Newest") {
    sortedProducts = sortedProducts.sort((a, b) => b.data().createdAt - a.data().createdAt);
  } else if (sortType === "Featured") {
    // TODO: Implement logic for featured
  }
  
  displayProducts(sortedProducts, releasesProductTemplate)

  
};

