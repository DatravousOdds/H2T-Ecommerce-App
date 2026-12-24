import { ICONS, headerReady, setTabBarSignedIn } from "./tabBar.js";
import { logout, checkUserStatus } from "../auth/auth.js";
import { getCartCount } from "../core/global.js";
import { escapeHtml } from "../core/escapeHtml.js";
import { setupSearch } from "../pages/search.js";
import { setupNotifications } from "../pages/notifications.js";
import { setupQrScanner } from "./qrScanner.js";

// ============================================
// SHARED NAV STRUCTURE - Used by both states
// ============================================
// The five items below used to be hardcoded directly into the slide-menu
// markup after the auth-specific content. Pulling them into named fragments
// lets each nav state (logged out / logged in / admin) assemble its own
// item order instead of always getting Home/Shop/Sell/Authentication/Help stuck
// at the end in a fixed sequence -- see LoggedInNav's admin ordering below.
const mobileHomeItem = `
  <li>
    <a href="/" class="menu-item">
      <i class="fa-solid fa-home"></i>
      <span>Home</span>
    </a>
  </li>
`;

const mobileShopItem = `
  <li class="menu-dropdown">
    <button class="menu-item dropdown-trigger">
      <i class="fa-solid fa-shopping-bag"></i>
      <span>Shop</span>
      <i class="fa-solid fa-chevron-right"></i>
    </button>
    <ul class="submenu">
      <li><a href="/mens">Men</a></li>
      <li><a href="/women">Women</a></li>
      <li><a href="/collectibles">Collectibles</a></li>
      <li><a href="/accessories">Accessories</a></li>
      <li><a href="/releases">Releases</a></li>
    </ul>
  </li>
`;

const mobileAuthenticationItem = `
  <li>
    <a href="/authenticate" class="menu-item">
      <i class="fa-solid fa-shield-alt"></i>
      <span>Authentication</span>
    </a>
  </li>
`;

const mobileSellItem = `
  <li>
    <a href="/seller" class="menu-item">
      <i class="fa-solid fa-store"></i>
      <span>Sell</span>
    </a>
  </li>
`;

const mobileHelpItem = `
  <li>
    <a href="/contact" class="menu-item">
      <i class="fa-solid fa-question-circle"></i>
      <span>Help</span>
    </a>
  </li>
`;

// Thin rule between menu groups (account / browse / admin / help).
const mobileDivider = `<li class="menu-divider" role="separator"></li>`;

// Notifications belong to an account, so the bell is only passed in by the
// logged-in nav. Logged-out visitors get no bell at all.
const desktopBellItem = `
        <li>
          <a href="#notifications" class="nav-link notification-link" aria-label="Notifications">
            <i class="fa-solid fa-bell"></i>
            <span class="notification-badge" aria-label="Unread notifications">0</span>
          </a>
        </li>`;

