import { escapeHtml } from "./escapeHtml.js";
import { pacific, pacificDay } from "./pacificTime.js";

export const isUpcoming = (data, now = Date.now()) =>
  data.listingType === "release" && data.releaseDate?.toDate?.() > now;

// When an item reached shoppers: its release date for a drop, otherwise the day it was listed.
const landedAt = (data) =>
  (data.listingType === "release" ? data.releaseDate : data.createdAt)?.toDate?.();

// Upcoming drops first, soonest at the top, then everything that has landed, newest first.
// `hasMore` means older listings aren't loaded yet, so drops older than the last loaded
// listing wait for their page. A drop with no date is left out: it can't be sold yet.
// `read` gets an item's fields: the browser passes Firestore docs.
export function arrangeCalendar(releases, newest, hasMore, read = doc => doc.data(), now = Date.now()) {
  const items = [...new Map([...releases, ...newest].map(item => [item.id, item])).values()]
    .filter(item => landedAt(read(item)));
  const time = item => landedAt(read(item)).getTime();
  const oldest = hasMore && newest.length ? read(newest.at(-1)).createdAt.toDate().getTime() : 0;
  const upcoming = items.filter(item => isUpcoming(read(item), now));
  const landed = items.filter(item => !isUpcoming(read(item), now) && time(item) >= oldest);
  return [...upcoming.sort((a, b) => time(a) - time(b)), ...landed.sort((a, b) => time(b) - time(a))];
}

const monthDay = (date) => pacific(date, { month: "short", day: "numeric" });

// The calendar day an item belongs to, as "2026-12-22". Empty when it has no usable date.
export const cardDay = (data) => {
  const date = landedAt(data);
  return date ? pacificDay(date) : "";
};

export const dateTag = (data) => cardDay(data) && `
  <div class="release-date-wrapper">
    <i class="fa-regular fa-calendar" aria-hidden="true"></i>
    <div><span class="visually-hidden">${data.listingType === "release" ? "Release date" : "Listed"} </span>${monthDay(landedAt(data))}</div>
  </div>`;

// Days, hours, minutes and seconds left, each at least two digits.
export const countdownParts = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return [Math.floor(s / 86400), Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60, s % 60]
    .map(value => String(value).padStart(2, "0"));
};

export const countdownDigits = (value) => [...value].map(digit => `<i><u>${digit}</u></i>`).join("");

export const longDate = (date) => pacific(date, { weekday: "long", month: "long", day: "numeric" });

// A drop can't be bought yet, so its card has a countdown where the price goes and no link.
export const dropCard = (data, now = Date.now()) => {
  const date = data.releaseDate.toDate();
  const image = data.images?.[0]?.url;
  const units = countdownParts(date - now).map((value, i) =>
    `<span><b>${countdownDigits(value)}</b>${["Days", "Hrs", "Min", "Sec"][i]}</span>`).join("");
  return `
  <div class="pro pro-upcoming">
    <div class="product-image">${dateTag(data)}
      ${/^https:\/\//i.test(image) ? `<img src="${escapeHtml(image)}" class="image-custom" alt="" loading="lazy" />` : ""}
    </div>
    <div class="des">
      <p class="product-name">${escapeHtml(data.productName)}</p>
      <p class="pro-meta drop-label"><span aria-hidden="true">Drops in</span><span class="visually-hidden">Drops ${longDate(date)} at midnight Pacific time</span></p>
      <div class="drop-count" data-drop-at="${date.getTime()}" aria-hidden="true">${units}</div>
    </div>
  </div>`;
};

// Same photo addresses as the product cards, so the browser reuses its copy.
const dayPhotos = (listings) => {
  const photos = listings.map(data => data.images?.[0]?.url).filter(url => /^https:\/\//i.test(url));
  return `<span class="day-photo${photos.length > 1 ? " day-photo-grid" : ""}">${photos.map(url =>
    `<img src="${escapeHtml(url)}" alt="" loading="lazy">`).join("")}</span>`;
};

// One button per day that has items, in the order the items come in.
// `hasMore` means older listings aren't loaded, so the last day's count may be short.
export const dayButtons = (listings, selected = "", hasMore = false) => {
  const days = new Map();
  for (const data of listings) {
    const day = cardDay(data);
    if (day) days.set(day, [...(days.get(day) || []), data]);
  }
  const button = (day, title, note, photos) => `
    <button type="button" data-day="${day}" aria-pressed="${day === selected}">
      ${dayPhotos(photos)}
      <span><b>${title}</b>${note}</span>
    </button>`;
  const lastDay = [...days.keys()].at(-1);
  return button("", "All", "Every day", listings.slice(0, 4)) + [...days].map(([day, items]) => {
    const count = items.length + (hasMore && day === lastDay ? "+" : "");
    const photo = items.find(data => data.images?.[0]?.url);
    const note = isUpcoming(items[0]) ? "Upcoming" : `${count} ${count === "1" ? "item" : "items"}`;
    return button(day, monthDay(landedAt(items[0])), note, photo ? [photo] : []);
  }).join("");
};

// The line under the page title, for a list from arrangeCalendar().
export const calendarNote = (first) => isUpcoming(first)
  ? `Next drop: ${longDate(first.releaseDate.toDate())}`
  : "No upcoming drops yet. Here’s what just landed.";

// Only shown when there are no releases and no listings either.
export const emptyReleases = `
  <div class="chart-empty-state no-results-invite">
    <h3>Between drops</h3>
    <p>Check back for the next release date.</p>
    <a href="/shop/?sort=newest" class="no-results-cta">Shop new arrivals</a>
  </div>`;

// Shown when the listings couldn't be read and the server sent none either.
export const releasesUnavailable = `
  <div class="chart-empty-state no-results-invite">
    <h3>We couldn’t load the calendar</h3>
    <p>Check your connection and try again.</p>
    <a href="/releases" class="no-results-cta">Try again</a>
  </div>`;

// Filters only look through what has loaded, so say so when there is more.
export const noMatchingReleases = (hasMore) => `
  <div class="chart-empty-state no-results-invite">
    <h3>Nothing matches your filters</h3>
    ${hasMore ? "<p>Load More checks older listings too.</p>" : ""}
    <a href="/releases" class="no-results-cta">Reset filters</a>
  </div>
`;
