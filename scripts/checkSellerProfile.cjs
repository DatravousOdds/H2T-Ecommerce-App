// Run with node scripts/checkSellerProfile.cjs (add --webkit for Safari's engine; --shots <folder> saves pictures).
// Uses the real page, CSS and JS with made-up sellers. No Firebase reads or writes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/sellerProfile/sellerProfile.html'), 'utf8')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace('</body>', '<script type="module" src="/js/pages/sellerProfile.js"></script></body>');
const shots = process.argv.includes('--shots') && process.argv[process.argv.indexOf('--shots') + 1];

const white = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200"><rect width="900" height="1200" fill="#fff"/></svg>`;
const label = { carrierCode: 'ups_walleted', service_name: 'UPS® Ground', estimateRate: 6.82 };
const listing = (i, extra) => ({ id: `l${i}`, productName: `Tee ${i}`, brand: 'Supreme', listingPrice: 50, size: 'L', shipping: '', images: [{ url: `/photo-${i}.svg` }], ...extra });
const many = Array.from({ length: 14 }, (_, i) => listing(i));
const seller = { username: 'tester', profileImage: '', backgroundImage: '', bio: '', ratings: {}, stats: { followers: 2, following: 0 }, websiteLinks: [], salesCount: 3 };

(async () => {
    const browser = await (process.argv.includes('--webkit') ? webkit : chromium).launch();
    async function open(width, { profile = {}, listings = many, viewer = null, missing = false, fail = false, reviews = { reviews: [], ratingCount: {} } } = {}) {
        // Reduced motion: windowless Chrome stops painting after Back during the site's phone page fade.
        const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
        page.setDefaultTimeout(15000);
        page.errors = [];
        page.reviewRequests = 0;
        page.reviews = reviews;
        page.on('pageerror', (error) => page.errors.push(error.message));
        await page.route('**/*', (route) => {
            const url = new URL(route.request().url());
            if (url.origin !== 'http://seller.test') return route.abort();
            const js = (body) => route.fulfill({ contentType: 'text/javascript', body });
            if (url.pathname === '/shop/product.html') return route.fulfill({ contentType: 'text/html', body: '<h1>Item</h1>' });
            if (url.pathname === '/sellerProfile') return route.fulfill({ contentType: 'text/html', body: html });
            if (url.pathname === '/broken.jpg') return route.fulfill({ status: 404, body: '' });
            if (/^\/slow-/.test(url.pathname)) return setTimeout(() => route.fulfill({ contentType: 'image/svg+xml', body: white }).catch(() => {}), 700);
            if (/^\/(photo-|cover)/.test(url.pathname)) return route.fulfill({ contentType: 'image/svg+xml', body: white });
            if (url.pathname === '/api/sellers/s1/reviews') {
                page.reviewRequests += 1;
                return page.reviews ? route.fulfill({ json: page.reviews }) : route.fulfill({ status: 500, json: {} });
            }
            if (url.pathname === '/js/api/firebase-client.js') return js(`
                export const auth={}, doc=()=>{}, onAuthStateChanged=()=>{}, onSnapshot=()=>{}, db={}, collection=()=>{}, query=()=>{}, where=()=>{};
                export async function getDocs(){ ${fail ? 'throw new Error("offline");' : ''} return {docs:${JSON.stringify(listings)}.map(l=>({id:l.id,data:()=>({...l, createdAt: l.made && {toMillis:()=>l.made}})}))} }`);
            if (url.pathname === '/js/auth/auth.js') return js(`export const checkUserStatus=async()=>(${JSON.stringify(viewer)})`);
            if (url.pathname === '/js/components/cartDrawer.js') return js('export const initCartDrawer=()=>{}');
            if (url.pathname === '/js/services/follow.js') return js('let on=false; export const isFollowing=async()=>on, toggleFollow=async()=>on=!on');
            if (url.pathname === '/js/core/global.js') return js(`
                export const getUserProfile=async()=>(${JSON.stringify(missing ? {} : { ...seller, ...profile })}), renderRatingStars=()=>'', getCountries=()=>{}, getStates=()=>{};`);
            const file = path.join(root, 'public', url.pathname);
            return fs.existsSync(file) && fs.statSync(file).isFile() ? route.fulfill({ path: file }) : route.fulfill({ status: 404, body: '' });
        });
        await page.goto('http://seller.test/sellerProfile?id=s1', { waitUntil: 'load' });
        await page.locator(missing ? '#seller-not-found' : '#seller-listings-grid > :not(.skeleton-item)').first().waitFor();
        await page.waitForTimeout(300);
        return page;
    }
    const done = async (page, name) => {
        if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) });
        assert.deepEqual(page.errors, [], name);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} scrolls sideways`);
        await page.close();
        console.log('PASS', name);
    };
    // WCAG contrast of white text over what is actually painted behind it.
    async function contrast(page, selector) {
        const box = await page.locator(selector).boundingBox();
        await page.addStyleTag({ content: '.seller-hero-content *{color:transparent!important}' });
        const shot = (await page.screenshot({ clip: box })).toString('base64');
        return page.evaluate(async (data) => {
            const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
            const canvas = new OffscreenCanvas(image.width, image.height).getContext('2d');
            canvas.drawImage(image, 0, 0);
            const px = canvas.getImageData(0, 0, image.width, image.height).data;
            const lin = (c) => (c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            let lightest = 0;
            for (let i = 0; i < px.length; i += 4) lightest = Math.max(lightest, 0.2126 * lin(px[i]) + 0.7152 * lin(px[i + 1]) + 0.0722 * lin(px[i + 2]));
            return 1.05 / (lightest + 0.05);
        }, shot);
    }

    const cases = [320, 390, 768, 1024, 1440].map((width) => async () => {
        const bio = 'Rare Supreme and Bape.\n' + 'Long line of bio text. '.repeat(40);
        let page = await open(width, { profile: { backgroundImage: '/cover.svg', bio, username: 'averyveryverylongusername1234' } });
        assert.equal(await page.locator('#seller-hero-photos.is-photo img').count(), 1);
        assert.ok((await page.locator('#seller-bio').textContent()).startsWith('Rare Supreme'));
        const before = (await page.locator('#seller-bio').boundingBox()).height;
        await page.click('#seller-bio-toggle');
        assert.ok((await page.locator('#seller-bio').boundingBox()).height > before);
        await page.click('#seller-bio-toggle');
        await done(page, `long bio and name ${width}`);

        page = await open(width, { profile: { backgroundImage: '/cover.svg', bio: 'Short bio that is here to be read.' } });
        assert.equal(await page.locator('#seller-bio-toggle').isVisible(), false);
        for (const [selector, needed] of [['#seller-username', 3], ['#seller-bio', 4.5], ['.seller-stats', 4.5]]) {
            const got = await contrast(page, selector);
            assert.ok(got >= needed, `${selector} contrast ${got.toFixed(2)} on a white cover at ${width}`);
        }
        await done(page, `white cover is readable ${width}`);

        page = await open(width);
        assert.equal(await page.locator('#seller-hero-photos.is-wall img').count(), 12);
        await done(page, `photo wall ${width}`);
    });
    cases.push(async () => {
        let page = await open(390, { listings: many.slice(0, 5) });
        assert.equal(await page.locator('.is-wall img').count(), 12, 'small shops repeat photos');
        await done(page, 'five listings');
        page = await open(390, { listings: many.slice(0, 3) });
        assert.equal(await page.locator('#seller-hero-photos img').count(), 0);
        await done(page, 'three listings keep the dark header');
        page = await open(390, { profile: { backgroundImage: '/broken.jpg' } });
        assert.equal(await page.locator('#seller-hero-photos img').count(), 0);
        assert.equal(await page.locator('#seller-hero-backdrop').evaluate((el) => el.style.backgroundImage), '');
        await done(page, 'broken cover');
        page = await open(390, { fail: true });
        assert.match(await page.locator('#seller-listings-grid').textContent(), /Couldn't load listings/);
        assert.equal(await page.locator('#follow-btn').isEnabled(), true);
        await done(page, 'listings fail');
        page = await open(390, { missing: true });
        assert.equal(await page.locator('#seller-hero').isVisible(), false);
        assert.equal(await page.locator('#seller-bar').isVisible(), false);
        await done(page, 'missing seller');
    }, async () => {
        let page = await open(1440, { viewer: { userId: 'buyer' } });
        await page.click('#follow-btn');
        await page.locator('#follow-btn.is-following').waitFor();
        assert.equal(await page.locator('#seller-followers-count').textContent(), '3');
        await done(page, 'follow');
        page = await open(390, { viewer: { userId: 's1' } });
        assert.equal(await page.locator('#follow-btn').isVisible(), false);
        assert.equal(await page.locator('#view-offers-link').isVisible(), true);
        await done(page, 'own profile');
        page = await open(390, { listings: [listing(1, { shipping: label }), listing(2), listing(3, { shipping: { service_name: '<img src=x onerror=boom()>' } })] });
        const lines = (await page.locator('.seller-listing-shipping').allTextContents()).map((text) => text.trim());
        assert.deepEqual(lines, ['Free UPS Ground shipping', 'Free shipping from seller', 'Free <img src=x onerror=boom()> shipping']);
        assert.equal(await page.getByText('Free shipping on every item').count(), 0);
        assert.equal(await page.locator('#seller-filters').isVisible(), false, 'tiny shops need no filters');
        await done(page, 'each item shows its own shipping');
    });
    const brandNames = ['Supreme', 'Pokemon', 'Pokémon', 'Off-White', 'off white', '<b>x</b>', 'Other', ''];
    const shop = Array.from({ length: 50 }, (_, i) => listing(i, {
        brand: brandNames[i % 8], productName: i === 7 ? 'Box Logo Café Tee' : `Tee ${i}`, listingPrice: (i * 37) % 101, made: i + 1,
        size: ['XL', '9.5', 'S', '10', 'OS', 'M', '', 'L'][i % 8], images: [{ url: i < 30 ? `/slow-${i}.svg` : `/photo-${i}.svg` }]
    }));
    const tiles = (page) => page.locator('.seller-listing-tile').count();
    const count = (page) => page.locator('#seller-results-count').textContent();
    for (const width of [320, 390, 1440]) cases.push(async () => {
        const page = await open(width, { listings: shop });
        assert.equal(await page.locator('.seller-listing-name').first().textContent(), 'Tee 49', 'newest first');
        assert.equal(await tiles(page), 20);
        assert.equal(await count(page), '50 items');
        const names = (await page.locator('.seller-brand-name').allTextContents());
        assert.deepEqual(names.slice(1).map((n) => n.toLowerCase().replace('é', 'e').replace('-', ' ')).sort(), ['<b>x</b>', 'off white', 'pokemon', 'supreme']);
        assert.deepEqual((await page.locator('#seller-size option').allTextContents()), ['All sizes', 'Size S', 'Size M', 'Size L', 'Size XL', 'Size 9.5', 'Size 10', 'One size']);

        await page.click('[data-brand=pokemon]');
        assert.equal(await count(page), '13 items');
        assert.equal(await page.locator('#seller-show-more').isVisible(), false);
        await page.selectOption('#seller-size', 'S');
        assert.equal(await count(page), '6 items');
        await page.click('[data-brand=""]');
        await page.selectOption('#seller-size', '');
        await page.fill('#seller-search', 'cafe BOX');
        assert.equal(await count(page), '1 item');
        await page.fill('#seller-search', 'zzz');
        await page.click('#seller-clear-filters');
        assert.equal(await count(page), '50 items');

        await page.selectOption('#seller-sort', 'low');
        const prices = (await page.locator('.seller-listing-price').allTextContents()).map((p) => Number(p.slice(1)));
        assert.deepEqual(prices, [...prices].sort((a, b) => a - b));
        await page.selectOption('#seller-sort', '');

        const height = await page.evaluate(() => document.querySelector('main').scrollHeight);
        await page.click('#seller-show-more');
        assert.equal(await page.locator('.button-loader-dots span:visible').count(), 3, 'three dots');
        assert.equal(await page.locator('#seller-show-more').isVisible(), false);
        assert.equal(await page.evaluate(() => document.querySelector('main').scrollHeight), height, 'no jump while loading');
        await page.waitForFunction(() => document.querySelectorAll('.seller-listing-tile').length === 40);
        assert.equal(await page.evaluate(() => document.activeElement === document.querySelectorAll('.seller-listing-tile')[20]), true);
        await page.click('#seller-show-more');
        await page.waitForFunction(() => document.querySelectorAll('.seller-listing-tile').length === 50);
        assert.equal(await page.locator('#seller-show-more').isVisible(), false);
        assert.equal(new Set(await page.locator('.seller-listing-tile').evaluateAll((all) => all.map((a) => a.href))).size, 50);

        // Opening an item and pressing Back returns to the same place.
        await page.locator('.seller-listing-tile').nth(44).scrollIntoViewIfNeeded();
        const before = await page.evaluate(() => scrollY);
        await page.locator('.seller-listing-tile').nth(44).click();
        await page.getByText('Item', { exact: true }).waitFor();
        await page.goBack();
        await page.waitForFunction(() => document.querySelectorAll('.seller-listing-tile:not(.skeleton-item)').length === 50);
        await page.waitForTimeout(300);
        assert.ok(Math.abs(await page.evaluate(() => scrollY) - before) < 5, 'same scroll spot');
        await page.evaluate(() => scrollTo(0, 560));
        await done(page, `filters ${width}`);
    });
    cases.push(async () => {
        const page = await open(390, { listings: shop });
        await page.click('#seller-show-more');
        await page.click('[data-brand=supreme]');
        await page.waitForTimeout(1000);
        assert.equal(await tiles(page), 7, 'a late Show more is ignored');
        assert.equal(await page.locator('.button-loading-dots').count(), 0);
        await done(page, 'filter while loading');
    });
    for (const width of [320, 390, 768, 1440]) cases.push(async () => {
        const live = 'https://www.hexxo.store/sellerProfile?id=s1';
        const page = await open(width, { profile: { username: 'averyveryverylongusername1234' } });
        // Stands in for the clipboard, so the check never touches the real one.
        await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.copied = text; } } }));
        const menu = page.locator('#seller-share');
        const message = page.locator('#seller-share-message');
        // By keyboard: Safari doesn't focus a clicked button, so focus has nowhere to return to.
        await page.press('#seller-share-btn', 'Enter');
        assert.equal(await page.locator('#seller-share-count').textContent(), '14 listings on Hexxo');
        assert.match(await page.locator('#seller-share-image').getAttribute('src'), /photo-0/);
        const facebook = new URL(await page.locator('#share-facebook').getAttribute('href'));
        assert.equal(facebook.searchParams.get('u'), live);
        const x = new URL(await page.locator('#share-x').getAttribute('href'));
        assert.equal(x.searchParams.get('url'), live);
        assert.equal(x.searchParams.get('text'), "averyveryverylongusername1234's shop on Hexxo");

        await page.click('#share-copy');
        assert.equal(await message.textContent(), 'Link copied');
        assert.equal(await page.evaluate(() => window.copied), live);
        await page.evaluate(() => { window.copied = ''; });
        const [opened] = await Promise.all([page.waitForEvent('popup'), page.click('#share-instagram')]);
        await opened.close();
        assert.equal(await page.evaluate(() => window.copied), live, 'Instagram copies the link first');
        assert.match(await message.textContent(), /Paste it/);
        await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }));
        await page.click('#share-copy');
        assert.ok((await message.textContent()).includes(live), 'a failed copy shows the link');
        if (shots) await page.screenshot({ path: path.join(shots, `share message ${width}.png`) });

        await page.keyboard.press('Escape');
        assert.equal(await menu.isVisible(), false);
        assert.equal(await page.evaluate(() => document.activeElement.id), 'seller-share-btn');
        await page.click('#seller-share-btn');
        assert.equal(await message.textContent(), '');
        await page.click('.seller-share-card');
        assert.equal(await menu.isVisible(), true, 'a tap inside keeps it open');
        await page.mouse.click(5, 5);
        assert.equal(await menu.isVisible(), false, 'a tap outside closes it');
        await page.click('#seller-share-btn');
        await page.click('#seller-share-close');
        assert.equal(await menu.isVisible(), false);
        await page.click('#seller-share-btn');
        await done(page, `share ${width}`);
    });
    const written = [5, 3, 5, 4].map((rating, i) => ({ username: `buyer${i}`, profileImage: '', rating, comment: i ? 'Looks exactly like the photos. '.repeat(4) : '<img src=x onerror=boom()>', createdAt: 1797000000000 - i * 864e5 }));
    for (const width of [320, 390, 768, 1024, 1440]) cases.push(async () => {
        const page = await open(width, { viewer: { userId: 'buyer' }, listings: shop, profile: { username: 'averyveryverylongusername1234', ratings: { metrics: { totalRatings: 6, averageRating: 4.5 }, ratingCount: { 5: 4, 4: 1, 3: 1 } }, stats: { rating: 4.5, followers: 2 } }, reviews: { reviews: written, ratingCount: { 5: 2, 4: 1, 3: 1 } } });
        const side = page.locator('.seller-bar-side');
        assert.equal(page.reviewRequests, 0, 'reviews load only when opened');
        assert.equal(await side.isVisible(), false);

        // Deep in the shop: the bar sticks under the site header with Follow in it.
        await page.evaluate(() => scrollTo({ top: 1800, behavior: 'instant' }));
        await page.locator('.seller-bar.is-stuck').waitFor();
        assert.equal(Math.round((await page.locator('#seller-bar').boundingBox()).y), width <= 768 ? 64 : 80);
        await side.locator('.follow-btn').click();
        await page.locator('#follow-btn.is-following').waitFor({ state: 'attached' });
        assert.equal(await page.locator('.follow-btn.is-following').count(), 2, 'both buttons agree');
        assert.equal(await page.locator('#seller-followers-count').textContent(), '3');
        if (shots) await page.screenshot({ path: path.join(shots, `bar ${width}.png`) });

        await page.click('#seller-tab-reviews');
        await page.locator('.buyer-review').first().waitFor();
        assert.equal(await page.locator('#seller-listings-section').isVisible(), false);
        assert.equal(await page.locator('.buyer-review').count(), 3);
        assert.equal(await page.locator('.buyer-review p').first().textContent(), '<img src=x onerror=boom()>');
        assert.equal(await page.textContent('#total-ratings'), '6 ratings');
        assert.ok((await page.locator('.review-wrapper').boundingBox()).y >= (width <= 768 ? 124 : 140), 'starts at the top of the reviews');
        await page.click('#buyer-review-toggle');
        assert.equal(await page.locator('.buyer-review').count(), 4);
        await page.selectOption('#buyer-review-sort', 'lowest');
        assert.equal(await page.locator('.buyer-review strong').first().textContent(), 'buyer1');

        await page.press('#seller-tab-reviews', 'ArrowLeft');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'seller-tab-shop');
        assert.equal(await page.locator('#review-content').isVisible(), false);
        await page.press('#seller-tab-shop', 'ArrowRight');
        assert.equal(page.reviewRequests, 1);
        await done(page, `reviews ${width}`);
    });
    cases.push(async () => {
        let page = await open(390);
        await page.click('#seller-tab-reviews');
        await page.getByText('No reviews yet.').waitFor();
        await done(page, 'no reviews');
        page = await open(390, { reviews: null, viewer: { userId: 's1' } });
        assert.equal(await page.locator('.follow-btn:visible').count(), 0);
        await page.click('#seller-tab-reviews');
        await page.locator('#buyer-review-retry').waitFor();
        page.reviews = { reviews: written, ratingCount: { 5: 2, 4: 1, 3: 1 } };
        await page.click('#buyer-review-retry');
        await page.locator('.buyer-review').first().waitFor();
        assert.equal(await page.locator('#buyer-review-error').isVisible(), false);
        await done(page, 'reviews retry');
    });
    try {
        // Four at a time: more than that and pages time out on a busy computer.
        await Promise.all([1, 2, 3, 4].map(async () => { while (cases.length) await cases.shift()(); }));
    } finally {
        await browser.close();
    }
})().catch((error) => { console.error(error); process.exitCode = 1; });