const getSharedNavHTML = (rightSideContent, desktopAuthContent, mobileMenuContent, desktopBell = "") => `
  <nav class="navbar" aria-label="main navigation">
    <!-- Left section with search and logo -->
    
    <div class="search-section">
      <a href="/" aria-label="Go to homepage"><img src="/images/Hexxo_Bg_Removed.png" class="logo-img" width="1354" height="1268"/></a>

      <form class="search-form" role="search">
        <div class="input-icon-wrapper input-width-full" aria-label="Search">
          <input type="text" placeholder="Search" class="search-input input-with-icon" aria-label="Search Products">
          <i class="fa-solid fa-magnifying-glass icon-element"></i>
          <button type="button" class="qr-scan-btn" id="qrScanBtn" aria-label="Scan a certificate QR code">
            <svg width="14" height="16" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
              <path fill-rule="evenodd" d="M0 0h6v6H0z M2 2h2v2H2z M8 0h6v6H8z M10 2h2v2h-2z M0 8h6v6H0z M2 10h2v2H2z"/>
              <path d="M8 8h2v2H8z M12 8h2v2h-2z M10 10h2v2h-2z M8 12h2v2H8z M12 12h2v2h-2z"/>
            </svg>
          </button>
        </div>
      </form>
    </div>

    <!-- Small screen nav - USER SPECIFIC CONTENT -->
    ${rightSideContent}

    <!-- Mobile menu button -->
    <button class="menu-button" aria-label="Menu" aria-expanded="false" aria-controls="slide-menu">
      ${ICONS.menu}
    </button>

    <!-- Desktop Navigation menu -->
    <div class="nav-menu" id="main-menu" aria-hidden="true">
      <button class="close-btn" aria-label="Close Menu" aria-controls="main-menu">
        <i class="fa-solid fa-x"></i>
      </button>
    
      <ul class="nav-list">
        <li class="has-dropdown">
          <a href="#" class="nav-link">Services
            <i class="fa-solid fa-chevron-down"></i>
          </a>
          <div class="services-dropdown">
            <div class="dropdown-content">
              <div class="services-grid">
                <a href="/authenticate" class="service-item">
                  <div class="service-icon">
                    <i class="fa-solid fa-screwdriver"></i>
                  </div>
                  <div class="service-info">
                    <h4>Authentication</h4>
                    <p>Authenticate your products with our expert team.</p>
                    <span class="service-price">From $4.99/item</span>
                  </div>
                </a>
                <a class="service-item is-disabled" aria-disabled="true">
                  <div class="service-icon">
                    <i class="fa-solid fa-handshake"></i>
                  </div>
                  <div class="service-info">
                    <h4>Trade-in</h4>
                    <p>Trade in your products for a new one or store credit.</p>
                    <span class="coming-soon-badge">Coming Soon</span>
                  </div>
                </a>
                <a class="service-item is-disabled" aria-disabled="true">
                  <div class="service-icon">
                    <i class="fa-solid fa-store"></i>
                  </div>
                  <div class="service-info">
                    <h4>Sell to Us</h4>
                    <p>Quick and easy selling process.</p>
                    <span class="coming-soon-badge">Coming Soon</span>
                  </div>
                </a>
              </div>
            </div>
          </div>
        </li>
        <li><a href="/releases" class="nav-link">Releases</a></li>
        <li><a href="/mens" class="nav-link">Men</a></li>
        <li><a href="/women" class="nav-link">Women</a></li>
        <li><a href="/collectibles" class="nav-link">Collectibles</a></li>
        <li><a href="/accessories" class="nav-link">Accessories</a></li>
        <li><a href="/seller" class="nav-link">Sell</a></li>
        ${desktopBell}
        <li>
          <a href="#" class="nav-link cart-link" id="cartBtn" aria-label="Shopping cart">
            <i class="fa-solid fa-bag-shopping"></i>
            <span class="cart-amount" id="cart-amount" aria-label="Cart items">0</span>
          </a>
        </li>
        
        <!-- DESKTOP AUTH CONTENT (Login/Signup OR Profile) -->
        ${desktopAuthContent}
      </ul>
    </div>

    <!-- Mobile Slide-out menu -->
    <div class="slide-menu-overlay">
      <div class="slide-menu" id="slide-menu" aria-hidden="true">
        <div class="menu-header">
          <button class="close-slide-menu" aria-label="Close Menu" aria-controls="slide-menu">
            <i class="fa-solid fa-x"></i>
          </button>
        </div>
        
        <ul class="slide-menu-list">
          <!-- MOBILE MENU CONTENT (order varies by auth/admin state -- see LoggedOutNav/LoggedInNav) -->
          ${mobileMenuContent}
        </ul>
      </div>
    </div>
  </nav>
`;



// ============================================
// LOGGED OUT STATE
// ============================================
const LoggedOutNav = () => ({
  rightSide: `
    <div class="small-screen-nav-container">
      <ul class="small-screen-nav">
        <li>
          <a href="/login" class="nav-link" aria-label="Log in">
            ${ICONS.person}
          </a>
        </li>
        <li>
          <a href="#" class="nav-link cart-link" id="cartBtn" aria-label="Shopping cart">
            ${ICONS.bag}
            <span class="cart-amount" id="cart-amout" aria-label="Cart items">0</span>
          </a>
        </li>
      </ul>
    </div>
  `,
  desktop: `
    <li>
      <a href="/login" class="button-link login-button">Login</a>
    </li>
    <li>
      <a href="/signup" class="button-link signup-button">Signup</a>
    </li>
  `,
  mobile: `
    <li>
      <a href="/signup" class="menu-item">
        <i class="fa-solid fa-user-plus"></i>
        <span>Signup</span>
      </a>
    </li>
    <li>
      <a href="/login" class="menu-item">
        <i class="fa-solid fa-sign-in-alt"></i>
        <span>Login</span>
      </a>
    </li>
    ${mobileDivider}
    ${mobileHomeItem}
    ${mobileShopItem}
    ${mobileSellItem}
    ${mobileAuthenticationItem}
    ${mobileDivider}
    ${mobileHelpItem}
  `
});

