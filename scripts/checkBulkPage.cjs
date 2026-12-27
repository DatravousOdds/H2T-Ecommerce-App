// Runs the real listing page and the real bulk upload routes, with a stand-in Firebase: node scripts/checkBulkPage.cjs
// SHOTS=folder also saves pictures of each screen there.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');
const { createBulkUpload, registerBulkRoutes } = require('../services/bulkUpload');

// Each part has its own browser and stand-in server, so they run side by side. PART=grouping runs just one.
const part = process.env.PART;
if (!part) {
    const { spawn } = require('node:child_process');
    ['opening', 'uploads', 'saving', 'grouping', 'mishaps', 'phone'].forEach(name => {
        spawn(process.execPath, [__filename], { env: { ...process.env, PART: name }, stdio: 'inherit' })
            .on('close', code => { if (code) { console.log(`FAIL ${name}`); process.exitCode = 1; } });
    });
    return;
}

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
        const newPage = async ({ realTime, ...options } = {}) => {
            const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce', ...options });
            const page = await context.newPage();
            page.setDefaultTimeout(4000);
            page.on('pageerror', error => errors.push(error.message));
            page.on('dialog', dialog => dialog.accept());
            await page.addInitScript(realTime => {
                window.imageCompression = async file => file;
                if (realTime) return;
                const { setTimeout: real } = window; // Waits are 10 times shorter
                window.setTimeout = (run, ms, ...rest) => real(run, ms / 10, ...rest);
            }, realTime);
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

        const choose = async names => {
            const chooser = page.waitForEvent('filechooser');
            await page.locator('[data-bulk="add"]:visible').click();
            await (await chooser).setFiles(names.map(photo));
        };
        const middle = async (where, on = page) => { const { x, y, width, height } = await on.locator(where).first().boundingBox(); return [x + width / 2, y + height / 2]; };
        const asks = () => page.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true })));

        if (part === 'opening') {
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
            await page.click('.bulk-back');
            await page.locator('.listing-layout').waitFor();
            await page.goForward();
            await page.locator('.bulk-drop').waitFor(); // The link went back a step, it didn't add one
            await fresh();
            await page.click('.bulk-back');
            await page.locator('.listing-layout').waitFor();
            assert.equal(page.url(), home, 'opened by its address, so there is nothing to go back to');
            console.log('PASS the card opens it; the link and the Back button return to the form as it was');

            // Add photos
            await fresh();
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
        }

        if (part === 'uploads') {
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
        }

        if (part === 'saving') {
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
            assert.equal(await asks(), false);
            hook = ({ isPhoto }) => isPhoto && new Promise(done => setTimeout(done, 500));
            await choose(['slow.jpg']);
            assert.equal(await asks(), true);
            await status('All photos saved');
            assert.equal(await asks(), false);
            console.log('PASS leaving asks first only while something is unsaved');
        }

        if (part === 'grouping') {
            // Group by hand
            hook = null;
            const ids = Array.from({ length: 12 }, (_, i) => `g${i}x`.padEnd(20, '0'));
            const seed = { rev: 1, ship: 'own', unsorted: ids, items: [], updatedAt: 1 };
            const tap = async (...numbers) => { for (const number of numbers) await page.getByRole('button', { name: `Photo ${number}`, exact: true }).click(); };
            const choice = text => page.locator('.bulk-choice b').filter({ hasText: text }).waitFor();
            const toast = text => page.locator('.bulk-toast').filter({ hasText: text }).waitFor();
            const groups = () => desk().items.map(({ photoIds }) => photoIds.map(id => ids.indexOf(id)));
            const saved = () => page.waitForTimeout(250);
            await fresh(seed);
            await page.click('.bulk-bar [data-bulk="group"]');
            await choice('Tap photos of the same item');
            assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Which photos go together?');
            assert.equal(await page.locator('.bulk-items').isVisible(), false);
            await tap(3, 1);
            await choice('2 photos selected');
            await shot(page, 'group-first');
            await page.getByRole('button', { name: 'Make this an item' }).click();
            await toast('Item 1 made.');
            await choice("Tap the next item's photos");
            await tap(1, 2, 3, 4);
            await page.getByRole('button', { name: 'Make this an item' }).click();
            await toast('Item 2 made.');
            await tap(1);
            await shot(page, 'group');
            await page.getByRole('button', { name: 'Add selected photos to Item 1' }).click();
            await toast('Added to Item 1.');
            await saved();
            assert.deepEqual([desk().unsorted.length, desk().ship], [5, 'own']);
            assert.deepEqual([groups()[0].slice(0, 2), groups().map(one => one.length)], [[2, 0], [3, 4]], 'the first photo tapped is the cover');
            assert.deepEqual({ ...desk().items[0], id: '', photoIds: [] }, { ...item, id: '', photoIds: [], title: '' });
            const kept = groups();
            await page.getByRole('button', { name: 'Ungroup Item 2' }).click();
            await toast('Photos put back.');
            await saved();
            assert.deepEqual([groups(), desk().unsorted.length], [[kept[0]], 9]);
            await page.click('.bulk-toast button');
            await saved();
            assert.deepEqual([groups(), desk().unsorted.length], [kept, 5], 'undone');
            await go('#bulk-group');
            await page.locator('.bulk-pile-box').nth(1).waitFor();
            assert.equal(await page.locator('.bulk-photo').count(), 5, 'still there after a refresh');
            console.log('PASS tap photos into items, add to one, ungroup, undo');

            // Its own step in the history, and adding more keeps the items
            await page.click('.bulk-back');
            await page.locator('.bulk-added').waitFor();
            assert.equal(await page.locator('.bulk-waiting').isVisible(), false, 'only on the first screen');
            await choose(['extra.jpg']);
            await status('All photos saved');
            assert.deepEqual([groups(), desk().unsorted.length], [kept, 6]);
            hook = ({ isPhoto }) => isPhoto && new Promise(done => setTimeout(done, 300));
            await choose(['slow.jpg']);
            assert.equal(await page.locator('.bulk-bar [data-bulk="group"]').isDisabled(), true, 'not while a photo is uploading');
            await status('All photos saved');
            hook = null;
            await page.click('.bulk-bar [data-bulk="group"]');
            await choice("Tap the next item's photos");
            await page.goBack();
            await page.locator('.bulk-added').waitFor();
            await page.click('.bulk-back');
            await page.locator('.listing-layout').waitFor();
            console.log('PASS going back a screen, and adding more photos later');

            // Limits
            await fresh(seed, '#bulk-group');
            await tap(1, 2, 3, 4, 5, 6, 7, 8, 9);
            await choice('Up to 8 photos per item');
            assert.equal(await page.getByRole('button', { name: 'Make this an item' }).isDisabled(), true);
            await tap(9);
            await page.getByRole('button', { name: 'Make this an item' }).click();
            await toast('Item 1 made.');
            await tap(1);
            await page.getByRole('button', { name: 'Add selected photos to Item 1' }).click();
            await toast('An item can have up to 8 photos.');
            await choice('1 photo selected');
            await page.click('.bulk-clear');
            await saved();
            assert.deepEqual([groups().map(one => one.length), desk().unsorted.length], [[8], 4]);
            const full = Array.from({ length: 20 }, (_, i) => ({ ...item, id: `i${i}x`.padEnd(20, '0'), photoIds: [`q${i}x`.padEnd(20, '0')] }));
            await fresh({ ...seed, items: full }, '#bulk-group');
            await tap(1);
            await page.getByRole('button', { name: 'Make this an item' }).click();
            await toast('up to 20 items waiting');
            await fresh({ ...seed, unsorted: Array.from({ length: 40 }, (_, i) => `u${i}x`.padEnd(20, '0')), items: [item] }, '#bulk-group');
            await page.getByRole('button', { name: 'Ungroup Waiting' }).click();
            await toast('up to 40 photos');
            console.log('PASS 8 photos an item, 20 items, 40 loose photos');

            // Items waiting with no photos left; another tab's change while grouping
            await fresh({ ...seed, unsorted: [], items: [item] });
            await page.locator('.bulk-waiting').filter({ hasText: 'You have 1 item waiting.' }).waitFor();
            await shot(page, 'waiting');
            await page.click('.bulk-waiting button');
            await choice('All photos are sorted');
            await fresh(seed, '#bulk-group');
            await bulk.save('seller1', { rev: 1, ship: 'own', unsorted: ids.slice(2), items: [{ ...item, photoIds: ids.slice(0, 2) }] });
            await tap(1);
            await page.getByRole('button', { name: 'Make this an item' }).click();
            await message('You changed this in another tab.');
            await page.getByRole('button', { name: 'Ungroup Waiting' }).waitFor();
            assert.deepEqual([await page.locator('.bulk-photo').count(), await page.locator('.bulk-pile-box').count(), await page.locator('.bulk-toast button').isVisible()], [10, 1, false]);
            console.log("PASS items waiting from before, and another tab's change");

            // A photo first saved inside an item, then deleted in another tab, stays deleted
            let release;
            await fresh();
            hook = ({ req, isPhoto }) => !isPhoto && req.method === 'PUT' && !release && new Promise(done => { release = () => done(false); });
            await choose(['a.jpg']);
            await page.waitForFunction(() => document.querySelector('.bulk-tile[data-state="done"]'));
            while (!release) await page.waitForTimeout(20);
            await choose(['b.jpg']);
            await page.click('.bulk-bar [data-bulk="group"]:enabled');
            await tap(2);
            await page.getByRole('button', { name: 'Make this an item' }).click();
            release();
            await saved();
            assert.deepEqual([desk().unsorted.length, desk().items.length], [1, 1]);
            await bulk.save('seller1', { rev: desk().rev, ship: 'own', unsorted: desk().unsorted, items: [] });
            await tap(1);
            await page.getByRole('button', { name: 'Make this an item' }).click();
            await message('You changed this in another tab.');
            await saved();
            assert.deepEqual([desk().unsorted.length, await page.locator('.bulk-photo').count()], [1, 1]);
            console.log('PASS a photo deleted in another tab does not come back');

            // Drag, with a mouse
            await fresh(seed, '#bulk-group');
            const drag = async (from, to) => {
                await page.mouse.move(...await middle(from));
                await page.mouse.down();
                await page.mouse.move(...(await middle(from)).map(at => at + 20));
                await page.locator('.bulk-dock').waitFor();
                await page.mouse.move(...await middle(to), { steps: 4 });
                if (to.includes('dock')) await shot(page, 'drag');
            };
            await drag(`[data-pick="${ids[4]}"]`, '.bulk-dock [data-drop="+"]');
            await page.mouse.up();
            await toast('Item 1 made.');
            assert.equal(await page.locator('.bulk-photo[aria-pressed="true"]').count(), 0, 'letting go is not a tap');
            await tap(1, 2);
            await drag(`[data-pick="${ids[1]}"]`, '.bulk-piles [data-drop]');
            await page.mouse.up();
            await toast('Added to Item 1.');
            await saved();
            assert.deepEqual([groups(), await page.locator('.bulk-dock, .bulk-ghost').count()], [[[4, 0, 1]], 0], 'the selected ones go along');
            await drag(`[data-pick="${ids[2]}"]`, '.bulk-dock-item');
            await page.keyboard.press('Escape');
            await page.mouse.up();
            for (const nowhere of ['.bulk-group h2', `[data-pick="${ids[2]}"]`]) {
                await drag(`[data-pick="${ids[2]}"]`, nowhere);
                await page.mouse.up();
            }
            assert.equal(await page.locator('.bulk-photo[aria-pressed="true"]').count(), 0, 'nor is letting go where it was');
            await saved();
            assert.deepEqual([groups(), await page.locator('.bulk-lifted').count()], [[[4, 0, 1]], 0], 'let go elsewhere, nothing moves');
            // And with the animations on
            await page.emulateMedia({ reducedMotion: 'no-preference' });
            await tap(1);
            await page.getByRole('button', { name: 'Make this an item' }).click();
            await toast('Item 2 made.');
            await page.waitForFunction(() => document.querySelectorAll('.bulk-pile-box').length === 2 && document.activeElement.matches('.bulk-photo'));
            await page.emulateMedia({ reducedMotion: 'reduce' });
            console.log('PASS drag photos onto an item');
        }

        if (part === 'mishaps') {
            const ids = Array.from({ length: 6 }, (_, i) => `m${i}x`.padEnd(20, '0'));
            const seed = { rev: 1, ship: 'own', unsorted: ids, items: [], updatedAt: 1 };
            const many = count => Array.from({ length: count }, (_, i) => ({ ...item, title: `T${i}`, id: `i${i}x`.padEnd(20, '0'), photoIds: [`q${i}x`.padEnd(20, '0')] }));
            const make = page.getByRole('button', { name: 'Make this an item' });
            const tap = number => page.getByRole('button', { name: `Photo ${number}`, exact: true }).click();
            const saved = () => page.waitForTimeout(250);
            const sizes = () => [desk().unsorted.length, ...desk().items.map(({ photoIds }) => photoIds.length)];

            // A photo finishes uploading after an item is made, then that is undone
            await fresh(seed, '#bulk');
            await page.click('.bulk-bar [data-bulk="group"]');
            await page.goBack();
            let arrive;
            hook = ({ isPhoto }) => isPhoto && new Promise(done => { arrive = () => done(false); });
            await choose(['late.jpg']);
            while (!arrive) await page.waitForTimeout(20);
            await page.goForward();
            await tap(1);
            await make.click();
            await page.waitForFunction(() => document.querySelectorAll('.bulk-photo').length === 5);
            await page.locator('.bulk-photo').nth(1).focus();
            arrive();
            await page.waitForFunction(() => document.querySelectorAll('.bulk-photo').length === 6);
            assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Photo 2', 'the keyboard stays where it was');
            await page.click('.bulk-toast button');
            await saved();
            assert.deepEqual(sizes(), [7], 'none lost');
            console.log('PASS undo keeps a photo that arrived in the meantime');

            // Another tab's change arrives while a photo is held
            await fresh(seed, '#bulk-group');
            await bulk.save('seller1', { rev: 1, ship: 'own', unsorted: ids.slice(2), items: [{ ...item, photoIds: ids.slice(0, 2) }] });
            let answer;
            hook = ({ req }) => req.method === 'PUT' && !answer && new Promise(done => { answer = () => done(false); });
            await tap(6);
            await make.click();
            while (!answer) await page.waitForTimeout(20);
            const [x, y] = await middle(`[data-pick="${ids[0]}"]`);
            await page.mouse.move(x, y);
            await page.mouse.down();
            await page.mouse.move(x + 20, y + 20);
            await page.mouse.move(...await middle('.bulk-dock [data-drop="+"]'), { steps: 3 });
            answer();
            await message('You changed this in another tab.');
            assert.equal(await page.locator('.bulk-dock').count(), 0, 'the photo is let go');
            await page.mouse.up();
            await saved();
            assert.deepEqual([sizes(), await page.locator('.bulk-pile-box').count()], [[4, 2], 1]);
            console.log("PASS another tab's change during a drag doesn't put a photo in two items");

            // Two clicks: the second must not undo the first, or make an empty item
            for (const reducedMotion of ['reduce', 'no-preference']) {
                await page.emulateMedia({ reducedMotion });
                await fresh({ ...seed, items: [item] }, '#bulk-group');
                await tap(1);
                await page.getByRole('button', { name: 'Add selected photos to Waiting' }).dblclick();
                await saved();
                assert.deepEqual(sizes(), [5, 2]);
                await tap(1);
                await make.evaluate(one => { one.click(); one.click(); });
                await saved();
                assert.deepEqual(sizes(), [4, 2, 1]);
            }
            await page.emulateMedia({ reducedMotion: 'reduce' });
            console.log('PASS double clicks do it once');

            // The panel's title is not a place to drop, even with an item behind it
            await fresh({ ...seed, items: many(20) }, '#bulk-group');
            await page.setViewportSize({ width: 375, height: 667 });
            await page.locator('.bulk-pile-box').nth(6).evaluate(one => scrollTo(0, one.getBoundingClientRect().top + scrollY - 5));
            await page.evaluate(id => { const one = document.querySelector(`[data-pick="${id}"]`); Object.assign(one.style, { position: 'fixed', top: '560px', left: '10px', width: '60px', zIndex: 9 }); }, ids[0]);
            await page.mouse.move(40, 590);
            await page.mouse.down();
            await page.mouse.move(60, 580);
            const [, titleY] = await middle('.bulk-dock p');
            await page.mouse.move(60, titleY, { steps: 3 });
            assert.ok(await page.evaluate(at => document.elementsFromPoint(60, at).some(one => one.matches('.bulk-pile-box')), titleY), 'an item is behind it');
            assert.equal(await page.locator('.bulk-target').count(), 0);
            // Every place to drop fits, on short screens too
            for (const [width, height] of [[375, 667], [375, 553], [320, 568], [844, 390], [390, 844]]) {
                await page.setViewportSize({ width, height });
                const cut = await page.locator('.bulk-dock-item').evaluateAll(all => all.filter(one => one.getBoundingClientRect().bottom > Math.min(innerHeight, one.closest('.bulk-dock').getBoundingClientRect().bottom)).length);
                assert.equal(cut, 0, `${width}x${height}: ${cut} places to drop are cut off`);
                if (height === 553) await shot(page, 'dock-full');
            }
            await page.mouse.up();
            await page.setViewportSize({ width: 1280, height: 900 });
            console.log('PASS drop only on what can be seen, and all of it can');

            // Forward to grouping when nothing is left to group
            store.set('bulkDesks/seller1', seed);
            await go();
            await page.click('.bulk-card');
            await page.click('.bulk-bar [data-bulk="group"]');
            await page.click('.bulk-back');
            await page.click('[data-bulk="clear"]');
            await page.locator('.bulk-drop').waitFor();
            await page.goForward();
            await page.waitForFunction(() => location.hash === '#bulk');
            await page.click('.bulk-back');
            await page.locator('.listing-layout').waitFor();
            console.log('PASS one press goes back, even after going forward to nothing');
        }

        if (part === 'phone') {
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
            await phone.click('.bulk-bar [data-bulk="group"]');
            for (const number of [1, 2]) await phone.getByRole('button', { name: `Photo ${number}`, exact: true }).tap();
            await phone.getByRole('button', { name: 'Make this an item' }).tap();
            await phone.locator('.bulk-pile-box').waitFor();
            await phone.getByRole('button', { name: 'Photo 1', exact: true }).tap();
            await fits('group');
            // A finger held on a photo lifts it; one that moves straight away scrolls
            const touch = await phone.context().newCDPSession(phone);
            const finger = (type, ...at) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: at.length ? [{ x: at[0], y: at[1] }] : [] });
            await phone.locator('.bulk-photo').nth(1).evaluate(one => one.scrollIntoView({ block: 'center' })); // Clear of the bar
            const [x, y] = await middle('.bulk-photo >> nth=1', phone);
            await finger('touchStart', x, y);
            await phone.locator('.bulk-ghost').waitFor();
            const [toX, toY] = await middle('.bulk-dock-item', phone);
            await finger('touchMove', (x + toX) / 2, (y + toY) / 2);
            await finger('touchMove', toX, toY);
            await phone.screenshot({ path: path.join(process.env.SHOTS ?? require('node:os').tmpdir(), 'phone-drag.png') });
            await finger('touchEnd');
            await phone.locator('.bulk-toast').filter({ hasText: 'Added to Item 1.' }).waitFor();
            assert.match(await phone.locator('.bulk-pile-box small').textContent(), /3 photos/);
            console.log('PASS everything fits a phone, and a finger can drag');

            // A slow tap is still a tap, even when the panel opens under the finger
            const slow = await newPage({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true, realTime: true });
            store.set('bulkDesks/seller1', { rev: 1, ship: 'own', unsorted: Array.from({ length: 30 }, (_, i) => `s${i}x`.padEnd(20, '0')), items: Array.from({ length: 14 }, (_, i) => ({ ...item, id: `i${i}x`.padEnd(20, '0'), photoIds: [`q${i}x`.padEnd(20, '0')] })), updatedAt: 1 });
            await slow.goto(home + '#bulk-group');
            await slow.locator('.bulk-photo').first().evaluate(one => scrollTo(0, one.getBoundingClientRect().top + scrollY - 60));
            const [slowX, slowY] = await middle('.bulk-photo', slow);
            const press = await slow.context().newCDPSession(slow);
            for (const [ms, pressed] of [[400, 'true'], [900, 'false']]) {
                await press.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: slowX, y: slowY }] });
                await slow.locator('.bulk-dock').waitFor();
                assert.ok(await slow.evaluate(([x, y]) => document.elementFromPoint(x, y).closest('.bulk-dock'), [slowX, slowY]), 'the panel is under the finger');
                await slow.waitForTimeout(ms - 260);
                await press.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
                await slow.waitForTimeout(150);
                assert.deepEqual([await slow.locator('.bulk-photo').first().getAttribute('aria-pressed'), await slow.locator('.bulk-photo').count()], [pressed, 30], `held ${ms} ms`);
            }
            console.log('PASS a slow tap selects the photo and moves nothing');
        }

        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
        server.close();
    }
})().catch(error => {
    console.error(error);
    process.exit(1);
});
