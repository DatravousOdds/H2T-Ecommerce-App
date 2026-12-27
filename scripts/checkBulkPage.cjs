// Runs the real listing page and the real bulk upload routes, with a stand-in Firebase: node scripts/checkBulkPage.cjs
// SHOTS=folder also saves pictures of each screen there.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');
const { createBulkUpload, registerBulkRoutes } = require('../services/bulkUpload');

const root = path.join(__dirname, '../public');
// The page's own script and styles are kept; CDN scripts and analytics are dropped.
const html = fs.readFileSync(path.join(root, 'seller/seller.html'), 'utf8')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, tag => tag.includes('pages/seller.js') ? tag : '');
const USER = { userId: 'seller1', idToken: 'old', firstName: 'Jordan', lastName: 'Lee', shipping: { phoneNumber: '5555550123' } };
const FIREBASE = `
    let ids = 0;
    export const app = {}, db = {}, Timestamp = {}, getStorage = () => ({});
    export const auth = { currentUser: { uid: 'seller1', getIdToken: async () => 'fresh' } };
    window.switchAccount = () => { auth.currentUser.uid = 'seller2'; };
    export const collection = (_, name) => name;
    export const doc = () => ({ id: 'p' + String(Date.now()) + String(++ids).padStart(6, '0') });
    export const getDoc = async ({ id }) => ({ id, exists: () => true, data: () => ({ userId: 'seller1', productName: 'Old', category: 'other', categoryMeta: 'other', images: [], shipping: '' }) });
    export const ref = () => {}, uploadString = ref, getDownloadURL = ref, serverTimestamp = ref, setDoc = ref, updateDoc = ref, deleteDoc = ref;`;
const PICTURE = fs.readFileSync(path.join(root, 'images/bulk/dunk.jpg'));
const photo = name => ({ name, mimeType: 'image/jpeg', buffer: PICTURE });
const item = { id: 'item'.padEnd(20, '0'), photoIds: ['itemphoto'.padEnd(20, '0')], title: 'Waiting', brand: '', category: '', color: '', size: '', condition: '', price: null, description: '', ship: '', answer: null, sizeOk: false, checked: false, match: null, filled: {}, why: '' };

// One seller's desk and photos
const store = new Map(), files = new Map();
const record = key => ({ key, get: async () => ({ exists: store.has(key), data: () => structuredClone(store.get(key)) }) });
const db = {
    collection: name => ({ doc: id => record(`${name}/${id}`) }),
    runTransaction: body => body({ get: ref => ref.get(), set: (ref, data) => store.set(ref.key, structuredClone(data)) }),
};
const bucket = { name: 'photos', file: name => ({ save: async bytes => files.set(name, bytes) }) };
const desk = () => store.get('bulkDesks/seller1') ?? { rev: 0, ship: 'prepaid', unsorted: [], items: [] };

