// Runs the real listing form with a stand-in Firebase: node scripts/checkSellerForm.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.join(__dirname, '..');
// The page's own script is kept; CDN scripts and analytics are dropped.
const html = fs.readFileSync(path.join(root, 'public/seller/seller.html'), 'utf8')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, tag => tag.includes('pages/seller.js') ? tag : '');

const MENS = '6 6.5 7 7.5 8 8.5 9 9.5 10 10.5 11 11.5 12 13 14 15 16'.split(' ');
const WOMENS = '4 4.5 5 5.5 6 6.5 7 7.5 8 8.5 9 9.5 10 10.5 11 11.5 12'.split(' ');
const KIDS = '10.5 11 11.5 12 12.5 13 13.5 1 1.5 2 2.5 3'.split(' ');
const APPAREL = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL'];
const ACCESSORIES = ['OS', 'S/M', 'L/XL'];
const COLLECTIBLES = ['Trading Cards', 'Vinyl Figures', 'Hype Merch', 'Plushies', 'Enamel Pins', 'Gaming Gear', 'Comic Books', 'Skate Decks'];
const OTHER_BOX = ['12', '9', '4', '1'];
const SNEAKER_BOX = ['14', '10', '6', '2.5'];

// category: [sizes (null = no size box), package length/width/height/weight]
const CATEGORIES = {
    'men-sneakers': [MENS, SNEAKER_BOX],
    'men-apparel': [APPAREL, OTHER_BOX],
    'men-shoes': [MENS, OTHER_BOX],
    'men-hats': [['XS', 'S', 'M', 'L', 'XL', 'XXL'], ['12', '10', '6', '0.5']],
    'men-accessories': [ACCESSORIES, ['8', '6', '2', '0.25']],
    'women-sneakers': [WOMENS, SNEAKER_BOX],
    'women-apparel': [APPAREL, OTHER_BOX],
    'women-shoes': [WOMENS, OTHER_BOX],
    'women-bags': [null, OTHER_BOX],
    'women-accessories': [ACCESSORIES, ['8', '6', '2', '0.25']],
    'unisex-accessories': [ACCESSORIES, ['8', '6', '2', '0.25']],
    'unisex-collectibles': [COLLECTIBLES, ['6', '4', '1', '0.2']],
    'other': [null, OTHER_BOX],
};
const COLORS = ['black', 'white', 'multi', 'blue', 'grey', 'red', 'yellow', 'brown', 'pink', 'purple', 'green', 'orange'];

const FIREBASE = `
    window.saved = [];
    let ids = 0;
    export const app = {}, db = {}, Timestamp = {}, deleteDoc = async () => {}, getStorage = () => ({});
    export const collection = (_, name) => name;
    export const doc = (first, name, id) => name ? { name, id } : { name: first, id: 'listing' + ++ids };
    export const serverTimestamp = () => 'SERVER_TIME';
    export const ref = (_, path) => path;
    export const uploadString = async path => ({ ref: path });
    export const getDownloadURL = async path => 'https://photos.test/' + path;
    export const getDoc = async ({ id }) => ({ id, exists: () => true, data: () => window.existing });
    const save = kind => async (target, data) => { window.saved.push({ kind, ...target, data: JSON.parse(JSON.stringify(data)) }); };
    export const setDoc = save('set'), updateDoc = save('update');`;
const USER = {
    userId: 'seller1', idToken: 'token', firstName: 'Jordan', lastName: 'Lee',
    shipping: { phoneNumber: '5555550123', address: '1 Test St', city: 'Austin', state: 'TX', zipCode: '78701', country: 'US' },
};
const RATE = { carrierCode: 'ups', serviceCode: 'ups_ground', serviceName: 'UPS Ground', shipmentCost: 8.5, otherCost: 0.28 };
const PHOTO = { name: 'shoe.png', mimeType: 'image/png', buffer: fs.readFileSync(path.join(root, 'public/images/default-avatar.svg')) };

