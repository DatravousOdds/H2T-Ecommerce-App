const { renderShopPage } = require("./shopPage");

// Use the browser's card templates so the first paint matches the interactive page.
async function renderBrands(template, names, published) {
  const { brandGrids, renderUpcomingBrandCard } = await import("../public/js/core/brandCards.js");
  const { featured, other } = brandGrids(names);
  let html = template
    .replace('id="featuredBrandGrid">', tag => tag + featured)
    .replace('id="allBrandsGrid">', tag => tag + other);
  if (!other) html = html.replace('id="all-brands"', 'id="all-brands" hidden');
  if (published.length) {
    const cards = published.map(brand => `<li>${renderUpcomingBrandCard(brand)}</li>`).join("");
    html = html
      .replace('aria-labelledby="upcomingTitle" hidden', 'aria-labelledby="upcomingTitle"')
      .replace('id="upcomingBrandGrid">', tag => tag + cards);
  }
  return html;
}

async function renderReleases(template, docs, loadArrivals) {
  const { releasesProductTemplate, emptyReleases, calendarReleases, newestNote, listedTag, dayButtons } =
    await import("../public/js/core/releaseCards.js");
  const releases = calendarReleases(docs);
  if (!releases.length) {
    // No dated releases: fill the page with the newest listings, as the shop does.
    const newest = await loadArrivals?.();
    if (newest?.length) {
      return renderShopPage(template, newest, listedTag)
        .replace('id="dayButtons" hidden>', () => 'id="dayButtons">' + dayButtons(newest, "", newest.length === 48))
        .replace(/(id="releaseNote">)[^<]*/, (_, open) => open + newestNote);
    }
  }
  const cards = releases.map(doc =>
    `<div class="pro pro-upcoming">${releasesProductTemplate(doc.data())}</div>`
  ).join("");
  const content = cards || emptyReleases;
  return template
    .replace("<!-- release cards -->", () => content)
    .replace('id="pageResults">', tag => tag + releases.length + (releases.length === 1 ? " result" : " results"));
}

module.exports = { renderBrands, renderReleases };