// ============================================
// LOGGED IN STATE
// ============================================
const LoggedInNav = (user) => ({
  rightSide: `
    <div class="small-screen-nav-container">
      <ul class="small-screen-nav">
        <li>
          <a href="#notifications" class="nav-link notification-link" aria-label="Notifications">
            ${ICONS.bell}
            <span class="notification-badge" aria-label="Unread notifications">0</span>
          </a>
        </li>
        <li>
          <a href="/profile" class="nav-link" aria-label="User profile">
            <img src="${user.profileImage || "/images/default-avatar.svg"}" 
                 alt="user profile picture" 
                 class="profile-picture" />
          </a>
        </li>
        <li>
          <a href="#" class="nav-link cart-link" id="cartBtn" aria-label="Shopping cart">
            ${ICONS.bag}
            <span class="cart-amount" id="cart-amount" aria-label="Cart items">0</span>
          </a>
        </li>
      </ul>
    </div>
  `,
  desktop: `
    <li>
      <a href="/profile" class="nav-link" aria-label="User profile">
        <img src="${user.profileImage || "/images/default-avatar.svg"}" 
             alt="user profile picture" 
             class="profile-picture" 
             onerror="this.src='/images/default-avatar.svg'" />
      </a>
      <div class="user-dropdown-menu">
        <div class="menu-identity">
          <img src="${escapeHtml(user.profileImage || "/images/default-avatar.svg")}"
               alt=""
               onerror="this.onerror=null;this.src='/images/default-avatar.svg'" />
          <div>
            <span>Signed in as</span>
            <strong class="menu-name" dir="auto"></strong>
          </div>
        </div>
        <div class="menu-links">
          <div class="menu-group">
            <a href="/profile?tab=profile" class="dropdown-item">
              <i class="fa-solid fa-user"></i>
              <span>Profile</span>
            </a>
            <a href="/profile?tab=payment-information" class="dropdown-item">
              <i class="fa-solid fa-wallet"></i>
              <span>Payment Information</span>
            </a>
            <a href="/profile?tab=notification" class="dropdown-item">
              <i class="fa-solid fa-bell"></i>
              <span>Notifications</span>
            </a>
            <a href="/profile?tab=settings" class="dropdown-item">
              <i class="fa-solid fa-gear"></i>
              <span>Settings</span>
            </a>
          </div>
          <div class="menu-group">
            <a href="/profile?tab=purchases" class="dropdown-item">
              <i class="fa-solid fa-sack-dollar"></i>
              <span>Purchases</span>
            </a>
            <a href="/profile?tab=favorites" class="dropdown-item">
              <i class="fa-solid fa-bookmark"></i>
              <span>Favorites</span>
            </a>
            <a href="/profile?tab=certificates" class="dropdown-item">
              <i class="fa-solid fa-certificate"></i>
              <span>Certificates</span>
            </a>
          </div>
          <div class="menu-group">
            <a href="/profile?tab=selling" class="dropdown-item">
              <i class="fa-solid fa-hand-holding-dollar"></i>
              <span>Seller Dashboard</span>
            </a>
            <a href="/brand-onboarding" class="dropdown-item">
              <i class="fa-solid fa-store"></i>
              <span>My Brand</span>
            </a>
          </div>
          ${user.isAdmin ? `
          <details class="menu-group" ontoggle="if (this.open) this.scrollIntoView({ block: 'nearest' })">
            <summary class="dropdown-item">
              <i class="fa-solid fa-clipboard-check"></i>
              <span>Admin Reviews</span>
              <i class="fa-solid fa-chevron-down"></i>
            </summary>
            <a href="/admin/authentication-review.html" class="dropdown-item">Authentication</a>
            <a href="/admin/delivery-confirmation-review.html" class="dropdown-item">Delivery Confirmation</a>
            <a href="/admin/order-authentication-review.html" class="dropdown-item">Order Authentication</a>
            <a href="/admin/brand-review.html" class="dropdown-item">Brands</a>
          </details>
          ` : ""}
        </div>
        <a href="#" class="dropdown-item" id="logoutBtn">
          <i class="fa-solid fa-right-from-bracket"></i>
          <span>Log Out</span>
        </a>
      </div>
    </li>
  `,
  mobile: (() => {
    const profileDropdown = `
      <li class="menu-dropdown">
        <button class="menu-item dropdown-trigger">
          <i class="fa-solid fa-user"></i>
          <span>Profile</span>
          <i class="fa-solid fa-chevron-right"></i>
        </button>
        <ul class="submenu">
          <li><a data-section="profile" href="/profile?tab=profile">Profile</a></li>
          <li><a data-section="payment-information" href="/profile?tab=payment-information">Payment Information</a></li>
          <li><a data-section="selling" href="/profile?tab=selling">Seller Dashboard</a></li>
          <li><a href="/brand-onboarding">My Brand</a></li>
          <li><a data-section="favorites" href="/profile?tab=favorites">Favorites</a></li>
          <li><a data-section="notification" href="/profile?tab=notification">Notifications</a></li>
          <li><a data-section="purchases" href="/profile?tab=purchases">Purchases</a></li>
          <li><a data-section="certificates" href="/profile?tab=certificates">Certificates</a></li>
          <li><a data-section="settings" href="/profile?tab=settings">Settings</a></li>
        </ul>
      </li>
    `;

    // Review queues collapsed into one row (same dropdown Shop/Profile use)
    // so four long labels don't crowd out everything else in the menu.
    const adminItems = `
      <li class="menu-dropdown">
        <button class="menu-item dropdown-trigger">
          <i class="fa-solid fa-clipboard-check"></i>
          <span>Admin Reviews</span>
          <i class="fa-solid fa-chevron-right"></i>
        </button>
        <ul class="submenu">
          <li><a href="/admin/authentication-review.html">Authentication</a></li>
          <li><a href="/admin/delivery-confirmation-review.html">Delivery Confirmation</a></li>
          <li><a href="/admin/order-authentication-review.html">Order Authentication</a></li>
          <li><a href="/admin/brand-review.html">Brands</a></li>
        </ul>
      </li>
      ${mobileDivider}
    `;

    const logoutItem = `
      <li>
        <a href="#" class="menu-item" id="mobileLogoutLink">
          <i class="fa-solid fa-sign-out-alt"></i>
          <span>Logout</span>
        </a>
      </li>
    `;

    // One order for everyone: account, browse, (admin), then Help and
    // Logout last so Logout is never next to a frequently tapped row.
    return `
      ${profileDropdown}
      ${mobileDivider}
      ${mobileHomeItem}
      ${mobileShopItem}
      ${mobileSellItem}
      ${mobileAuthenticationItem}
      ${mobileDivider}
      ${user.isAdmin ? adminItems : ""}
      ${mobileHelpItem}
      ${logoutItem}
    `;
  })()
});