(async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(8000);
        const errors = [], rateRequests = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => { window.imageCompression = async file => file; });
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            const js = body => route.fulfill({ contentType: 'text/javascript', body });
            if (url.origin !== 'http://seller.test') return route.abort();
            if (url.pathname === '/seller/') return route.fulfill({ contentType: 'text/html', body: html });
            if (url.pathname === '/js/api/firebase-client.js') return js(FIREBASE);
            if (url.pathname === '/js/auth/auth.js') return js(`export const checkUserStatus = async () => (${JSON.stringify(USER)}), updateCachedUser = () => {};`);
            if (url.pathname === '/seller/promotion') return route.fulfill({ status: 503, json: {} });
            if (url.pathname === '/rates/compare') {
                rateRequests.push(route.request().postDataJSON());
                return route.fulfill({ json: [RATE] });
            }
            const file = path.join(root, 'public', url.pathname);
            if (file.startsWith(path.join(root, 'public') + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({ path: file });
            return route.fulfill({ status: 404, body: '' });
        });

        const open = async (query = '', existing) => {
            await page.addInitScript(data => { window.existing = data; }, existing);
            await page.goto('http://seller.test/seller/' + query);
            // Added by the page's script once the user is known
            await page.locator('#color option[value="orange"]').waitFor({ state: 'attached' });
        };
        const sizeChoices = () => page.locator('#size option').evaluateAll(options => options.map(option => option.value));
        const fill = async ({ category, size, color }) => {
            await page.selectOption('#category', category);
            const chooser = page.waitForEvent('filechooser');
            await page.locator('.image-container:not(.video-container)').first().click();
            await (await chooser).setFiles(PHOTO);
            await page.locator('.image-preview[src^="data:"]').first().waitFor();
            await page.fill('#title', '  Test item  ');
            await page.fill('#brand', 'Nike');
            await page.selectOption('#condition', 'like new');
            await page.fill('#description', 'Worn twice.');
            await page.fill('#price', '120.50');
            if (size) await page.selectOption('#size', size);
            if (color) await page.selectOption('#color', color);
        };
        const savedListing = async () => {
            await page.waitForFunction(() => window.saved.length > 0);
            const [{ kind, name, id, data }, ...rest] = await page.evaluate(() => window.saved);
            assert.deepEqual([kind, name, id, rest.length], ['set', 'listings', data.listingId, 0]);
            assert.match(data.images[0].path, /^listings\/seller1\/listing\d+\/image_0_\d+\.jpg$/);
            assert.deepEqual(data.images, [{ url: 'https://photos.test/' + data.images[0].path, path: data.images[0].path, isPrimary: true, index: 0 }]);
            const { listingId, images, ...fields } = data;
            return fields;
        };
        const listing = fields => ({
            userId: 'seller1', productName: 'Test item', brand: 'Nike', condition: 'like new', description: 'Worn twice.',
            listingPrice: 120.5, status: 'active', listingType: 'standard', createdAt: 'SERVER_TIME', shipping: '', ...fields,
        });

        await open();
        const offered = await page.locator('#category option').evaluateAll(options => options.map(option => option.value).filter(Boolean));
        assert.deepEqual(offered, Object.keys(CATEGORIES), 'every category in the form is covered below');
        assert.deepEqual(await page.locator('#color option').evaluateAll(options => options.filter(option => option.value).map(option => [option.value, option.textContent])),
            COLORS.map(color => [color, color[0].toUpperCase() + color.slice(1)]));
        for (const [category, [sizes, box]] of Object.entries(CATEGORIES)) {
            await page.selectOption('#category', category);
            assert.equal(await page.locator('#sizeInfo').isVisible(), sizes !== null, `${category} size box`);
            if (sizes) {
                assert.deepEqual(await sizeChoices(), sizes, `${category} sizes`);
                assert.equal(await page.locator('label[for="size"]').textContent(), category === 'unisex-collectibles' ? 'Type' : 'Size');
            }
            await fill({ category });
            await page.locator('#prepaid').check();
            await page.click('#postBtn');
            await page.locator('#packageDimensions[open]').waitFor();
            const shown = await page.evaluate(() => ['length', 'width', 'height', 'weight'].map(id => document.getElementById(id).value));
            assert.deepEqual(shown, box, `${category} package`);
            await page.click('#dimensionExitBtn');
        }
        console.log('PASS sizes, colors and package sizes for all 13 categories');

        await open();
        // On a fresh page: once added, the SKU box stays
        assert.equal(await page.locator('#sku').count(), 0);
        await fill({ category: 'men-sneakers', size: '10.5', color: 'black' });
        assert.equal(await page.locator('#sku').count(), 1, 'sneakers ask for a SKU');
        await page.locator('#yourShip').check();
        await page.click('#postBtn');
        assert.deepEqual(await savedListing(), listing({ category: 'sneakers', categoryMeta: 'men', size: '10.5', color: 'black' }));
        console.log('PASS ship it yourself listing');

        await open();
        await fill({ category: 'other' });
        await page.locator('#yourShip').check();
        await page.click('#postBtn');
        assert.deepEqual(await savedListing(), listing({ category: 'other', categoryMeta: 'other', size: '', color: null }));
        console.log('PASS listing with no size or color');

        for (const [category, size, box, packageCode] of [
            ['women-shoes', '8.5', OTHER_BOX, { packageCode: 'package' }],
            ['other', '', OTHER_BOX, {}],
        ]) {
            rateRequests.length = 0;
            await open();
            await fill({ category, size });
            await page.locator('#prepaid').check();
            await page.click('#postBtn');
            await page.click('#packageForm [type="submit"]');
            await page.locator('input[name="carrier-price"]').check();
            const [length, width, height, weight] = box;
            assert.deepEqual(rateRequests, [{
                fromPostalCode: '78701', toState: 'MO', toCountry: 'US', toPostalCode: '64101',
                weight: { value: +weight, units: 'pounds' },
                dimensions: { units: 'inches', length: +length, width: +width, height: +height },
                ...packageCode,
            }]);
            await page.click('#courierConfirmBtn');
            const [meta, kind] = category === 'other' ? ['other', 'other'] : category.split('-');
            assert.deepEqual(await savedListing(), listing({
                category: kind, categoryMeta: meta, size, color: null,
                shipping: {
                    carrierCode: 'ups', serviceCode: 'ups_ground', service_name: 'UPS Ground', estimateRate: 8.78,
                    parcel: { length, width, height, weight, category: kind },
                },
            }));
        }
        console.log('PASS prepaid listings and what is asked of the carriers');

        // The form no longer offers kids' sneakers, but old listings can still be edited.
        await open('?listingId=old1', { userId: 'seller1', productName: 'Old kids pair', category: 'sneakers', categoryMeta: 'kids', size: '1.5', images: [], shipping: '' });
        await page.waitForFunction(() => document.getElementById('title').value === 'Old kids pair');
        assert.deepEqual(await sizeChoices(), KIDS);
        assert.equal(await page.locator('#size').inputValue(), '1.5');
        console.log("PASS old kids' listing still opens with its size");

        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