(async () => {
    const app = express();
    let on = true, hook = null, busy = 0, most = 0;
    const saves = [];
    app.use('/api/bulk', (req, res, next) => on ? next() : res.status(404).send('<h1>Not here</h1>'));
    app.use(express.json());
    app.use('/api/bulk', async (req, res, next) => {
        const isPhoto = req.path.startsWith('/photos/');
        if (req.method === 'PUT' && !isPhoto) saves.push(JSON.stringify(req.body));
        if (isPhoto) {
            most = Math.max(most, ++busy);
            res.once('close', () => busy--);
            await new Promise(done => setTimeout(done, 30));
        }
        if (await hook?.({ req, res, isPhoto })) return;
        next();
    });
    const bulk = createBulkUpload({ db, bucket });
    registerBulkRoutes(app, bulk, (req, res, next) => {
        if (req.headers.authorization !== 'Bearer fresh') return res.status(401).json({ message: 'Log in' });
        req.token = { uid: 'seller1' };
        next();
    });
    app.get('/seller/', (req, res) => res.send(html));
    app.get('/js/api/firebase-client.js', (req, res) => res.type('js').send(FIREBASE));
    app.get('/js/auth/auth.js', (req, res) => res.type('js').send(`export const checkUserStatus = async () => (${JSON.stringify(USER)}), updateCachedUser = () => {};`));
    app.get('/seller/promotion', (req, res) => res.json({ enrollmentOpen: true, remainingCents: 0 }));
    app.use(express.static(root));
    const server = app.listen(0);
    const home = `http://127.0.0.1:${server.address().port}/seller/`;

    const browser = await chromium.launch({ headless: true });
    const errors = [];
    try {
        const newPage = async (options = {}) => {
            const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce', ...options });
            const page = await context.newPage();
            page.setDefaultTimeout(4000);
            page.on('pageerror', error => errors.push(error.message));
            page.on('dialog', dialog => dialog.accept());
            await page.addInitScript(() => {
                window.imageCompression = async file => file;
                const { setTimeout: real } = window; // Waits are 10 times shorter
                window.setTimeout = (run, ms, ...rest) => real(run, ms / 10, ...rest);
            });
            await page.route(url => url.hostname !== '127.0.0.1' && !/bootstrap/.test(url.href), route => route.abort());
            // Pictures saved earlier
            await page.route('https://firebasestorage.googleapis.com/**', route => route.fulfill({ contentType: 'image/jpeg', body: PICTURE }));
            return page;
        };
        const page = await newPage();
        const go = async (query = '') => {
            await page.goto('about:blank');
            await page.goto(home + query);
            await page.locator('#color option[value="orange"]').waitFor({ state: 'attached' });
        };
        const status = text => page.locator('.bulk-bar [role="status"]').filter({ hasText: text }).waitFor();
        const message = text => page.locator('.bulk-message').filter({ hasText: text }).waitFor();
        const heading = () => page.locator('.bulk-added h2').textContent();
        const fresh = async (saved, query = '#bulk') => {
            hook = null;
            store.clear();
            if (saved) store.set('bulkDesks/seller1', saved);
            saves.length = 0;
            await go(query);
            await page.locator('.bulk').waitFor();
        };
        const shot = async (on, name) => process.env.SHOTS && on.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`), fullPage: true, animations: 'disabled' });

        // Switched off, or editing: today's page, and the address alone can't open it
        on = false;
        await go('#bulk');
        await page.waitForLoadState('networkidle');
        assert.deepEqual([await page.locator('.bulk-card').count(), await page.locator('.listing-layout').isVisible()], [0, true]);
        on = true;
        for (const query of ['?listingId=abc', '?authRequestId=abc']) {
            await go(query);
            await page.waitForLoadState('networkidle');
            assert.equal(await page.locator('.bulk-card').count(), 0, query);
        }
        console.log('PASS no card while bulk upload is off, or while editing a listing');

        // Open and close
        await go();
        await page.locator('.bulk-card').waitFor();
        await page.fill('#title', 'Half typed');
        await page.locator('#zeroFeePromo').waitFor();
        await shot(page, 'card');
        await page.click('.bulk-card');
        await page.locator('.bulk-drop').waitFor();
        assert.deepEqual([await page.locator('.listing-layout').isVisible(), await page.locator('.bulk-card').isVisible(), await page.locator('.bulk-promo #promoHeadline').isVisible()], [false, false, true]);
        assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Drop all your photos in at once');
        await shot(page, 'start');
        for (const leave of [() => page.click('.bulk-back'), () => page.goBack()]) {
            await leave();
            await page.locator('.listing-layout').waitFor();
            assert.deepEqual([await page.inputValue('#title'), await page.locator('.bulk').isVisible(), await page.locator('#pricing-info #zeroFeePromo').isVisible()], ['Half typed', false, true]);
            assert.equal(new URL(page.url()).hash, '');
            await page.click('.bulk-card');
            await page.locator('.bulk-drop').waitFor();
        }
        await fresh();
        await page.click('.bulk-back');
        await page.locator('.listing-layout').waitFor();
        assert.equal(page.url(), home, 'opened by its address, so there is nothing to go back to');
        console.log('PASS the card opens it; the link and the Back button return to the form as it was');

        // Add photos
        await fresh();
        const choose = async names => {
            const chooser = page.waitForEvent('filechooser');
            await page.locator('[data-bulk="add"]:visible').click();
            await (await chooser).setFiles(names.map(photo));
        };
        most = 0;
        await choose(Array.from({ length: 9 }, (_, i) => `${i}.jpg`));
        await status('All photos saved');
        const shownIds = () => page.locator('.bulk-tile').count();
        assert.deepEqual([await heading(), await shownIds(), desk().unsorted.length, files.size, most], ['9 of 40 photos added', 9, 9, 9, 4]);
        await shot(page, 'added');
        const before = desk().unsorted;
        await choose(['more.jpg']);
        await status('All photos saved');
        assert.deepEqual([desk().unsorted.slice(0, 9), desk().unsorted.length], [before, 10], 'added after the others');
        await go('#bulk');
        await status('All photos saved');
        assert.deepEqual([await heading(), await page.locator('.bulk-tile img').first().getAttribute('src')], ['10 of 40 photos added', (await bulk.open('seller1')).unsorted[0].url]);
        console.log('PASS photos upload 4 at a time, are saved, and are there after a refresh');

        await page.getByRole('button', { name: 'Remove photo 2', exact: true }).click();
        await status('All photos saved');
        await page.waitForTimeout(200);
        assert.deepEqual(desk().unsorted, before.filter((_, i) => i !== 1).concat(desk().unsorted.at(-1)));
        assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Remove photo 2');
        await page.click('[data-bulk="clear"]');
        await page.locator('.bulk-drop').waitFor();
        await page.waitForTimeout(300);
        assert.deepEqual(desk().unsorted, []);
        // Focus follows the screen, with animations too
        for (const reducedMotion of ['reduce', 'no-preference']) {
            await page.emulateMedia({ reducedMotion });
            await choose(['only.jpg']);
            await status('All photos saved');
            await page.waitForFunction(() => document.activeElement.textContent === '1 of 40 photos added');
            await page.getByRole('button', { name: 'Remove photo 1', exact: true }).click();
            await page.waitForFunction(() => document.activeElement.textContent === 'Drop all your photos in at once');
        }
        await page.emulateMedia({ reducedMotion: 'reduce' });
        console.log('PASS remove one, or start over');

        // Saved along the way, not only when a long upload ends
        await fresh();
        let sent = 0;
        hook = async ({ isPhoto }) => { if (isPhoto) await new Promise(done => setTimeout(done, 20 * Math.min(++sent, 4))); };
        await choose(Array.from({ length: 24 }, (_, i) => `${i}.jpg`));
        await status('All photos saved');
        assert.ok(saves.length > 1 && JSON.parse(saves[0]).unsorted.length < 24, `saved ${saves.map(one => JSON.parse(one).unsorted.length)}`);
        assert.equal(desk().unsorted.length, 24);
        console.log('PASS a long upload is saved along the way');

        // Refused before uploading
        await fresh();
        const drop = list => page.evaluate(list => {
            const data = new DataTransfer();
            list.forEach(([name, type]) => data.items.add(new File(['x'], name, { type })));
            document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
        }, list);
        await drop([['notes.pdf', 'application/pdf']]);
        await message('application/pdf is not a valid type');
        assert.equal(await page.locator('.bulk-drop').isVisible(), true);
        hook = ({ res, isPhoto }) => isPhoto && res.json({ photo: {} });
        await drop(Array.from({ length: 43 }, (_, i) => [`${i}.jpg`, 'image/jpeg']));
        await message('up to 40 photos at a time, so we left out 3');
        await status('All photos saved');
        assert.deepEqual([desk().unsorted.length, await page.locator('.bulk-more').isVisible()], [40, false]);
        console.log('PASS dropped files: wrong types and a 41st photo are left out');

        // Uploads that go wrong
        await fresh();
        let tries = 0;
        hook = ({ res, isPhoto }) => isPhoto && ++tries < 3 && (tries === 1 ? res.status(429).json({}) : res.destroy() ?? true);
        await choose(['shaky.jpg']);
        await status('All photos saved');
        assert.deepEqual([tries, desk().unsorted.length], [3, 1]);
        let broken = true;
        hook = ({ res, isPhoto }) => isPhoto && broken && res.status(500).json({});
        await choose(['lost.jpg']);
        await message(`"lost.jpg" didn't upload`);
        await status("1 photo didn't upload");
        await page.waitForTimeout(200);
        await page.getByRole('button', { name: 'Remove photo 1', exact: true }).click();
        await page.waitForTimeout(300);
        assert.equal(desk().unsorted.length, 0, 'a photo that never arrived is not saved with the rest');
        await shot(page, 'failed');
        const [tile, retry] = await Promise.all(['.bulk-tile[data-state="failed"]', '.bulk-retry:visible'].map(one => page.locator(one).boundingBox()));
        assert.ok(retry.x + retry.width <= tile.x + tile.width, 'Try again stays on its photo');
        broken = false;
        await page.locator('.bulk-retry:visible').click();
        await status('All photos saved');
        assert.deepEqual([desk().unsorted.length, await page.locator('.bulk-message').textContent()], [1, '']);
        hook = ({ res, isPhoto }) => isPhoto && res.status(400).json({ message: "We couldn't open that photo." });
        await choose(['bad.jpg']);
        await message("We couldn't open that photo.");
        hook = ({ res, isPhoto }) => isPhoto && res.status(413).send('<h1>Too large</h1>');
        await choose(['huge.jpg']);
        await message('"huge.jpg" is too large.');
        console.log('PASS a shaky upload is tried again by itself, and a failed one by the seller');

        // The answer to a save is lost: exactly the same is sent again, then what changed since
        await fresh({ rev: 5, ship: 'own', unsorted: [], items: [item], updatedAt: 1 });
        let lost = 0;
        hook = ({ req, res, isPhoto }) => {
            if (isPhoto || req.method !== 'PUT' || lost >= 2) return false;
            lost++;
            if (lost === 1) { bulk.save('seller1', req.body).then(() => res.destroy()); return true; }
            return res.status(502).send('<h1>Bad gateway</h1>');
        };
        await choose(['one.jpg']);
        await message("We can't save right now");
        await choose(['two.jpg']);
        await status('All photos saved');
        assert.deepEqual([saves.length, saves[1], saves[2]], [4, saves[0], saves[0]]);
        assert.deepEqual([desk().rev, desk().unsorted.length, desk().ship, desk().items], [7, 2, 'own', [item]], 'the item waiting there is untouched');
        assert.equal(await page.locator('.bulk-message').textContent(), '');
        assert.ok(!saves[0].includes('googleapis'), 'links are not sent back');
        console.log('PASS a save whose answer was lost is repeated, then newer photos follow');

        // The same, but the answer was cut off halfway
        await fresh();
        let cut = false;
        hook = ({ req, res, isPhoto }) => {
            if (cut || isPhoto || req.method !== 'PUT') return false;
            cut = true;
            return bulk.save('seller1', req.body).then(() => {
                res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': 500 });
                res.write('{"desk":');
                setTimeout(() => res.destroy(), 20);
                return true;
            });
        };
        await choose(['cut.jpg']);
        await status('All photos saved');
        assert.deepEqual([saves.length, saves[1], desk().rev], [2, saves[0], 1]);
        console.log('PASS a cut-off answer counts as no answer');

        // Someone else logged in from another tab: nothing goes to their desk
        await fresh();
        await page.evaluate(() => window.switchAccount());
        await choose(['theirs.jpg']);
        await message('Refresh the page');
        await page.waitForTimeout(200);
        assert.deepEqual([saves.length, desk().rev], [0, 0]);
        console.log('PASS nothing is saved to another account');

        // Two tabs
        await fresh();
        await choose(['mine.jpg']);
        await status('All photos saved');
        const [mine] = desk().unsorted, theirs = 'theirs'.padEnd(20, '0');
        await bulk.save('seller1', { rev: desk().rev, ship: 'own', unsorted: [theirs], items: [{ ...item, photoIds: [mine] }] });
        await choose(['late.jpg']);
        await message('You changed this in another tab.');
        await page.waitForTimeout(400);
        await status('All photos saved');
        assert.deepEqual([desk().unsorted[0], desk().unsorted.length, desk().ship, desk().items[0].photoIds, await heading()], [theirs, 2, 'own', [mine], '2 of 40 photos added']);
        const labels = () => page.locator('.bulk-tile .bulk-x').evaluateAll(all => all.map(one => one.getAttribute('aria-label')));
        assert.deepEqual(await labels(), ['Remove photo 1', 'Remove photo 2']);
        await bulk.save('seller1', { rev: desk().rev, ship: 'own', unsorted: [desk().unsorted[1]], items: [] });
        await choose(['last.jpg']);
        await message('You changed this in another tab.');
        await page.waitForTimeout(400);
        await status('All photos saved');
        assert.deepEqual([desk().unsorted.length, desk().unsorted.includes(theirs)], [2, false], 'deleted in the other tab, so gone here too');
        console.log("PASS another tab's changes are kept, and so is the photo added here");

        // Turned down by the server: never shown as saved
        await fresh();
        hook = ({ req, res, isPhoto }) => !isPhoto && req.method === 'PUT' && res.status(400).json({ message: "We couldn't read that." });
        await choose(['refused.jpg']);
        await message("We couldn't read that.");
        await status('Not saved');
        assert.equal(await page.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true }))), true);
        hook = null;
        await choose(['next.jpg']);
        await status('All photos saved');
        assert.equal(desk().unsorted.length, 2);
        console.log('PASS a refused save is not shown as saved, and the next change tries again');

        // Leaving while something isn't saved asks first; leaving after doesn't
        const asks = () => page.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true })));
        assert.equal(await asks(), false);
        hook = ({ isPhoto }) => isPhoto && new Promise(done => setTimeout(done, 500));
        await choose(['slow.jpg']);
        assert.equal(await asks(), true);
        await status('All photos saved');
        assert.equal(await asks(), false);
        console.log('PASS leaving asks first only while something is unsaved');

        // On a phone
        const phone = await newPage({ viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
        hook = null;
        const fits = async name => {
            assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} is wider than the phone`);
            const small = await phone.locator('.bulk button:visible, .bulk-card:visible').evaluateAll(all => all.filter(one => one.offsetHeight < 44).map(one => one.textContent));
            assert.deepEqual(small, [], `${name}: buttons too small to tap`);
            await shot(phone, `phone-${name}`);
        };
        await phone.goto(home);
        await phone.locator('.bulk-card').waitFor();
        await fits('card');
        store.clear();
        await phone.goto('about:blank');
        await phone.goto(home + '#bulk');
        await phone.locator('.bulk-drop').waitFor();
        await fits('start');
        await phone.locator('.bulk-input').setInputFiles(Array.from({ length: 7 }, (_, i) => photo(`${i}.jpg`)));
        await phone.locator('.bulk-bar [role="status"]').filter({ hasText: 'All photos saved' }).waitFor();
        await fits('added');
        console.log('PASS everything fits a phone');

        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
        server.close();
    }
})().catch(error => {
    console.error(error);
    process.exit(1);
});
