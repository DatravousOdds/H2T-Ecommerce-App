const { renderShopPage, productCard } = require("./shopPage");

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

async function renderReleases(template, releases, newest, hasMore) {
  const { arrangeCalendar, isUpcoming, dropCard, dateTag, dayButtons, calendarNote, emptyReleases } =
    await import("../public/js/core/releaseCards.js");
  const items = arrangeCalendar(releases, newest, hasMore, listing => listing);
  if (!items.length) {
    return template
      .replace("<!-- release cards -->", () => emptyReleases)
      .replace('id="pageResults">', tag => tag + "0 results");
  }
  const card = listing => isUpcoming(listing) ? dropCard(listing) : productCard(listing, dateTag(listing));
  return renderShopPage(template, items, card)
    .replace('id="dayButtons" hidden>', () => 'id="dayButtons">' + dayButtons(items, "", hasMore))
    .replace(/(id="releaseNote">)[^<]*/, (_, open) => open + calendarNote(items[0]));
}

module.exports = { renderBrands, renderReleases };
