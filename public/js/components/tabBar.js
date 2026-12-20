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
};

const tab = ({ label, href, icon, current = false, className = "", badge = "" }) => `
  <a href="${href}" class="tab-bar__item ${className}" ${current ? 'aria-current="page"' : ""}>
    <span class="tab-bar__icon">
      ${icon}
      ${badge}
    </span>
    ${label}
  </a>`;

const bar = document.createElement("nav");
bar.className = "tab-bar";
bar.setAttribute("aria-label", "Quick navigation");

const mark = document.createElement("span");
mark.className = "tab-bar__mark";

// Every tab is one tap away, so the browser fetches those pages early. Links
// the page doesn't show are skipped, which leaves larger screens out.
// The slashes on /shop/ and /seller/ matter: without them the server redirects.
const prefetch = document.createElement("script");
prefetch.type = "speculationrules";
prefetch.textContent = JSON.stringify({
  prefetch: [{ where: { selector_matches: ".tab-bar__item:not(.notification-link)" }, eagerness: "immediate" }],
});

const draw = (signedIn) => {
  bar.innerHTML = [
    tab({
      label: "Home", href: "/", current: path === "/",
      icon: ICONS.home,
    }),
    tab({
      label: "Shop", href: "/shop/", current: isShop,
      icon: ICONS.shop,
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
  bar.querySelector("[aria-current]")?.prepend(mark);
};

// Last known login state, so the first draw is almost always right. It only
// picks which tabs show; logout() clears it along with the rest of localStorage.
let drawnSignedIn = localStorage.getItem("signedIn") === "1";
draw(drawnSignedIn);
document.body.append(bar, prefetch);

const moveMark = (to) => {
  const from = mark.isConnected && mark.getBoundingClientRect().left;
  bar.querySelector("[aria-current]")?.removeAttribute("aria-current");
  if (!to) return mark.remove();
  to.setAttribute("aria-current", "page");
  to.prepend(mark);
  if (from === false || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const distance = from - mark.getBoundingClientRect().left;
  mark.animate({ transform: [`translateX(${distance}px)`, "none"] }, { duration: 200, easing: "ease-out" });
};

// Answer the tap right away instead of when the next page arrives.
let leftFrom;
bar.addEventListener("click", (e) => {
  const item = e.target.closest(".tab-bar__item");
  // Alerts opens a panel on this page. Modified clicks open another tab.
  if (!item || e.defaultPrevented || item.matches(".notification-link") || e.metaKey || e.ctrlKey || e.shiftKey) return;
  if (leftFrom === undefined) leftFrom = bar.querySelector("[aria-current]");
  moveMark(item);
});

// The Back button can bring this page back exactly as it was left.
addEventListener("pageshow", (e) => {
  if (!e.persisted || leftFrom === undefined) return;
  moveMark(leftFrom);
  leftFrom = undefined;
});

// The browser gives every tap during the page fade to <html>. End the fade and
// pass the tap on to whatever is under the finger, so quick taps aren't lost.
let fade;
addEventListener("pagereveal", (e) => {
  fade = e.viewTransition;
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
