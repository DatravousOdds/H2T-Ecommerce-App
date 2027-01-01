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
const SHOE_BOX = ['14', '10', '6', '3'];
const APPAREL_BOX = ['14', '12', '4', '1.5'];
const BAG_BOX = ['14', '12', '6', '3'];

// category: [sizes (null = no size box), package length/width/height/weight]
const CATEGORIES = {
    'men-sneakers': [MENS, SNEAKER_BOX],
    'men-apparel': [APPAREL, APPAREL_BOX],
    'men-shoes': [MENS, SHOE_BOX],
    'men-hats': [['XS', 'S', 'M', 'L', 'XL', 'XXL'], ['12', '10', '6', '0.5']],
    'men-accessories': [ACCESSORIES, ['8', '6', '2', '0.25']],
    'women-sneakers': [WOMENS, SNEAKER_BOX],
    'women-apparel': [APPAREL, APPAREL_BOX],
    'women-shoes': [WOMENS, SHOE_BOX],
    'women-bags': [null, BAG_BOX],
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
    export const query = (name, filter) => ({ name, filter }), where = (...filter) => filter;
    export const getDocs = async ({ name, filter }) => {
        if (name !== 'listings' || filter.join() !== 'userId,==,seller1') throw new Error('wrong listings');
        if (window.pastFails) throw new Error('offline');
        return { docs: (window.past || []).map(([brand, time]) => ({ data: () => ({ brand, createdAt: time && { toMillis: () => time } }) })) };
    };
    const save = kind => async (target, data) => { if (window.saveFails) throw new Error('offline'); window.saved.push({ kind, ...target, data: JSON.parse(JSON.stringify(data)) }); };
    export const runTransaction = async (_, callback) => {
        const writes = [];
        await callback({get: getDoc, update: (...args) => writes.push(args)});
        for (const args of writes) await updateDoc(...args);
    };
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
        const errors = [], rateRequests = [], converterRequests = [];
        let converter = 'works';
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => { window.imageCompression = async file => file; });
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            const js = body => route.fulfill({ contentType: 'text/javascript', body });
            if (url.pathname.startsWith('/npm/heic-to@')) {
                converterRequests.push(url.search);
                if (converter === 'hangs') return;
                if (converter === 'fails') return route.abort();
            }
            if (url.pathname.startsWith('/npm/heic-to@')) return route.fulfill({ contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: 'export const heicTo = options => window.heicTo(options);' });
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
            quantity: 1, listingPrice: 120.5, status: 'active', listingType: 'standard', createdAt: 'SERVER_TIME', shipping: '', ...fields,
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
        assert.equal(await page.locator('#sku').isVisible(), true, 'sneakers ask for a style code');
        await page.fill('#quantity', '3');
        await page.locator('#yourShip').check();
        await page.click('#postBtn');
        assert.deepEqual(await savedListing(), listing({ quantity: 3, category: 'sneakers', categoryMeta: 'men', size: '10.5', color: 'black' }));
        console.log('PASS ship it yourself listing');

        await open();
        await fill({ category: 'other' });
        await page.locator('#yourShip').check();
        await page.click('#postBtn');
        assert.deepEqual(await savedListing(), listing({ category: 'other', categoryMeta: 'other', size: '', color: null }));
        console.log('PASS listing with no size or color');

        // Brands typed on past listings come back, newest first and once each
        const brandChoices = () => page.locator('#brandOptions li').allTextContents();
        const typedBrand = page.locator('#brand');
        await page.addInitScript(() => { window.past = [['corteiz', 1], ['Hellstar', 2], ['Corteiz ', 3], ['nike', 4], ['', 5], [undefined, 6], ['Undated']]; });
        await open();
        await typedBrand.click();
        assert.deepEqual((await brandChoices()).slice(0, 5), ["Brands you've used", 'Corteiz', 'Hellstar', 'Undated', 'Streetwear']);
        await typedBrand.fill('CORTEIZ');
        assert.deepEqual(await brandChoices(), ["Brands you've used", 'Corteiz'], 'a remembered brand is not offered as new');
        await fill({ category: 'other' });
        await typedBrand.fill('<b>Denim Tears</b>');
        assert.deepEqual(await brandChoices(), ['Add “<b>Denim Tears</b>”']);
        await page.click('#brandOptions li');
        assert.equal(await typedBrand.inputValue(), '<b>Denim Tears</b>');
        assert.equal(await page.locator('#brandOptions').isVisible(), false, 'picking closes the list');
        await page.locator('#yourShip').check();
        await page.click('#draftBtn');
        await page.locator('#draftModal[open]').waitFor();
        await page.click('#draftModal button');
        await typedBrand.click();
        assert.deepEqual((await brandChoices()).slice(0, 3), ["Brands you've used", '<b>Denim Tears</b>', 'Corteiz'], 'remembered without a reload');
        await page.addInitScript(() => { window.pastFails = true; });
        await open();
        await typedBrand.click();
        assert.equal((await brandChoices())[0], 'Streetwear', 'the usual brands still show when loading fails');
        await page.addInitScript(() => { window.past = []; window.pastFails = false; });
        console.log('PASS brands from past listings are remembered');

        const quantityText = async () => [await page.locator('label[for="quantity"]').textContent(), await page.locator('#quantity-help').textContent()];
        for (const [quantity, label, help] of [[2, 'How many are you selling?', /^Only count items/], [0, 'How many do you have now?', /^Leave it at 0/]]) {
            await open('?listingId=old5', { userId: 'seller1', productName: 'Tee', category: 'apparel', categoryMeta: 'men', images: [], shipping: '', quantity });
            await page.waitForFunction(() => document.getElementById('title').value === 'Tee');
            const [shownLabel, shownHelp] = await quantityText();
            assert.equal(shownLabel, label);
            assert.match(shownHelp, help);
            const note = page.locator('#quantity-help');
            assert.equal(await note.isVisible(), false);
            // Smooth scrolling would slide the button out from under the mouse
            await page.addStyleTag({ content: 'html { scroll-behavior: auto !important; }' });
            await page.hover('.note-btn');
            assert.equal(await note.isVisible(), true, 'hovering shows the note');
            await note.hover();
            await page.waitForTimeout(300);
            assert.equal(await note.isVisible(), true, 'it stays while the mouse is on it');
            await page.hover('#quantity');
            await note.waitFor({ state: 'hidden' });
            await page.locator('.note-btn').dispatchEvent('click');
            assert.equal(await note.isVisible(), true, 'a tap opens it without hovering');
            await page.keyboard.press('Escape');
            await page.click('.note-btn');
            assert.equal(await note.isVisible(), true, 'clicking while hovering keeps it open');
            const [noteBox, labelBox] = [await note.boundingBox(), await page.locator('label[for="quantity"]').boundingBox()];
            assert.ok(noteBox.y + noteBox.height <= labelBox.y && labelBox.y - noteBox.y - noteBox.height < 20, 'the note sits just above its label');
            await page.keyboard.press('Escape');
            assert.equal(await note.isVisible(), false);
        }
        console.log('PASS quantity wording for new and sold-out listings');

        for (const [category, size, box, packageCode] of [
            ['women-shoes', '8.5', SHOE_BOX, { packageCode: 'package' }],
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

        await open();
        await page.selectOption('#category', 'men-sneakers');
        const MB = 1024 * 1024;
        // Built in the page because Android can hand over a file with no type, which setFiles would fill in.
        const pick = async (box, files) => {
            const chooser = page.waitForEvent('filechooser');
            await page.locator(box).first().click();
            await (await chooser).element().evaluate((input, files) => {
                const picked = new DataTransfer();
                for (const [name, type, size = 10] of files) picked.items.add(new File([new Uint8Array(size)], name, { type }));
                input.files = picked.files;
                input.dispatchEvent(new Event('change', { bubbles: true }));
            }, files);
        };
        const pickPhotos = files => pick('.image-container:not(.video-container)', files);
        const added = page.locator('.image-container:not(.video-container) .image-preview[src^="data:"]');
        const slots = await page.locator('.image-container:not(.video-container)').count();
        for (const [files, message] of [
            [[['c.gif', 'image/gif']], 'Invalid file type: image/gif is not a valid type. Use JPG, PNG, WebP, or HEIC.'],
            [[['d.xyz', '']], 'Invalid file type: unknown is not a valid type. Use JPG, PNG, WebP, or HEIC.'],
            [[['big.jpg', 'image/jpeg', 10 * MB]], '"big.jpg" is too large.'],
            [[['ok.jpg', 'image/jpeg'], ['big.jpg', 'image/jpeg', 10 * MB], ['e.gif', 'image/gif']], 'Invalid file type: image/gif is not a valid type. Use JPG, PNG, WebP, or HEIC.'],
            [Array(slots + 1).fill(['ok.jpg', 'image/jpeg']), `You selected ${slots + 1} photos, but only ${slots} slots left.`],
        ]) {
            await pickPhotos(files);
            assert.equal(await page.locator('#errorText').textContent(), message);
        }
        await page.evaluate(() => {
            window.shrunk = [];
            window.imageCompression = async (file, options) => {
                window.shrunk.push([file.name, file.type, options]);
                if (file.name === 'fails.png') throw new Error('cannot shrink');
                return new Blob(['small'], { type: 'image/jpeg' });
            };
        });
        await pickPhotos([['just-fits.jpg', 'image/jpeg', 10 * MB - 1], ['fails.png', 'image/png', 3], ['no-type.webp', '']]);
        await added.nth(2).waitFor();
        assert.equal(await page.locator('#errorText').textContent(), '', 'a good pick clears the message');
        const small = 'data:image/jpeg;base64,' + Buffer.from('small').toString('base64');
        assert.deepEqual(await added.evaluateAll(images => images.map(image => image.getAttribute('src'))), [small, 'data:image/png;base64,AAAA', small]);
        const options = { maxSizeMB: 1, maxWidthOrHeight: 1920, initialQuality: 1, useWebWorker: true };
        assert.deepEqual(await page.evaluate(() => window.shrunk), [['just-fits.jpg', 'image/jpeg', options], ['fails.png', 'image/png', options], ['no-type.webp', 'image/webp', options]]);
        console.log('PASS photos refused, shrunk, or kept as they are when shrinking fails');

        // Chromium can't open HEIC, so this goes through the (stand-in) converter.
        await open();
        await fill({ category: 'men-sneakers' });
        await page.locator('#yourShip').check();
        const box = page.locator('.image-container:not(.video-container)');
        await box.nth(0).locator('.remove-image-btn').click();
        await page.evaluate(() => {
            window.converting = [];
            window.heicTo = ({ blob, type }) => new Promise((resolve, reject) => window.converting.push({
                name: blob.name, type, reject,
                finish: async () => resolve(await createImageBitmap(new ImageData(4000, 2000))),
            }));
        });
        await pickPhotos([['a.heic', 'image/heic'], ['b.HEIF', '']]);
        await page.waitForFunction(() => window.converting.length === 1);
        assert.deepEqual(await page.evaluate(() => window.converting.map(({ name, type }) => [name, type])), [['a.heic', 'bitmap']], 'one at a time');
        for (const button of ['#postBtn', '#draftBtn']) {
            await page.evaluate(() => { document.getElementById('errorText').textContent = ''; });
            await page.click(button);
            assert.equal(await page.locator('#errorText').textContent(), 'Your photos are still loading. Try again in a moment.');
        }
        await pickPhotos([['third.jpg', 'image/jpeg']]);
        await box.nth(2).locator('.image-preview[src^="data:"]').waitFor();
        await box.nth(2).dragTo(box.nth(0));
        assert.equal(await added.count(), 1);
        assert.equal(await box.nth(0).locator('.image-preview').getAttribute('src'), '', "a photo can't be dropped on one still loading");
        await page.evaluate(() => window.converting[0].reject(new Error('damaged')));
        await page.waitForFunction(() => window.converting.length === 2);
        assert.equal(await page.locator('#errorText').textContent(), 'We couldn\'t open "a.heic". Try again, or save it as a JPG first.');
        await page.evaluate(() => window.converting[1].finish());
        await box.nth(1).locator('.image-preview[src^="data:image/jpeg"]').waitFor();
        assert.deepEqual(await box.nth(1).locator('.image-preview').evaluate(async image => { await image.decode(); return [image.naturalWidth, image.naturalHeight]; }), [1920, 960]);
        const loading = page.locator('.image-container[aria-busy="true"]');
        assert.equal(await loading.count(), 0);
        await page.click('#postBtn');
        await page.waitForFunction(() => window.saved.length > 0);
        assert.equal(await page.evaluate(() => window.saved[0].data.images.length), 2);
        console.log('PASS HEIC photos become JPEGs, and nothing posts while they load');

        const errorText = page.locator('#errorText');
        const cantOpen = name => `We couldn't open "${name}". Try again, or save it as a JPG first.`;
        await page.clock.install();
        await open();
        await page.selectOption('#category', 'men-sneakers');
        await page.evaluate(() => {
            window.heicTo = () => createImageBitmap(new ImageData(4, 2));
            // What a cloud file that went offline does
            const read = FileReader.prototype.readAsDataURL;
            FileReader.prototype.readAsDataURL = function (file) {
                if (file.name === 'gone.jpg') return void this.onerror();
                read.call(this, file);
            };
        });
        const settled = () => page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'));
        await pickPhotos([['gone.jpg', 'image/jpeg']]);
        await settled();
        assert.equal(await errorText.textContent(), cantOpen('gone.jpg'));

        converterRequests.length = 0;
        converter = 'fails';
        await pickPhotos([['a.heic', 'image/heic'], ['b.heic', 'image/heic']]);
        await settled();
        assert.equal(await errorText.textContent(), cantOpen('b.heic'));
        assert.deepEqual(converterRequests, [''], 'photos picked together share one failed download');

        converter = 'hangs';
        await pickPhotos([['a.heic', 'image/heic']]);
        while (converterRequests.length < 2) await new Promise(resolve => setTimeout(resolve, 20));
        assert.equal(await loading.count(), 1);
        await page.clock.fastForward(31_000);
        await settled();
        assert.equal(await errorText.textContent(), cantOpen('a.heic'));

        converter = 'works';
        await pickPhotos([['a.heic', 'image/heic']]);
        await added.first().waitFor();
        assert.deepEqual(converterRequests, ['', '?retry=1', '?retry=2']);
        console.log('PASS a photo that fails, or a converter that stalls, never blocks the form');

        // Apparel has 6 boxes, sneakers 9, bags 7
        const eight = Array.from({ length: 8 }, (_, index) => ({ url: `https://photos.test/old${index}.jpg`, path: `old${index}.jpg`, isPrimary: index === 0, index }));
        const savedPaths = async () => {
            await page.waitForFunction(() => window.saved.length > 0);
            return page.evaluate(() => window.saved[0].data.images.map(image => image.path));
        };
        const boxLabels = () => box.locator('span').allTextContents();
        for (const button of ['#postBtn', '#draftBtn']) {
            await open('?listingId=old2', { userId: 'seller1', productName: 'Tee', brand: 'Nike', condition: 'like new', description: 'Worn.', listingPrice: 40, category: 'apparel', categoryMeta: 'men', size: 'M', images: eight, shipping: '' });
            await page.waitForFunction(() => document.getElementById('title').value === 'Tee');
            assert.equal(await box.count(), 8);
            if (button === '#draftBtn') for (const category of ['women-bags', 'men-sneakers', 'men-apparel']) await page.selectOption('#category', category);
            await page.click(button);
            assert.deepEqual(await savedPaths(), eight.map(image => image.path), button);
        }

        // Swapping a photo for a new one uploads the new one
        const newPath = /^listings\/seller1\/\w+\/image_\d_\d+\.jpg$/;
        await open('?listingId=old2', { userId: 'seller1', productName: 'Tee', brand: 'Nike', condition: 'like new', description: 'Worn.', listingPrice: 40, category: 'apparel', categoryMeta: 'men', size: 'M', images: eight, shipping: '' });
        await page.waitForFunction(() => document.getElementById('title').value === 'Tee');
        await box.nth(7).locator('.remove-image-btn').click();
        await pickPhotos([['new.jpg', 'image/jpeg', 3]]);
        await added.first().waitFor();
        await page.click('#postBtn');
        const swapped = await savedPaths();
        assert.deepEqual(swapped.slice(0, 7), eight.slice(0, 7).map(image => image.path));
        assert.match(swapped[7], newPath);

        // Sellers of an authenticated item pick the category after their photos load
        await open('?authRequestId=auth1', { userId: 'seller1', status: 'approved', productDetails: { category: 'Apparel', details: { Brand: 'Nike' } }, images: eight });
        await page.waitForFunction(() => document.querySelector('.image-preview[src^="https://photos.test/"]'));
        await page.selectOption('#category', 'men-apparel');
        assert.deepEqual(await box.locator('.image-preview[src^="https:"]').evaluateAll(images => images.map(image => image.dataset.storagePath)), eight.map(image => image.path));
        await page.fill('#title', 'Tee');
        await page.selectOption('#condition', 'like new');
        await page.fill('#description', 'Worn.');
        await page.fill('#price', '40');
        await page.click('#draftBtn');
        assert.equal((await savedPaths()).length, 8);

        // The next item starts on a fresh page, not as an edit of this one
        for (const query of ['?authRequestId=auth1', '?listingId=old2']) {
            if (query === '?listingId=old2') {
                await open(query, { userId: 'seller1', productName: 'Tee', brand: 'Nike', condition: 'like new', description: 'Worn.', listingPrice: 40, category: 'apparel', categoryMeta: 'men', images: eight, shipping: '' });
                await page.waitForFunction(() => document.getElementById('title').value === 'Tee');
                await page.click('#draftBtn');
            }
            await page.locator('#draftModal[open]').waitFor();
            await page.click('#draftModal button');
            await page.waitForURL('http://seller.test/seller/');
            await page.locator('#color option[value="orange"]').waitFor({ state: 'attached' });
        }
        await fill({ category: 'men-sneakers' });
        await page.locator('#yourShip').check();
        await page.click('#draftBtn');
        await page.waitForFunction(() => window.saved.length > 0);
        assert.equal(await page.evaluate(() => window.saved[0].kind), 'set', 'saved as a new listing');

        await open();
        await page.selectOption('#category', 'men-apparel');
        const apparelLabels = await boxLabels();
        await page.selectOption('#category', 'men-sneakers');
        await page.evaluate(() => { window.imageCompression = file => new Promise(resolve => { window.finishPhoto = () => resolve(file); }); });
        await pickPhotos([['slow.jpg', 'image/jpeg', 3]]);
        await loading.waitFor();
        await page.selectOption('#category', 'men-apparel');
        assert.deepEqual(await boxLabels(), apparelLabels, 'boxes ask for the new category, with none left over');
        await page.evaluate(() => window.finishPhoto());
        await added.first().waitFor();
        assert.equal(await loading.count(), 0);
        await box.nth(0).locator('.remove-image-btn').click();
        assert.equal(await added.count(), 0);
        console.log('PASS editing or changing the category keeps every photo');

        const prepaid = { carrierCode: 'ups', serviceCode: 'ups_ground', service_name: 'UPS Ground', estimateRate: 8.78, parcel: { length: '14', width: '10', height: '6', weight: '2.5', category: 'sneakers' } };
        const openPrepaid = async (shipping = prepaid, status = 'active') => {
            await open('?listingId=old3', { userId: 'seller1', productName: 'Pair', brand: 'Nike', condition: 'like new', description: 'Worn.', listingPrice: 40, category: 'sneakers', categoryMeta: 'men', size: '10', images: eight.slice(0, 1), shipping, status });
            await page.waitForFunction(() => document.getElementById('title').value === 'Pair');
        };
        const savedShipping = async () => {
            await page.waitForFunction(() => window.saved.length > 0);
            return page.evaluate(() => window.saved[0].data.shipping);
        };
        const kept = page.locator('#keptShipping');
        for (const button of ['#postBtn', '#draftBtn']) {
            await openPrepaid();
            assert.equal(await page.locator('#prepaid').isChecked(), true);
            assert.match(await kept.textContent(), /Keeping UPS Ground, \$8\.78\./);
            await page.selectOption('#category', 'women-sneakers');
            await page.click(button);
            assert.deepEqual(await savedShipping(), prepaid, button);

            await openPrepaid();
            await page.locator('#yourShip').check();
            await page.click(button);
            assert.equal(await savedShipping(), button === '#draftBtn' ? 'own-shipping' : '', button);
        }
        for (const change of [() => page.click('#changeShippingBtn'), () => page.selectOption('#category', 'men-hats')]) {
            await openPrepaid();
            await change();
            assert.match(await kept.textContent(), /You'll pick a carrier when you press Update\./);
            assert.equal(await page.locator('#changeShippingBtn').isVisible(), false);
            await page.click('#postBtn');
            await page.locator('#packageDimensions[open]').waitFor();
            assert.equal(await page.evaluate(() => window.saved.length), 0);
        }
        // A save that fails must not lose the carrier, or say it is kept when it isn't
        let alerts = 0;
        const accept = dialog => { alerts++; return dialog.accept(); };
        page.on('dialog', accept);
        for (const button of ['#postBtn', '#draftBtn']) {
            await openPrepaid();
            await page.evaluate(() => { window.saveFails = true; });
            await page.locator('#yourShip').check();
            alerts = 0;
            await page.click(button);
            while (!alerts) await new Promise(resolve => setTimeout(resolve, 20));
            await page.evaluate(() => { window.saveFails = false; });
            await page.locator('#prepaid').check();
            assert.match(await kept.textContent(), /Keeping UPS Ground/);
            await page.click(button);
            assert.deepEqual(await savedShipping(), prepaid, `${button} after a failed save`);
        }
        await openPrepaid();
        await page.selectOption('#category', 'men-hats');
        await page.evaluate(() => { window.saveFails = true; });
        await page.click('#postBtn');
        await page.click('#packageForm [type="submit"]');
        await page.locator('input[name="carrier-price"]').check();
        alerts = 0;
        await page.click('#courierConfirmBtn');
        while (!alerts) await new Promise(resolve => setTimeout(resolve, 20));
        assert.match(await kept.textContent(), /Keeping UPS Ground, \$8\.78\./, 'the carrier just picked is kept for the retry');
        await page.evaluate(() => { window.saveFails = false; });
        await page.click('#postBtn');
        assert.equal((await savedShipping()).parcel.category, 'hats');
        page.off('dialog', accept);

        await openPrepaid({ courier: 'UPS' });
        assert.equal(await page.locator('#prepaid').isChecked(), true);
        await page.click('#postBtn');
        await page.locator('#packageDimensions[open]').waitFor();
        await openPrepaid('');
        assert.equal(await page.locator('#yourShip').isChecked(), true);
        assert.equal(await kept.isVisible(), false);
        await open();
        assert.equal(await kept.isVisible(), false);
        console.log('PASS editing keeps the saved carrier and price unless the seller changes them');

        const chosen = () => page.locator('input[name="shipping-method"]').evaluateAll(radios => radios.filter(radio => radio.checked).map(radio => radio.id));
        for (const [id, choice] of [['prepaid', 'prepaid'], ['yourShip', 'own-shipping']]) {
            await open();
            await fill({ category: 'men-sneakers' });
            await page.locator('#' + id).check();
            await page.click('#draftBtn');
            assert.equal(await savedShipping(), choice);

            await openPrepaid(choice, 'draft');
            assert.deepEqual(await chosen(), [id], 'a draft reopens with the same choice');
            assert.equal(await page.locator('.shipping-btn-container.selected input').getAttribute('id'), id);
            assert.equal(await kept.isVisible(), id === 'prepaid');
            await page.click('#postBtn');
            if (id === 'yourShip') {
                assert.equal(await savedShipping(), '', 'the word is only for drafts');
                continue;
            }
            await page.click('#packageForm [type="submit"]');
            await page.locator('input[name="carrier-price"]').check();
            await page.click('#courierConfirmBtn');
            assert.equal((await savedShipping()).carrierCode, 'ups');
        }
        await openPrepaid();
        await page.click('#changeShippingBtn');
        await page.click('#draftBtn');
        assert.equal(await savedShipping(), 'prepaid', 'Change is remembered, so the draft asks for a carrier');

        await openPrepaid('', 'draft');
        assert.deepEqual(await chosen(), [], 'an older draft with no choice on record');
        assert.equal(await page.locator('.shipping-btn-container.selected').count(), 0);
        await page.click('#postBtn');
        assert.equal(await page.locator('#error-shipping').textContent(), 'Please select your choice of shipping');
        await page.locator('#yourShip').check();
        assert.equal(await page.locator('#error-shipping').textContent(), '');

        // A carrier picked for a post that failed is kept in the draft. After that, the
        // carrier popup's own ticked option must not count as a shipping choice.
        await open();
        await fill({ category: 'men-sneakers' });
        const pickCarrier = async () => {
            await page.click('#postBtn');
            await page.click('#packageForm [type="submit"]');
            await page.locator('input[name="carrier-price"]').check();
            await page.click('#courierConfirmBtn');
        };
        await page.evaluate(() => { window.saveFails = true; });
        const failed = page.waitForEvent('dialog').then(dialog => dialog.accept());
        await pickCarrier();
        await failed;
        await page.evaluate(() => { window.saveFails = false; });
        await page.click('#draftBtn');
        assert.equal((await savedShipping()).carrierCode, 'ups');

        for (const button of ['#draftBtn', '#postBtn']) {
            await open();
            await fill({ category: 'men-sneakers' });
            await pickCarrier();
            await page.click('#listingAnotherItem');
            await fill({ category: 'men-sneakers' });
            await page.click(button);
            assert.equal(await page.locator('#error-shipping').textContent(), 'Please select your choice of shipping', button);
        }
        console.log('PASS drafts remember the shipping choice');

        const styleCode = page.locator('#sku');
        const saved = async () => {
            await page.waitForFunction(() => window.saved.length > 0);
            return page.evaluate(() => window.saved[0].data);
        };
        await open();
        await fill({ category: 'men-sneakers', size: '10' });
        await styleCode.fill('  DD1391-100 ');
        await page.locator('#yourShip').check();
        await page.click('#draftBtn');
        assert.equal((await saved()).styleCode, 'DD1391-100');
        assert.equal(await styleCode.inputValue(), '', 'the next item starts empty');

        await open();
        await fill({ category: 'men-sneakers', size: '10' });
        await styleCode.fill('DD1391-100');
        await page.selectOption('#category', 'women-bags');
        assert.equal(await styleCode.isVisible(), false);
        await page.selectOption('#category', 'women-shoes');
        assert.equal(await styleCode.inputValue(), 'DD1391-100', 'typed code survives a wrong turn');
        await page.selectOption('#category', 'women-bags');
        await page.locator('#yourShip').check();
        await page.click('#draftBtn');
        const bag = await saved();
        assert.equal(bag.size, '');
        assert.equal('styleCode' in bag, false);

        const openCoded = async category => {
            await open('?listingId=old4', { userId: 'seller1', productName: 'Coded', brand: 'Nike', condition: 'like new', description: 'Worn.', listingPrice: 40, category, categoryMeta: 'men', size: 'M', styleCode: 'DD1391-100', images: eight.slice(0, 1), shipping: '' });
            await page.waitForFunction(() => document.getElementById('title').value === 'Coded');
        };
        for (const [from, change, expected] of [
            ['sneakers', async () => assert.equal(await styleCode.inputValue(), 'DD1391-100'), 'DD1391-100'],
            ['sneakers', () => styleCode.fill(''), ''],
            ['sneakers', () => page.selectOption('#category', 'men-hats'), ''],
            // Bulk upload can save a code for clothing, which has no box here
            ['apparel', () => {}, undefined],
        ]) {
            await openCoded(from);
            await change();
            await page.click('#postBtn');
            assert.equal((await saved()).styleCode, expected);
        }

        await open();
        await fill({ category: 'men-sneakers' });
        await styleCode.fill('DD1391-100');
        await page.locator('#yourShip').check();
        await page.evaluate(() => { window.saveFails = true; });
        const refused = page.waitForEvent('dialog').then(dialog => dialog.accept());
        await page.click('#postBtn');
        await refused;
        await page.evaluate(() => { window.saveFails = false; });
        await page.selectOption('#category', 'women-bags');
        await page.click('#postBtn');
        assert.equal('styleCode' in await saved(), false, 'a retry as another item drops the code');
        console.log('PASS style codes and sizes are saved only for items that use them');

        // What the Back button does: the category is already set when the form starts
        await page.addInitScript(() => document.addEventListener('readystatechange', () => {
            if (location.search === '?authRequestId=back') document.getElementById('category').value = 'men-sneakers';
        }, { once: true }));
        await open('?authRequestId=back', { userId: 'seller1', status: 'approved', productDetails: { category: 'Sneakers', details: { Brand: 'Nike', Size: '10' } }, images: eight.slice(0, 1) });
        await styleCode.waitFor();
        assert.equal(await page.locator('#size').inputValue(), '10');
        assert.equal(await page.locator('.image-preview[src^="https:"]').count(), 1);
        console.log('PASS a category restored by the Back button gets its boxes');

        const pause = fs.readFileSync(path.join(root, 'public/js/pages/profile/selling/products/products.js'), 'utf8').match(/async function pauseListing[\s\S]*?\n}\n/)[0];
        for (const [shipping, changes] of [['', { status: 'draft', shipping: 'own-shipping' }], [prepaid, { status: 'draft' }]]) {
            const writes = [];
            await new Function('allListings', 'updateDoc', 'doc', 'db', 'refreshProductTables', 'renderListingCategories', pause + 'return pauseListing("a");')(
                [{ id: 'a', status: 'active', shipping }], async (_, data) => writes.push(data), () => {}, {}, () => {}, () => {});
            assert.deepEqual(writes, [changes]);
        }
        console.log('PASS pausing a listing records how it ships');

        await open();
        await page.selectOption('#category', 'men-sneakers');
        for (const [name, message] of [
            ['clip.avi', 'Invalid file type: unknown is not a valid video type. Use MP4, MOV, WebM, or 3GP.'],
            ['clip.mov', "We couldn't read that video. Try recording again or choose an MP4."],
        ]) {
            const shown = page.waitForEvent('dialog').then(async dialog => { await dialog.accept(); return dialog.message(); });
            await pick('#videoContainer', [[name, '']]);
            assert.equal(await shown, message);
        }
        console.log('PASS video types');

        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