// ============================================
// MAIN FUNCTION - OPTIMIZED VERSION
// ============================================
const newNav =  async () => {
  const nav = document.querySelector("#header");
  if (!nav) return;

  // check sessionStorage
  const user = await checkUserStatus();
  setTabBarSignedIn(Boolean(user));

  // if user is logined show menu with profile icon without login & signout button
  if (user) {
    console.log('⚡ Logged in — showing logged in nav');
    const currnetUser = JSON.parse(JSON.stringify(user));
    const content = LoggedInNav(currnetUser);

    nav.innerHTML = getSharedNavHTML(
      content.rightSide,
      content.desktop,
      content.mobile,
      desktopBellItem
    );

    headerReady();
    const renderName = ({ username, firstName, lastName, displayName }) => {
      const fullName = [firstName, lastName].filter(Boolean).join(" ").trim();
      nav.querySelector(".menu-name").textContent = username || fullName || displayName || "My account";
    };
    renderName(user);
    // Sent by updateCachedUser when the name is edited on the profile page.
    document.addEventListener("profile-name-updated", (event) => renderName(event.detail));

    setupEventListeners(nav);
    setupLogoutHandlers(nav);
    setupSearch(nav);
    setupNotifications();
    setupQrScanner(nav);

  } else {
    // No user found in session 
    console.log('⚡ No user — showing logged out nav');
    const content = LoggedOutNav();

    nav.innerHTML = getSharedNavHTML(
      content.rightSide,
      content.desktop,
      content.mobile
    );

    headerReady();
    setupEventListeners(nav);
    setupSearch(nav);
    setupNotifications();
    setupQrScanner(nav);
  }
  console.log("cart update..")
  updateCartCount()

  document.addEventListener('cart-updated', updateCartCount);

};


function updateCartCount() {
  const cartAmount = document.querySelectorAll('.cart-amount');
  console.log("Cart count", getCartCount())
  if (getCartCount() > 0) {
      cartAmount.forEach(el => {
      console.log("element:", el);
      el.textContent = getCartCount();
      el.classList.add('active')
    })
  } else {
    cartAmount.forEach(el => el.classList.remove('active'));
  }
}

