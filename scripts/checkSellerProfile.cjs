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
    async function open(width, { profile = {}, listings = many, viewer = null, missing = false, fail = false } = {}) {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        page.setDefaultTimeout(8000);
        page.errors = [];
        page.on('pageerror', (error) => page.errors.push(error.message));
        await page.route('**/*', (route) => {
            const url = new URL(route.request().url());
            if (url.origin !== 'http://seller.test') return route.abort();
            const js = (body) => route.fulfill({ contentType: 'text/javascript', body });
            if (url.pathname === '/sellerProfile') return route.fulfill({ contentType: 'text/html', body: html });
            if (url.pathname === '/broken.jpg') return route.fulfill({ status: 404, body: '' });
            if (/^\/(photo-|cover)/.test(url.pathname)) return route.fulfill({ contentType: 'image/svg+xml', body: white });
            if (url.pathname === '/js/api/firebase-client.js') return js(`
                export const db={}, collection=()=>{}, query=()=>{}, where=()=>{};
                export async function getDocs(){ ${fail ? 'throw new Error("offline");' : ''} return {docs:${JSON.stringify(listings)}.map(l=>({id:l.id,data:()=>l}))} }`);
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
        assert.deepEqual(lines, ['Free UPS® Ground shipping', 'Free shipping from seller', 'Free <img src=x onerror=boom()> shipping']);
        assert.equal(await page.getByText('Free shipping on every item').count(), 0);
        await done(page, 'each item shows its own shipping');
    });
    try {
        await Promise.all(cases.map((run) => run()));
    } finally {
        await browser.close();
    }
})().catch((error) => { console.error(error); process.exitCode = 1; });
