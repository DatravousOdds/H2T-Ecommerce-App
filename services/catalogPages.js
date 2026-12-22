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

async function renderReleases(template, docs) {
  const { releasesProductTemplate, emptyReleases, isUpcoming, bySoonestFirst } =
    await import("../public/js/core/releaseCards.js");
  const upcoming = docs.filter(isUpcoming).sort(bySoonestFirst);
  const cards = upcoming.map(doc =>
    `<div class="pro pro-upcoming">${releasesProductTemplate(doc.data())}</div>`
  ).join("");
  return template
    .replace("<!-- release cards -->", () => cards || emptyReleases)
    .replace('id="pageResults">', tag => tag + upcoming.length + (upcoming.length === 1 ? " result" : " results"));
}

module.exports = { renderBrands, renderReleases };