// ============================================
// SETUP LOGOUT HANDLERS
// ============================================
const setupLogoutHandlers = (nav) => {
  const logoutBtn = nav.querySelector("#logoutBtn");
  const mobileLogoutLink = nav.querySelector("#mobileLogoutLink");

  if (logoutBtn) {
    logoutBtn.addEventListener("click", (e) => {
      e.preventDefault();
      logout();
    });
  }
  
  if (mobileLogoutLink) {
    mobileLogoutLink.addEventListener("click", (e) => {
      e.preventDefault();
      logout();
    });
  }
};

// ============================================
// SETUP EVENT LISTENERS
// ============================================
const setupEventListeners = (nav) => {
  if (!nav) {
    console.error("Navigation container not found");
    return;
  }

  const dropdownTrigger = nav.querySelectorAll(".dropdown-trigger") || [];
  const menuButton = nav.querySelector(".menu-button");
  const slideMenu = nav.querySelector(".slide-menu");
  const closeSlideMenu = nav.querySelector(".close-slide-menu");
  const slideMenuOverlay = nav.querySelector(".slide-menu-overlay");
  const cartBtns = nav.querySelectorAll('#cartBtn');
  const cartDrawer = document.getElementById('cartDrawer');

  if (!menuButton || !slideMenu || !closeSlideMenu || !slideMenuOverlay) {
    console.error("Required navigation elements not found");
    return;
  }

  cartBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      console.log("Opening cart...");
      cartDrawer?.classList.add('is-open');
    });
  });
  

  // Single place that opens/closes the menu, so every way of closing it
  // (X, tap outside, Escape, picking a link) also releases the scroll lock.
  const setMenuOpen = (open) => {
    slideMenu.classList.toggle("active", open);
    slideMenuOverlay.classList.toggle("active", open);
    // Stop the page behind the menu from scrolling under the user's finger.
    document.body.style.overflow = open ? "hidden" : "";
  };

  menuButton.addEventListener("click", () => {
    setMenuOpen(!slideMenu.classList.contains("active"));
  });

  closeSlideMenu.addEventListener("click", () => setMenuOpen(false));

  // The menu is a child of the overlay, so only close when the tap landed
  // on the dark area itself, not on something inside the menu.
  slideMenuOverlay.addEventListener("click", (e) => {
    if (e.target === slideMenuOverlay) setMenuOpen(false);
  });

  document.addEventListener("keydown", (e) => {
    // Only when the menu is open: closing clears the body scroll lock, and
    // page modals (product, reviews, trade request) hold that same lock.
    if (e.key === "Escape" && slideMenu.classList.contains("active")) setMenuOpen(false);
  });

  // Mark the row for the page the user is on. Links in a dropdown also mark
  // their parent row, since the dropdown starts collapsed.
  const normalizePath = (path) => path.replace(/\/index\.html$/, "/");
  slideMenu.querySelectorAll('a[href]:not([href^="#"])').forEach((link) => {
    const samePage =
      normalizePath(link.pathname) === normalizePath(window.location.pathname) &&
      (!link.search || link.search === window.location.search);
    if (!samePage) return;

    link.classList.add("is-current");
    link.setAttribute("aria-current", "page");
    link.closest(".menu-dropdown")?.querySelector(".dropdown-trigger")?.classList.add("is-current");
  });

  // Dropdown triggers
  dropdownTrigger.forEach((trigger) => {
    trigger.addEventListener("click", () => {
      const menuItem = trigger.closest(".menu-dropdown");
      if (!menuItem) return;

      const submenu = menuItem.querySelector(".submenu");
      if (!submenu) return;

      // Accordion: opening one dropdown closes the others so the list
      // never grows past a screen.
      dropdownTrigger.forEach((other) => {
        if (other === trigger) return;
        other.classList.remove("expanded");
        other.closest(".menu-dropdown")?.querySelector(".submenu")?.classList.remove("active");
      });

      trigger.classList.toggle("expanded");
      submenu.classList.toggle("active");
    });
  });

  nav.querySelectorAll(".submenu a").forEach((link) => {
    link.addEventListener("click", (e) => {
      // On the Account page, switch sections without a reload (see
      // accountList.js). Everywhere else the link's own address does the work.
      const section = document.querySelector(`.tab-btn[data-tab="${link.dataset.section}"]`);
      if (section) {
        e.preventDefault();
        section.click();
      }

      setMenuOpen(false);
    });
  });
};


// Initialize
newNav();
