// Bottom tab bar for phones (styles and the 768px cutoff live in style2.css).
//
// No imports, on purpose. The real header and the login state both wait for
// Firebase, so anything drawn after it vanishes and pops back in on every page
// change. Pages load this file with blocking="render", which puts the bar and
// the last header in the first paint.

const path = location.pathname;
const SHOP_PATHS = ["/shop", "/mens", "/women", "/accessories", "/collectibles", "/releases", "/brands"];
const isShop = SHOP_PATHS.some((p) => path === p || path.startsWith(`${p}/`));

// Inline SVG rather than Font Awesome, whose script loads after the first paint.
// nav.js uses these for the small-screen header too, so both bars match.
const svg = (d) => `<svg class="nav-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
export const ICONS = {
  home: svg("M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"),
  shop: svg("M10 5a2 2 0 1 1 2 2v2l8.4 6.3a1.5 1.5 0 0 1-.9 2.7h-15a1.5 1.5 0 0 1-.9-2.7L12 9"),
  plus: svg("M12 5v14M5 12h14"),
  bell: svg("M6 9a6 6 0 1 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9M10 20.5a2.2 2.2 0 0 0 4 0"),
  person: svg("M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"),
  bag: svg("M5 8h14l1 12.5H4zM8.5 11V7a3.5 3.5 0 0 1 7 0v4"),
  menu: svg("M4 7h16M4 12h16M4 17h16"),
  shield: svg("M12 3l8 3v6c0 4.5-3.3 7.8-8 9-4.7-1.2-8-4.5-8-9V6zM8.5 12l2.5 2.5 4.5-5"),
};

// opens: the id of a popover to open instead of going to href.
const tab = ({ label, href, icon, current = false, className = "", badge = "", opens = "" }) => {
  const tag = opens ? "button" : "a";
  return `
  <${tag} ${opens ? `type="button" popovertarget="${opens}"` : `href="${href}"`} class="tab-bar__item ${className}" ${current ? "data-here" : ""}>
    <span class="tab-bar__icon">
      ${icon}
      ${badge}
    </span>
    ${label}
  </${tag}>`;
};

const bar = document.createElement("nav");
bar.className = "tab-bar";
bar.setAttribute("aria-label", "Quick navigation");

const mark = document.createElement("span");
mark.className = "tab-bar__mark";

// On phones Shop opens this list of categories instead of a page. The browser
// closes it on a second tap, Escape, Android's Back button or a tap on another
// tab. Browsers without popovers (Safari before 17) keep the plain Shop link.
const hasPopover = HTMLElement.prototype.hasOwnProperty("popover");
const CATEGORIES = [["Men", "/mens"], ["Women", "/women"], ["Accessories", "/accessories"], ["Collectibles", "/collectibles"], ["Releases", "/releases"], ["Brands", "/brands"]];
const shopSheet = document.createElement("div");
shopSheet.id = "shop-sheet";
shopSheet.className = "shop-sheet";
shopSheet.popover = "auto";
// The price matches the Services menu in nav.js.
shopSheet.innerHTML = `
  <div class="shop-sheet__top">
    <h2 class="shop-sheet__title">Shop</h2>
    <a href="/shop/" class="shop-sheet__all">View all <span aria-hidden="true">→</span></a>
  </div>
  <nav aria-label="Shop categories">
    ${CATEGORIES.map(([label, href]) => `<a href="${href}" class="shop-sheet__link" ${path === href ? 'aria-current="page"' : ""}><span>${label}</span><span aria-hidden="true">→</span></a>`).join("")}
  </nav>
  <a href="/authenticate" class="shop-sheet__auth">
    ${ICONS.shield}
    <span><strong>Authenticate an item</strong>From $4.99/item</span>
    <span aria-hidden="true">→</span>
  </a>`;

// Every tab is one tap away, so the browser fetches those pages early. Links
// the page doesn't show are skipped, which leaves larger screens out, and the
// Shop list's pages until it opens.
// The slashes on /shop/ and /seller/ matter: without them the server redirects.
const prefetch = document.createElement("script");
prefetch.type = "speculationrules";
prefetch.textContent = JSON.stringify({
  prefetch: [{ where: { selector_matches: ".tab-bar__item:not(.notification-link), .shop-sheet a" }, eagerness: "immediate" }],
});

// The mark sits on Shop while its list is open, otherwise on this page's own
// tab, if it has one.
let listOpen = false;
const restingTab = () => bar.querySelector(listOpen ? ".tab-bar__item--shop" : "[data-here]");
const moveMark = (to) => {
  const from = mark.isConnected && mark.getBoundingClientRect().left;
  bar.querySelector("[aria-current]")?.removeAttribute("aria-current");
  if (!to) return mark.remove();
  to.setAttribute("aria-current", listOpen ? "true" : "page");
  to.prepend(mark);
  mark.getAnimations().forEach((animation) => animation.cancel());
  if (from === false || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const distance = from - mark.getBoundingClientRect().left;
  mark.animate({ transform: [`translateX(${distance}px)`, "none"] }, { duration: 200, easing: "ease-out" });
};

const draw = (signedIn) => {
  bar.innerHTML = [
    tab({
      label: "Home", href: "/", current: path === "/",
      icon: ICONS.home,
    }),
    tab({
      label: "Shop", href: "/shop/", current: isShop, className: "tab-bar__item--shop",
      icon: ICONS.shop, opens: hasPopover && shopSheet.id,
    }),
    tab({ label: "Sell", href: "/seller/", className: "tab-bar__item--sell", icon: ICONS.plus }),
    // notifications.js opens its panel from .notification-link and fills the
    // badge; the href is where the tap goes if that hasn't loaded yet.
    signedIn && tab({
      label: "Alerts", href: "/profile?tab=notification", className: "notification-link",
      icon: ICONS.bell,
      badge: '<span class="notification-badge" aria-label="Unread notifications">0</span>',
    }),
    tab({
      label: signedIn ? "Account" : "Log in", href: signedIn ? "/profile" : "/login", current: path === "/profile",
      icon: ICONS.person,
    }),
  ].filter(Boolean).join("");
  moveMark(restingTab());
};

document.body.append(bar, prefetch);
if (hasPopover) document.body.append(shopSheet);

// Back from a page the list opened lands on the open list again. history.state
// remembers that per page visit; closing the list forgets it.
shopSheet.addEventListener("click", (e) => {
  const link = e.target.closest("a");
  if (!link || e.metaKey || e.ctrlKey || e.shiftKey) return;
  history.replaceState({ ...history.state, shopList: true }, "");
  sessionStorage.setItem("openedFromShopList", link.pathname);
});
shopSheet.addEventListener("beforetoggle", (e) => {
  listOpen = e.newState === "open";
  moveMark(restingTab());
});
shopSheet.addEventListener("toggle", (e) => {
  if (e.newState !== "closed") return;
  shopSheet.classList.remove("shop-sheet--restored");
  if (history.state?.shopList) history.replaceState({ ...history.state, shopList: false }, "");
});
if (hasPopover && history.state?.shopList) {
  shopSheet.classList.add("shop-sheet--restored");
  shopSheet.showPopover();
}

// Last known login state, so the first draw is almost always right. It only
// picks which tabs show; logout() clears it along with the rest of localStorage.
// Drawn after the list is reopened, so the mark starts in the right place.
let drawnSignedIn = localStorage.getItem("signedIn") === "1";
draw(drawnSignedIn);

// Answer the tap right away instead of when the next page arrives.
bar.addEventListener("click", (e) => {
  const item = e.target.closest(".tab-bar__item");
  // Alerts and Shop open a panel on this page. Modified clicks open another tab.
  if (!item || e.defaultPrevented || item.matches(".notification-link, button") || e.metaKey || e.ctrlKey || e.shiftKey) return;
  moveMark(item);
});

// The Back button can bring this page back exactly as it was left.
addEventListener("pageshow", (e) => {
  if (e.persisted) moveMark(restingTab());
});

// The browser gives every tap during the page fade to <html>. End the fade and
// pass the tap on to whatever is under the finger, so quick taps aren't lost.
let fade;
addEventListener("pagereveal", (e) => {
  fade = e.viewTransition;
  // Picks the sideways slide in style2.css. This runs before anyone can tap, so
  // an open list means the visitor just came back to it.
  const fromList = sessionStorage.getItem("openedFromShopList") === path;
  sessionStorage.removeItem("openedFromShopList");
  if (shopSheet.matches(":popover-open")) fade?.types.add("shop-back");
  else if (fromList) fade?.types.add("shop-in");
});
addEventListener("click", async (e) => {
  if (!fade || e.target !== document.documentElement) return;
  const { finished } = fade;
  fade.skipTransition();
  fade = null;
  await finished;
  // Not .click(), which SVG icons don't have.
  const { clientX, clientY } = e;
  document.elementFromPoint(clientX, clientY)?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX, clientY }));
});

// iPhones only show the pressed style (:active) on elements with a touch listener.
bar.addEventListener("touchstart", () => {}, { passive: true });

// Stand in with the previous page's header until nav.js fills in the real one.
// inert because none of its buttons are wired up yet.
const header = document.getElementById("header");
const lastHeader = sessionStorage.getItem("lastHeader");
if (header && lastHeader) {
  header.innerHTML = lastHeader;
  header.inert = true;
}

// Called by nav.js right after it fills in the real header.
export const headerReady = () => {
  header.inert = false;
  sessionStorage.setItem("lastHeader", header.innerHTML);
};

// Called by nav.js once the real login check is done.
export const setTabBarSignedIn = (signedIn) => {
  localStorage.setItem("signedIn", signedIn ? "1" : "0");
  if (signedIn === drawnSignedIn) return;
  drawnSignedIn = signedIn;
  draw(signedIn);
};
