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
    ['opening', 'uploads', 'saving', 'grouping', 'mishaps', 'sorting', 'interrupted', 'match', 'review', 'totals', 'posting', 'results', 'later', 'photos', 'phone'].forEach(name => {
        spawn(process.execPath, [__filename], { env: { ...process.env, PART: name }, stdio: 'inherit' })
            .on('close', code => { if (code) { console.log(`FAIL ${name}`); process.exitCode = 1; } });
    });
    return;
}

// The server logs each pretend sort
for (const name of ['log', 'error']) {
    const say = console[name];
    console[name] = (...parts) => /^Bulk upload (sorted|couldn't sort)/.test(parts[0]) || say(...parts);
}

const root = path.join(__dirname, '../public');
// The page's own script and styles are kept; CDN scripts and analytics are dropped.
const html = fs.readFileSync(path.join(root, 'seller/seller.html'), 'utf8')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, tag => tag.includes('pages/seller.js') ? tag : '');
let USER = { userId: 'seller1', idToken: 'old', firstName: 'Jordan', lastName: 'Lee', shipping: { phoneNumber: '5555550123' } };
const FIREBASE = `
    let ids = 0;
    export const app = {}, db = {}, Timestamp = {}, getStorage = () => ({});
    export const auth = { currentUser: { uid: 'seller1', getIdToken: async () => 'fresh' } };
    window.switchAccount = () => { auth.currentUser.uid = 'seller2'; };
    window.logOut = () => { auth.currentUser = null; };
    export const collection = (_, name) => name;
    export const doc = () => ({ id: 'p' + String(Date.now()) + String(++ids).padStart(6, '0') });
    export const getDoc = async ({ id }) => ({ id, exists: () => true, data: () => ({ userId: 'seller1', productName: 'Old', category: 'other', categoryMeta: 'other', images: [], shipping: '' }) });
    export const query = () => {}, where = query, getDocs = async () => ({ docs: [] });
    export const ref = () => {}, uploadString = ref, getDownloadURL = ref, serverTimestamp = ref, setDoc = ref, updateDoc = ref, deleteDoc = ref, runTransaction = ref;`.replace('updateDoc = ref', "updateDoc = async (_, data) => { const answer = await fetch('/test/profile', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }); if (!answer.ok) throw new Error('down'); }");
const PICTURE = fs.readFileSync(path.join(root, 'images/bulk/dunk.jpg'));
const photo = name => ({ name, mimeType: 'image/jpeg', buffer: PICTURE });
const item = { id: 'item'.padEnd(20, '0'), photoIds: ['itemphoto'.padEnd(20, '0')], title: 'Waiting', brand: '', category: '', color: '', size: '', condition: '', price: null, quantity: 1, description: '', ship: '', answer: null, sizeOk: false, checked: false, match: null, filled: {}, why: '' };

// One seller's desk and photos
const store = new Map(), files = new Map();
const record = key => ({ key, get: async () => ({ exists: store.has(key), data: () => structuredClone(store.get(key)) }) });
let newIds = 0;
const db = {
    collection: name => ({ doc: (id = `new${++newIds}x`.padEnd(20, '0')) => ({ id, ...record(`${name}/${id}`) }) }),
    runTransaction: body => body({ get: ref => ref.get(), set: (ref, data) => store.set(ref.key, structuredClone(data)), create: (ref, data) => store.set(ref.key, structuredClone(data)) }),
};
const bucket = { name: 'photos', file: name => ({ name, save: async bytes => files.set(name, bytes), copy: async () => {}, getMetadata: async () => [{ generation: '1' }], delete: async () => {} }) };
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
    const quotes = [];
    let dearer = 0, quoting = async () => {}, promotion = { enrollmentOpen: true, remainingCents: 0 };
    const quoteRates = async details => {
        quotes.push(details.weight.value);
        await quoting(details);
        return [{ carrierCode: 'ups', serviceCode: 'ground', serviceName: 'Ground', shipmentCost: details.weight.value * 2 + dearer, otherCost: 0.5 }];
    };
    // The AI: answers when the check says so. tag: a style code was read from that photo.
    let sorts = [];
    const sortPhotos = photos => new Promise((resolve, reject) => sorts.push({
        ids: photos.map(({ id }) => id), fail: () => reject(new Error('Google is down')),
        done: (...groups) => resolve({
            groups: groups.map(({ photoIds, title = 'Black tee', tag = null, name = '' }) => ({ photoIds, title, brand: '', productName: name, category: 'men-apparel', color: 'black', size: '', description: 'A tee.', tagSizes: [], styleCode: tag ? 'DD1391-100' : '', proof: tag, mixedCodes: false })),
            unsorted: photos.map(({ id }) => id).filter(id => !groups.some(({ photoIds }) => photoIds.includes(id))),
        }),
    }));
    const panda = { status: 'found', sku: 'DD1391-100', brand: 'Nike', name: 'Nike Dunk Low Panda', image: null };
    const bulk = createBulkUpload({ db, bucket, quoteRates, sortPhotos, catalog: { findStyle: async () => panda, findByName: async () => panda } });
    registerBulkRoutes(app, bulk, (req, res, next) => {
        if (req.headers.authorization !== 'Bearer fresh') return res.status(401).json({ message: 'Log in' });
        req.token = { uid: 'seller1' };
        next();
    });
    app.get('/seller/', (req, res) => res.send(html));
    app.get('/js/api/firebase-client.js', (req, res) => res.type('js').send(FIREBASE));
    app.get('/js/auth/auth.js', (req, res) => res.type('js').send(`export const checkUserStatus = async () => (${JSON.stringify(USER)}), updateCachedUser = () => {};`));
    app.get('/seller/promotion', (req, res) => promotion ? res.json(promotion) : res.status(503).json({}));
    app.post('/test/profile', (req, res) => {
        const { firstName, lastName, phoneNumber } = req.body, before = store.get('userProfiles/seller1') ?? {};
        store.set('userProfiles/seller1', { ...before, firstName, lastName, phoneNumber, shipping: { ...before.shipping, phoneNumber } });
        res.json({});
    });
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
                window.setTimeout = (run, ms, ...rest) => real(run, ms === 6000 ? 3000 : ms / 10, ...rest); // Undo stays long enough for a busy computer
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
        const fresh = async (saved, query = '#bulk', profile) => {
            hook = null;
            // The last page's save would land on this desk, as every desk starts at the same rev
            await page.goto('about:blank');
            await new Promise(done => setTimeout(done, 100));
            sorts.forEach(({ fail }) => fail()); // A seller may only have two going
            store.clear();
            if (saved) store.set('bulkDesks/seller1', saved);
            if (profile) store.set('userProfiles/seller1', profile);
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
        const saved = () => page.waitForFunction(() => dispatchEvent(new Event('beforeunload', { cancelable: true }))); // Nothing left to save
        const pause = on => on.waitForTimeout(80); // A press right after the page moves is ignored, as a double tap
        const asks = () => page.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true })));

        if (part === 'opening') {
            // Switched off, or editing: today's page, and the address alone can't open it
            on = false;
            await go('#bulk');
            await page.waitForLoadState('networkidle');
            assert.deepEqual([await page.locator('.bulk-card').count(), await page.locator('.listing-layout').isVisible()], [0, true]);
            on = true;
            // On, but no answer: silent on the form, and said to someone who came for their items
            for (const answer of [res => res.status(500).json({}), res => res.destroy(), res => res.json({ desk: null })]) {
                hook = ({ res }) => (answer(res), true);
                for (const query of ['', '#bulk-review']) {
                    await go(query);
                    await page.waitForLoadState('networkidle');
                    const said = query && !/null/.test(answer) ? ["We couldn't open your bulk upload. Refresh the page to try again."] : [];
                    assert.deepEqual([await page.locator('.bulk-message').allTextContents(), await page.locator('.bulk-card').count(), await page.locator('.listing-layout').isVisible()], [said, 0, true], `${query} ${answer}`);
                    if (said.length) await shot(page, 'not-opened');
                }
            }
            hook = null;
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
            const colors = () => page.evaluate(() => ['body', '.header', '#draftBtn', '.listing-form section'].map(one => getComputedStyle(document.querySelector(one)).backgroundColor));
            assert.deepEqual(await colors(), ['rgb(240, 237, 237)', 'rgb(255, 255, 255)', 'rgb(43, 39, 43)', 'rgb(255, 255, 255)']);
            await page.click('.bulk-card');
            await page.locator('.bulk-drop').waitFor();
            assert.deepEqual([await page.locator('.listing-layout').isVisible(), await page.locator('.bulk-card').isVisible(), await page.locator('.bulk-promo #promoHeadline').isVisible()], [false, false, true]);
            assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Drop all your photos in at once');
            await shot(page, 'start');
            assert.deepEqual((await colors()).slice(0, 2), ['rgb(240, 237, 237)', 'rgb(255, 255, 255)'], 'the bulk screens have the same page');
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
            // Removed while it is still being shrunk: no preview is made, as nothing would clear it up
            await page.evaluate(() => {
                window.made = 0;
                const real = URL.createObjectURL;
                URL.createObjectURL = (...file) => { window.made++; return real.apply(URL, file); };
                window.imageCompression = (file, { initialQuality }) => new Promise(done => { window.quality = initialQuality; window.shrunk = () => done(file); });
            });
            await choose(['slow.jpg']);
            await page.waitForFunction(() => window.shrunk);
            assert.equal(await page.evaluate(() => window.quality), 0.85, 'sent no better than the server keeps it');
            await page.click('[data-bulk="clear"]');
            await page.evaluate(() => window.shrunk());
            await page.waitForTimeout(100);
            assert.equal(await page.evaluate(() => window.made), 0);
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

            // Never answered: it is given up on and sent again
            await fresh();
            await page.evaluate(() => { const real = AbortSignal.timeout.bind(AbortSignal); AbortSignal.timeout = ms => real(ms / 100); });
            let hung = 0;
            hook = ({ req, isPhoto }) => !isPhoto && req.method === 'PUT' && hung++ < 1 && new Promise(() => {});
            await choose(['stuck.jpg']);
            await status('All photos saved');
            assert.deepEqual([saves.length, saves[1]], [2, saves[0]]);
            console.log('PASS a save that is never answered is sent again');

            // Logged out in another tab: it says what helps, and saves after logging in
            await fresh({ rev: 1, ship: 'own', unsorted: [], items: [item], updatedAt: 1 }, '#bulk-review');
            hook = ({ req, res }) => req.method === 'PUT' && res.status(401).json({ message: 'Log in' });
            await page.locator('[data-field="title"]').fill('Typed while logged out');
            await message("You're logged out. Log in from another tab");
            hook = null;
            await saved();
            assert.equal(desk().items[0].title, 'Typed while logged out');
            console.log('PASS logged out: says how to fix it, then saves');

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
            await fresh(seed);
            await page.click('.bulk-hand');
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
            await pause(page);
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
            assert.equal(await page.locator('.bulk-waiting').isVisible(), true, 'the way back to them, now the red button sorts');
            await choose(['extra.jpg']);
            await status('All photos saved');
            assert.deepEqual([groups(), desk().unsorted.length], [kept, 6]);
            hook = ({ isPhoto }) => isPhoto && new Promise(done => setTimeout(done, 300));
            await choose(['slow.jpg']);
            assert.equal(await page.locator('.bulk-hand').isDisabled(), true, 'not while a photo is uploading');
            await status('All photos saved');
            hook = null;
            await page.click('.bulk-hand');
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
            await page.click('.bulk-hand:enabled');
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
            const sizes = () => [desk().unsorted.length, ...desk().items.map(({ photoIds }) => photoIds.length)];

            // A photo finishes uploading after an item is made, then that is undone
            await fresh(seed, '#bulk');
            await page.click('.bulk-hand');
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
            await page.click('.bulk-hand');
            await page.click('.bulk-back');
            await page.click('[data-bulk="clear"]');
            await page.locator('.bulk-drop').waitFor();
            await page.goForward();
            await page.waitForFunction(() => location.hash === '#bulk');
            await page.click('.bulk-back');
            await page.locator('.listing-layout').waitFor();
            console.log('PASS one press goes back, even after going forward to nothing');
        }

        if (part === 'sorting' || part === 'interrupted') {
            const ids = Array.from({ length: 7 }, (_, i) => `s${i}x`.padEnd(20, '0'));
            const seed = changes => ({ rev: 1, ship: 'own', unsorted: ids, items: [], updatedAt: 1, ...changes });
            const scan = page.locator('.bulk-scan');
            const title = text => scan.locator('h2').filter({ hasText: text }).waitFor();
            const press = () => page.click('.bulk-bar [data-bulk="sort"]');
            const sort = async () => { const { length } = sorts; await press(); await title('Reading your photos'); assert.equal(sorts.length, length + 1); return sorts.at(-1); };
            const hash = () => new URL(page.url()).hash;
            const toast = text => page.locator('.bulk-toast span').filter({ hasText: text }).waitFor();
            const failed = page.locator('.bulk-failed');
            const names = () => page.locator('.bulk-row strong').allTextContents();
            const uid = 'bulkDesks/seller1';
            const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', dateStyle: 'short' }).format(Date.now()).slice(0, 7);

            if (part === 'sorting') {
            // Start to finish, with an item that was already there
            await fresh(seed({ items: [item] }));
            assert.equal(await page.locator('.bulk-hand').isVisible(), true);
            await shot(page, 'sort-add');
            let one = await sort();
            assert.deepEqual([one.ids, await scan.locator('.bulk-scan-grid img').count(), hash()], [ids, 7, '#bulk']);
            assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Reading your photos');
            assert.deepEqual([await page.locator('.bulk-added').isVisible(), await page.locator('.bulk-waiting').isVisible(), await asks()], [false, false, false], 'safe to leave');
            await shot(page, 'sort-reading');
            one.done({ photoIds: ids.slice(0, 3), tag: ids[2] }, { photoIds: ids.slice(3, 5), title: 'Dunks', name: 'Nike Dunk Low' }, { photoIds: [ids[5]] });
            await title('We found 3 items');
            const boxes = await scan.locator('.bulk-scan-item').allInnerTexts();
            assert.deepEqual(boxes.map(text => text.split('\n').filter(Boolean)), [['Nike Dunk Low Panda', 'Found by style code'], ['Dunks', 'Looks close, needs your OK'], ['Black tee', 'Needs your review'], ['1 photo left over', 'You can place these']]);
            assert.equal(await scan.locator('.bulk-scan-item').first().locator('img').count(), 3);
            await shot(page, 'sort-found');
            await page.locator('.bulk-main').waitFor();
            assert.deepEqual([hash(), await names()], ['#bulk-review', ['Waiting', 'Nike Dunk Low Panda', 'Dunks', 'Black tee']]);
            assert.equal(await scan.isVisible(), false);
            await page.goBack();
            await page.locator('.bulk-group').waitFor();
            assert.equal(await failed.isVisible(), false);
            await page.goBack();
            await page.locator('.bulk-added').waitFor();
            await page.locator('.bulk-waiting').waitFor();
            assert.deepEqual([await heading(), await page.locator('.bulk-tile').count(), await page.locator('.bulk-bar [data-bulk="sort"]').textContent(), await page.locator('.bulk-free strong').textContent()],
                ['1 of 40 photos added', 1, 'Sort my photos', '2 free batches left'], 'the photos in items are gone from here');
            console.log('PASS sort: watch, see what was found, then check the items; Back goes through grouping');

            // The button skips the wait
            await fresh(seed());
            one = await sort();
            const color = () => scan.locator('.btn').evaluate(button => getComputedStyle(button).backgroundColor);
            assert.equal(await color(), 'rgba(0, 0, 0, 0)', 'Cancel stays quiet');
            one.done({ photoIds: ids });
            await title('We found 1 item');
            assert.equal(await color(), 'rgb(243, 12, 30)', 'the way on is red');
            await scan.getByRole('button', { name: 'See your items' }).click();
            await page.locator('.bulk-main').waitFor();
            assert.deepEqual(await names(), ['Black tee']);
            await page.waitForTimeout(600);
            assert.equal(hash(), '#bulk-review', 'and the wait ending later does nothing');
            await page.locator('[data-field="price"]').fill('40');
            await saved();
            assert.equal(desk().items[0].price, 40, 'saving works again');

            // A double click is one sort. What was just added or removed is saved before it starts.
            await fresh(seed());
            const { length } = sorts;
            await page.getByRole('button', { name: 'Remove photo 1', exact: true }).click();
            await page.dblclick('.bulk-bar [data-bulk="sort"]');
            await title('Reading your photos');
            assert.deepEqual([sorts.length, sorts.at(-1).ids], [length + 1, ids.slice(1)]);
            console.log('PASS skip ahead, double click, and what was just changed is saved first');

            // Cancel
            await scan.getByRole('button', { name: 'Cancel' }).click();
            await toast('Sorting cancelled.');
            assert.deepEqual([await heading(), store.get(uid).free.used, hash(), await page.locator('.bulk-bar [data-bulk="sort"]').textContent()], ['6 of 40 photos added', 0, '#bulk', 'Sort my photos']);
            sorts.at(-1).done({ photoIds: ids.slice(1) });
            await page.waitForTimeout(500);
            assert.deepEqual([desk().items.length, await page.locator('.bulk-added').isVisible()], [0, true]);
            // Cancelled a moment too late: the items are there and were counted, so it shows them
            one = await sort();
            hook = ({ req, res, isPhoto }) => {
                if (isPhoto || req.method !== 'DELETE') return req.method === 'GET' && res.status(500).json({});
                one.done({ photoIds: ids.slice(1) });
                return new Promise(done => setTimeout(done, 50));
            };
            await scan.getByRole('button', { name: 'Cancel' }).click();
            await title('We found 1 item');
            assert.doesNotMatch(await page.locator('.bulk-toast').textContent(), /cancelled/);
            await page.locator('.bulk-main').waitFor();
            // The cancel never arrives
            await fresh(seed());
            one = await sort();
            hook = ({ req, res }) => req.method === 'DELETE' && (res.destroy(), true);
            await scan.getByRole('button', { name: 'Cancel' }).click();
            await message("We couldn't cancel");
            await title('Reading your photos');
            hook = null;
            one.done({ photoIds: ids });
            await page.locator('.bulk-main').waitFor();
            assert.equal(await page.locator('.bulk-message').textContent(), '');
            console.log('PASS cancel: photos stay, nothing counted; too late shows the items; a lost cancel says so');

            // It fails
            await fresh(seed());
            one = await sort();
            one.fail();
            await failed.waitFor();
            assert.deepEqual([hash(), await page.locator('.bulk-photo').count(), await page.locator('.bulk-group h2').isVisible()], ['#bulk-group', 7, true]);
            assert.equal(await page.evaluate(() => document.activeElement.textContent), "Automatic sorting didn't work this time", 'read out first');
            await shot(page, 'sort-failed');
            await failed.getByRole('button', { name: 'Try again' }).click();
            await title('Reading your photos');
            assert.equal(await page.locator('.bulk > .bulk-back').isVisible(), false, 'back would only show this screen again');
            sorts.at(-1).fail();
            await failed.waitFor();
            await page.locator('.bulk-photo').first().click();
            await page.getByRole('button', { name: 'Make this an item' }).click();
            await failed.waitFor({ state: 'hidden' });
            await page.goBack();
            await page.locator('.bulk-added').waitFor();
            console.log('PASS when it fails: group by hand, or try again');

            // Refresh, or come back later
            await fresh(seed({ items: [item] }));
            one = await sort();
            await go('#bulk');
            await title('Reading your photos');
            one.done({ photoIds: ids });
            await title('We found 1 item');
            await page.locator('.bulk-main').waitFor();
            await fresh(seed());
            one = await sort();
            await page.click('.bulk-back');
            await page.locator('.listing-layout').waitFor();
            one.done({ photoIds: ids.slice(1) });
            await page.waitForTimeout(500);
            assert.deepEqual([await page.locator('.listing-layout').isVisible(), hash()], [true, ''], 'the one-item form is left alone');
            await page.click('.bulk-card');
            await page.locator('.bulk-waiting').filter({ hasText: 'You have 1 item waiting.' }).waitFor();
            await page.locator('.bulk-waiting button').click();
            await page.locator('.bulk-pile-box').waitFor();
            // Shown while the connection is gone, and carries on when it's back
            await fresh(seed());
            one = await sort();
            hook = ({ req, res }) => req.method === 'GET' && (res.destroy(), true);
            await message("We can't reach Hexxo right now");
            hook = null;
            await page.waitForFunction(() => !document.querySelector('.bulk-message').textContent);
            one.done({ photoIds: ids });
            await page.locator('.bulk-main').waitFor();
            console.log('PASS a refresh, leaving and a lost connection all pick it up again');

            // Another tab starts one: this tab stops saving and watches it
            await fresh(seed({ items: [item] }), '#bulk-review');
            await bulk.startSort('seller1');
            await page.locator('[data-field="price"]').fill('40');
            await title('Reading your photos');
            const count = saves.length;
            await page.waitForTimeout(400);
            assert.equal(saves.length, count, 'no more saves until it is done');
            sorts.at(-1).done({ photoIds: ids });
            await page.locator('.bulk-main').waitFor();
            assert.equal((await names()).length, 2);
            // A photo added here meanwhile waits its turn, then is saved with the rest
            await fresh(seed());
            await bulk.startSort('seller1');
            await choose(['new.jpg']);
            await title('Reading your photos');
            const sent = saves.length;
            await page.waitForTimeout(400);
            assert.equal(saves.length, sent, 'not asked again and again');
            sorts.at(-1).done({ photoIds: ids });
            await page.locator('.bulk-main').waitFor();
            await saved();
            assert.deepEqual([desk().items.length, desk().unsorted.length], [1, 1]);
            console.log('PASS a sort started in another tab');

            // Refused, or never arrived
            await fresh(seed({ items: Array.from({ length: 11 }, (_, i) => ({ ...item, id: `i${i}x`.padEnd(20, '0'), photoIds: [`q${i}x`.padEnd(20, '0')] })) }));
            await press();
            await message('You have 11 items waiting.');
            assert.equal(await page.evaluate(() => document.activeElement.dataset.bulk), 'sort');
            await fresh(seed());
            hook = ({ req, res }) => req.method === 'POST' && (res.destroy(), true);
            await press();
            await message("We couldn't start sorting. Please try again.");
            hook = null;
            assert.equal(await page.locator('.bulk-bar [data-bulk="sort"]').isEnabled(), true);
            one = await sort();
            await scan.getByRole('button', { name: 'Cancel' }).click();
            await toast('Sorting cancelled.');

            // No free batches left
            await fresh(seed({ free: { month, used: 2 } }));
            await page.click('[data-bulk="clear"]');
            await page.locator('.bulk-free').filter({ hasText: '1 free batch left' }).waitFor();
            await fresh(seed({ free: { month, used: 3 } }));
            assert.deepEqual([await page.locator('.bulk-bar [data-bulk="sort"]').isVisible(), await page.locator('.bulk-hand').isVisible()], [false, true]);
            assert.match(await page.locator('.bulk-added > p').textContent(), /You've used your free batches this month\. You get more on \w+ 1\./);
            await shot(page, 'sort-none-left');
            await page.click('.bulk-hand');
            await page.locator('.bulk-photo').first().waitFor();
            await fresh(seed({ unsorted: [], free: { month, used: 3 } }));
            await page.locator('.bulk-drop h2').filter({ hasText: "You've used your free batches this month" }).waitFor();
            await shot(page, 'sort-limit');
            await page.evaluate(() => {
                const data = new DataTransfer();
                data.items.add(new File(['x'], 'a.jpg', { type: 'image/jpeg' }));
                document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
            });
            await page.waitForTimeout(100);
            assert.equal(await page.locator('.bulk-tile').count(), 0);
            await page.getByRole('button', { name: 'List one item', exact: true }).click();
            await page.locator('.listing-layout').waitFor();
            console.log('PASS refusals say why, and no free batches leaves grouping by hand');

            // On a phone, with animations
            const phone = await newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'no-preference' });
            store.clear();
            store.set(uid, seed());
            await phone.goto(home + '#bulk');
            await phone.locator('.bulk-added').waitFor();
            await shot(phone, 'phone-sort-add');
            await phone.click('.bulk-bar [data-bulk="sort"]');
            await phone.locator('.bulk-beam').waitFor();
            await phone.waitForTimeout(900);
            const fits = () => phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
            assert.equal(await fits(), true);
            if (process.env.SHOTS) await phone.screenshot({ path: path.join(process.env.SHOTS, 'phone-sort-reading.png') });
            sorts.at(-1).done({ photoIds: ids.slice(0, 3), tag: ids[2] }, { photoIds: ids.slice(3, 6), title: 'New Balance 550 White Black Rain Cloud' });
            await phone.locator('.bulk-scan-items').waitFor();
            await phone.waitForTimeout(50);
            assert.equal(await fits(), true);
            await shot(phone, 'phone-sort-found');
            assert.equal(await phone.locator('.bulk-scan .btn').evaluate(one => one.offsetWidth - one.closest('.bulk-scan-top').offsetWidth), 0, 'the button is full width');
            await phone.locator('.bulk-main').waitFor();
            console.log('PASS on a phone, with animations');
            }

            if (part === 'interrupted') {
            const started = () => bulk.startSort('seller1').then(() => sorts.at(-1));

            // It started, but the answer got lost
            await fresh(seed());
            hook = async ({ req, res }) => req.method === 'POST' && (await started(), res.destroy(), true);
            await press();
            await title('Reading your photos');
            sorts.at(-1).done({ photoIds: ids });
            await page.locator('.bulk-main').waitFor();
            // And is over by the time the page asks
            await fresh(seed());
            hook = async ({ req, res }) => req.method === 'POST' && ((await started()).done({ photoIds: ids }), await new Promise(done => setTimeout(done, 50)), res.destroy(), true);
            await press();
            await page.locator('.bulk-pile-box').waitFor();
            // Nothing answers at all
            await fresh(seed());
            hook = ({ req, res, isPhoto }) => !isPhoto && req.method !== 'PUT' && (res.destroy(), true);
            await press();
            await message("We can't reach Hexxo right now.");
            assert.equal(await page.evaluate(() => document.querySelector('.bulk').inert), false);
            console.log('PASS a lost start: it looks before saying anything');

            // A request that is never answered doesn't hold up the screen
            await fresh(seed());
            await page.evaluate(() => { const real = AbortSignal.timeout.bind(AbortSignal); AbortSignal.timeout = ms => real(ms / 100); });
            let hung = 0;
            hook = ({ req }) => ['GET', 'POST'].includes(req.method) && !req.path.startsWith('/labels') && hung++ < 1 && new Promise(() => {});
            await press();
            await message("We couldn't start sorting.");
            let one = await sort();
            hung = 0;
            for (let i = 0; i < 40 && hung < 2; i++) await page.waitForTimeout(50);
            assert.ok(hung > 1, 'it asks again');
            one.done({ photoIds: ids });
            await page.locator('.bulk-main').waitFor();
            console.log('PASS requests that are never answered');

            // Logged in as someone else, or out: says so and stops asking
            for (const [change, words] of [['switchAccount', 'You switched accounts.'], ['logOut', "You're logged out."]]) {
                await fresh(seed());
                await sort();
                await page.evaluate(name => window[name](), change);
                await message(words);
                await scan.getByRole('button', { name: 'Cancel' }).click();
                await message(words);
            }
            await fresh(seed());
            await page.evaluate(() => window.switchAccount());
            await page.getByRole('button', { name: 'Remove photo 1', exact: true }).click();
            await message('You switched accounts.');
            await press();
            await page.waitForTimeout(100);
            await message('You switched accounts.');
            console.log('PASS another account: says so, and Sort says it again');

            // "Cancelled" only when it was. Another tab posted what was found, before this one asked.
            const slowly = ({ req }) => req.method === 'GET' && new Promise(done => setTimeout(done, 1500));
            await fresh(seed());
            one = await sort();
            hook = slowly;
            one.done({ photoIds: ids });
            await page.waitForTimeout(100);
            store.set(uid, { ...desk(), items: [], rev: desk().rev + 1 });
            await scan.getByRole('button', { name: 'Cancel' }).click();
            await page.locator('.bulk-drop').waitFor();
            assert.doesNotMatch(await page.locator('.bulk-toast').textContent(), /cancelled/);
            await page.locator('.bulk-free').filter({ hasText: '2 free batches left' }).waitFor();
            // It had already failed
            await fresh(seed());
            one = await sort();
            hook = slowly;
            one.fail();
            await page.waitForTimeout(100);
            await scan.getByRole('button', { name: 'Cancel' }).click();
            await failed.waitFor();
            assert.doesNotMatch(await page.locator('.bulk-toast').textContent(), /cancelled/);
            // Cancelled and grouped by hand in another tab: nothing was "found"
            await fresh(seed());
            await sort();
            await bulk.cancelSort('seller1');
            await bulk.save('seller1', { rev: desk().rev, ship: 'own', unsorted: [], items: [{ ...item, photoIds: ids }] });
            await page.locator('.bulk-waiting').waitFor();
            assert.equal(hash(), '#bulk');
            console.log('PASS never says cancelled or found when it was not');

            // It failed while the seller was on the one-item form
            await fresh(seed());
            one = await sort();
            await page.click('.bulk > .bulk-back');
            await page.locator('.listing-layout').waitFor();
            one.fail();
            await page.waitForTimeout(500);
            await page.click('.bulk-card');
            await failed.waitFor();
            assert.equal(await page.locator('.bulk-added').isVisible(), true);
            await go('#bulk');
            await failed.waitFor();
            await page.getByRole('button', { name: 'Remove photo 1', exact: true }).click();
            await failed.waitFor({ state: 'hidden' });
            console.log('PASS a failure is still told later');

            // Back and Forward while it is starting: no other screen, so nothing to type and lose
            await fresh(seed({ items: [item] }));
            await page.click('.bulk-hand');
            await page.locator('.bulk-group').waitFor();
            await page.goBack();
            await page.locator('.bulk-added').waitFor();
            let release;
            hook = ({ req }) => req.method === 'POST' && new Promise(done => { release = () => done(false); });
            await press();
            while (!release) await page.waitForTimeout(20);
            await page.goForward();
            await page.waitForTimeout(100);
            assert.deepEqual([await page.locator('.bulk-group').isVisible(), await page.evaluate(() => document.querySelector('.bulk').inert)], [false, true]);
            release();
            await title('Reading your photos');
            // The link back is only there when it leads somewhere
            assert.deepEqual([hash(), await page.locator('.bulk > .bulk-back').isVisible()], ['#bulk-group', false]);
            await page.goBack();
            await page.locator('.bulk > .bulk-back').waitFor();
            sorts.at(-1).done({ photoIds: ids });
            await page.locator('.bulk-main').waitFor();

            // Started elsewhere while this one is on the items: no extra steps for Back
            await fresh(seed({ items: [item] }), '#bulk-review');
            const steps = await page.evaluate(() => history.length);
            await bulk.startSort('seller1');
            await page.locator('[data-field="price"]').fill('40');
            await title('Reading your photos');
            sorts.at(-1).done({ photoIds: ids });
            await page.locator('.bulk-main').waitFor();
            assert.equal(await page.evaluate(() => history.length), steps);
            console.log('PASS Back and Forward while sorting');
            }
        }

        if (part === 'match') {
            const id = name => name.padEnd(20, '0');
            const CATALOG_PICTURE = 'https://images.stockx.com/panda.jpg';
            let hasPicture = true;
            const showPicture = on => on.route(CATALOG_PICTURE, route => hasPicture ? route.fulfill({ contentType: 'image/jpeg', body: PICTURE }) : route.abort());
            await showPicture(page);
            const facts = { title: '<b>Nike</b> Dunk Low Panda', brand: 'Nike', category: 'women-sneakers', size: '11.5', description: 'Nike Dunk Low Panda. Style code DD1391-100.' };
            const seen = { title: 'White sneakers', brand: '', category: 'men-sneakers', size: '10', description: 'A pair of sneakers.' };
            const filledWith = (from, values) => Object.fromEntries(Object.entries(values).filter(([, value]) => value).map(([field, value]) => [field, { from: field === 'size' ? 'tag' : from, value }]));
            const match = { sku: 'DD1391-100', proof: null, image: CATALOG_PICTURE, facts };
            const maybe = { ...item, ...seen, id: id('maybe'), photoIds: [id('m1'), id('m2')], match, filled: filledWith('ai', seen) };
            const sure = { ...item, ...facts, id: id('sure'), photoIds: [id('s1'), id('s2')], match: { ...match, proof: id('s2') }, filled: filledWith('catalog', facts) };
            const unknown = { ...item, ...seen, id: id('unknown'), photoIds: [id('u1')], filled: filledWith('ai', seen), why: 'We read style code <i>AB</i>.' };
            const mine = { ...item, title: '', id: id('mine'), photoIds: [id('h1')] };
            const start = (...items) => fresh({ rev: 1, ship: 'own', unsorted: [], items, updatedAt: 1 }, '#bulk-review');
            const box = one => page.locator(`[data-item="${one.id}"]`);
            const toggle = async one => { await pause(page); await box(one).locator('.bulk-row').click(); await box(one).locator('.bulk-body').waitFor(); };
            const pill = one => box(one).locator('.bulk-pill').textContent();
            const note = () => page.locator('.bulk-about').innerText();
            const press = async name => { await pause(page); await page.getByRole('button', { name, exact: true }).click(); };
            const values = () => page.locator('.bulk-body').evaluate(body => ['title', 'brand', 'category', 'size', 'description'].map(name => body.querySelector(`[data-field="${name}"]`)?.value ?? null));
            const sources = () => page.locator('.bulk-body').evaluate(body => ['title', 'brand', 'category', 'size', 'description'].map(name => body.querySelector(`[data-source="${name}"]`).textContent.split(' ').pop()).join(' '));
            const sizeTick = page.locator('.bulk-check').filter({ hasText: /This (wo)?men's size is right/ }), check = page.locator('.bulk-check').filter({ hasText: 'I checked these' });
            const set = (name, value) => page.locator(`.bulk-body [data-field="${name}"]`)[/category|size|condition/.test(name) ? 'selectOption' : 'fill'](value);

            // Each kind of item says what we know about it
            await start(maybe, sure, unknown, mine);
            assert.deepEqual([await pill(maybe), await pill(sure), await pill(unknown), await pill(mine)], ['Is this it?', 'Found, add details', '⚠ Needs review', '⚠ Needs review']);
            assert.match(await note(), /^Is this it\?/);
            assert.equal(await page.locator('.bulk-compare p b').textContent(), facts.title);
            assert.deepEqual(await page.locator('.bulk-compare img').evaluateAll(all => all.map(one => one.naturalWidth > 0)), [true, true]);
            assert.deepEqual([await check.count(), await sizeTick.isVisible(), await sources()], [0, true, 'suggestion  suggestion tag suggestion']);
            await shot(page, 'match-maybe');
            await toggle(sure);
            assert.match(await note(), /^Matched by style code DD1391-100/);
            assert.deepEqual([await check.count(), await sources()], [0, 'catalog catalog catalog tag catalog']);
            await shot(page, 'match-sure');
            await toggle(unknown);
            assert.match(await note(), /^We couldn't match this item\s+We read style code <i>AB<\/i>\./);
            assert.equal(await check.count(), 1);
            await shot(page, 'match-unknown');
            await toggle(mine);
            assert.match(await note(), /^You made this item yourself/);
            assert.equal(await sizeTick.isVisible(), false);
            console.log('PASS each item says what we know about it, and where its details came from');

            // Yes brings the catalog's details, keeps what the seller typed, and Undo puts it all back
            await start(maybe, mine);
            await set('description', 'My own words');
            await press("Yes, that's it");
            assert.match(await note(), /^You confirmed this product/);
            assert.equal(await page.evaluate(() => document.activeElement.className), 'bulk-about', 'the keyboard goes to what changed');
            assert.deepEqual([await values(), await sources()], [[facts.title, 'Nike', 'women-sneakers', '11.5', 'My own words'], 'catalog catalog catalog tag ']);
            assert.equal(await box(maybe).locator('.bulk-need').textContent(), 'Still needs: confirm size, condition, price');
            await shot(page, 'match-yes');
            assert.equal((await sizeTick.textContent()).trim(), "This women's size is right");
            assert.deepEqual(await sizeTick.evaluate(one => [one.firstElementChild.offsetWidth, one.firstElementChild.offsetHeight]), [20, 20]);
            await saved();
            assert.deepEqual([desk().items[0].answer, desk().items[0].title], ['yes', facts.title]);
            await set('price', '90');
            await press('Undo');
            await page.locator('.bulk-maybe').waitFor();
            assert.deepEqual([await values(), await sources(), await page.inputValue('.bulk-body [data-field="price"]')], [['White sneakers', '', 'men-sneakers', '10', 'My own words'], 'suggestion  suggestion tag ', '90']);
            await saved();
            assert.deepEqual([desk().items[0].answer, desk().items[0].size], [null, '10']);
            await go('#bulk-review'); // After a refresh too
            await press("Yes, that's it");
            assert.deepEqual(await values(), [facts.title, 'Nike', 'women-sneakers', '11.5', 'My own words']);
            await pause(page); await sizeTick.click();
            await set('condition', 'like new');
            assert.equal(await pill(maybe), 'Ready to post');
            await saved();
            store.set('userProfiles/seller1', { firstName: 'Jordan', lastName: 'Lee', shipping: { phoneNumber: '5555550123' } });
            const posted = await bulk.postItem('seller1', maybe.id);
            assert.deepEqual([posted.ok, store.get(`listings/${maybe.id}`)?.styleCode, store.get(`listings/${maybe.id}`)?.size], [true, 'DD1391-100', '11.5'], 'the page and the server agree it is ready');
            console.log('PASS yes fills in the product, Undo takes it back, and it can be posted');

            // Undo leaves what was typed after the yes
            await start(maybe);
            await press("Yes, that's it");
            await set('title', 'Typed after');
            await press('Undo');
            await page.locator('.bulk-maybe').waitFor();
            assert.deepEqual((await values()).slice(0, 3), ['Typed after', '', 'men-sneakers']);

            // No keeps what the AI saw and asks for a review
            await start(maybe);
            await press("No, it isn't");
            assert.match(await note(), /^You said this isn't <b>Nike<\/b> Dunk Low Panda/);
            assert.deepEqual([await values(), await pill(maybe), await check.count()], [['White sneakers', '', 'men-sneakers', '10', 'A pair of sneakers.'], '⚠ Needs review', 1]);
            await press('It is this product'); // They changed their mind
            assert.match(await note(), /^You confirmed this product/);
            assert.deepEqual(await values(), Object.values(facts));
            // A match we were sure of can be wrong too, and so can a yes
            await start(sure);
            await press('Not this product?');
            assert.deepEqual([await values(), await sources()], [['', '', '', null, ''], '    ']);
            await press('Undo');
            assert.match(await note(), /^Matched by style code/);
            assert.deepEqual(await values(), Object.values(facts));
            // Undo never puts a women's size on a men's shoe
            await start({ ...sure, sizeOk: true });
            await press('Not this product?');
            await set('category', 'men-sneakers');
            await press('Undo');
            assert.deepEqual([(await values()).slice(2, 4), await box(sure).locator('.bulk-need').textContent()], [['men-sneakers', ''], 'Still needs: size, condition, price']);
            await start(maybe);
            await press("Yes, that's it");
            await set('size', '8');
            await press('Undo');
            await page.locator('.bulk-maybe').waitFor();
            assert.deepEqual([(await values()).slice(2, 4), /confirm size/.test(await box(maybe).locator('.bulk-need').textContent())], [['men-sneakers', '10'], true]);
            await start(maybe);
            await press("Yes, that's it");
            await press('Not this product?');
            assert.deepEqual(await values(), Object.values(seen));
            await saved();
            assert.equal(desk().items[0].answer, 'no');
            console.log('PASS no takes the product off, from any match');

            // The size on the tag needs a tick. One the seller picks doesn't.
            await start(maybe);
            await press("No, it isn't");
            const need = () => box(maybe).locator('.bulk-need').textContent();
            assert.match(await need(), /confirm size/);
            await set('size', '9');
            await set('size', '10');
            assert.doesNotMatch(await need(), /confirm size/, 'they picked it');
            await start(maybe);
            await pause(page); await sizeTick.click();
            assert.doesNotMatch(await need(), /confirm size/);
            await set('size', '9');
            assert.deepEqual([await sizeTick.isVisible(), /confirm size/.test(await need())], [false, false]);
            await set('size', '10');
            assert.deepEqual([await sizeTick.locator('input').isChecked(), /confirm size/.test(await need())], [true, false]);
            await set('category', 'women-sneakers');
            assert.match(await need(), / brand, size,/, "it was a men's 10");
            console.log('PASS the size read from a tag needs a tick');

            // Removed and brought back, or without the photo its code was on
            await start(sure, mine);
            await press('Remove item');
            await saved();
            await press('Undo');
            await saved();
            await go('#bulk-review');
            assert.equal(await pill(sure), 'Found, add details', 'the server still knows what it is');
            await pause(page); await page.click(`[data-pick="${id('s2')}"]`);
            await press('Take out');
            assert.match(await note(), /^The style code photo isn't in this item anymore/);
            assert.equal(await check.count(), 1);
            // No catalog picture, or one that won't load
            for (const image of [null, CATALOG_PICTURE]) {
                hasPicture = false;
                await start({ ...maybe, match: { ...match, image } });
                await page.locator('.bulk-no-picture').waitFor();
            }
            hasPicture = true;
            console.log('PASS a match survives Undo, and a missing catalog photo');

            const phone = await newPage({ viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
            await showPicture(phone);
            for (const [name, one] of [['sure', sure], ['maybe', maybe]]) {
                store.set('bulkDesks/seller1', { rev: 1, ship: 'own', unsorted: [], items: [one], updatedAt: 1 });
                await phone.goto('about:blank');
                await phone.goto(home + '#bulk-review');
                await pause(phone); await phone.locator('.bulk-row').tap();
                await phone.locator('.bulk-about').waitFor();
                assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'wider than the phone');
                assert.deepEqual(await phone.locator('.bulk-body button:visible').evaluateAll(all => all.filter(one => one.offsetHeight < 44).map(one => one.textContent)), []);
                await shot(phone, `phone-match-${name}`);
            }
            // Labels stay on one line, so boxes side by side line up
            for (const width of [320, 360]) {
                await phone.setViewportSize({ width, height: 740 });
                const tall = await phone.locator('.bulk-body [data-source]').evaluateAll(all => all.filter(one => one.offsetHeight && one.getBoundingClientRect().bottom > one.parentElement.getBoundingClientRect().bottom + 2).map(one => one.parentElement.textContent));
                assert.deepEqual(tall, [], `${width} wide`);
                assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width} wide`);
            }
            // After a yes, what it says is on the screen
            await phone.setViewportSize({ width: 375, height: 500 });
            store.set('bulkDesks/seller1', { rev: 1, ship: 'own', unsorted: [], items: [maybe], updatedAt: 1 });
            await phone.goto('about:blank');
            await phone.goto(home + '#bulk-review');
            await pause(phone); await phone.locator('.bulk-row').tap();
            await pause(phone); await phone.locator('[data-do="yes"]').evaluate(one => one.scrollIntoView({ block: 'start' }));
            await phone.locator('[data-do="no"]').scrollIntoViewIfNeeded();
            await phone.evaluate(() => document.querySelector('[data-do="yes"]').click());
            await phone.getByText('You confirmed this product').waitFor();
            const { y, height } = await phone.locator('.bulk-about').boundingBox(), bar = await phone.locator('.bulk-one-top').boundingBox();
            assert.ok(y >= bar.y + bar.height && y + height <= 500, `the note is at ${y}, the bar ends at ${bar.y + bar.height}`);
            await pause(phone);
            console.log('PASS on a phone');
        }

        if (part === 'review') {
            const ids = Array.from({ length: 6 }, (_, i) => `r${i}x`.padEnd(20, '0'));
            const waiting = (n, extra) => ({ ...item, title: '', id: `n${n}x`.padEnd(20, '0'), photoIds: [ids[n]], ...extra });
            const seed = (...extra) => ({ rev: 1, ship: 'own', unsorted: ids.slice(3), items: [0, 1, 2].map(n => waiting(n, extra[n])), updatedAt: 1 });
            const box = n => page.locator('.bulk-item').nth(n);
            const set = (name, value) => page.locator(`[data-field="${name}"]`)[/category|size|condition|color/.test(name) ? 'selectOption' : 'fill'](value);
            const pill = async n => (await box(n).locator('.bulk-pill').textContent()).replace('⚠ ', '');
            const need = n => box(n).locator('.bulk-need').textContent();
            const isOpen = () => page.locator('.bulk-item').evaluateAll(all => all.findIndex(one => one.matches('.bulk-open-item')));
            const full = { title: 'Nike Dunk', brand: 'Nike', category: 'men-sneakers', size: '10.5', condition: 'like new', price: 110, description: 'Worn twice', checked: true };

            // From grouping, one item is filled in until it is ready
            await fresh(seed());
            await page.click('.bulk-hand');
            await page.getByRole('button', { name: "I'm done" }).click();
            await page.getByRole('heading', { name: '3 items from your photos' }).waitFor();
            assert.deepEqual([await isOpen(), await pill(0)], [0, 'Needs review']);
            assert.equal(await need(0), 'Still needs: title, brand, category, condition, price, description, your review');
            await set('title', '<b>"Nike" Dunk</b>');
            await set('brand', 'Nike');
            assert.equal(await page.locator('#bulk-size-' + waiting(0).id).isDisabled(), true);
            await page.locator('[data-field="category"]').focus();
            await set('category', 'men-sneakers');
            assert.equal(await page.evaluate(() => document.activeElement.dataset.field ?? ''), 'category', 'the keyboard stays there');
            await set('size', '10.5');
            await set('condition', 'like new');
            await set('price', '-5');
            assert.match(await need(0), /: price, description, your review/);
            await saved();
            assert.equal(await page.locator('.bulk-message').textContent(), '', 'the server would refuse a price below zero');
            await set('price', '110.5');
            assert.equal(await page.inputValue('[data-field="quantity"]'), '1', 'one, unless the seller says so');
            for (const wrong of ['0', '-2', '1.5', '']) {
                await set('quantity', wrong);
                assert.match(await need(0), /: quantity, description, your review/, wrong);
                await saved();
                assert.deepEqual([desk().items[0].quantity, await page.locator('.bulk-message').textContent()], [null, ''], `${wrong}: half-filled is still saved`);
                await set('quantity', '2');
                await saved();
            }
            await set('quantity', '3');
            await set('description', 'Worn twice');
            await page.locator('.bulk-optional summary').click();
            await set('color', 'black');
            assert.equal(await need(0), 'Still needs: your review');
            await shot(page, 'review');
            // Other stylesheets shrink inputs and stretch checkboxes
            const shape = on => on.locator('.bulk-body').evaluate(body => [
                ...[...body.querySelectorAll('.bulk-fields [data-field]')].filter(one => one.offsetWidth !== one.parentElement.offsetWidth || !parseFloat(getComputedStyle(one).borderWidth)).map(one => one.dataset.field),
                body.querySelector('[data-field="checked"]').offsetWidth, body.querySelector('[data-field="checked"]').parentElement.scrollWidth <= body.offsetWidth]);
            assert.deepEqual(await shape(page), [20, true]);
            await page.locator('.bulk-check:visible', { hasText: 'I checked' }).click();
            assert.deepEqual([await pill(0), await need(0), await box(0).locator('.bulk-row strong').textContent()], ['Ready to post', 'Everything is filled in', '<b>"Nike" Dunk</b>']);
            await saved();
            const { title, brand, category, size, condition, price, quantity, description, color, checked } = desk().items[0];
            assert.deepEqual([title, brand, category, size, condition, price, quantity, description, color, checked], ['<b>"Nike" Dunk</b>', 'Nike', 'men-sneakers', '10.5', 'like new', 110.5, 3, 'Worn twice', 'black', true]);
            await go('#bulk-review');
            await pause(page); await box(0).locator('.bulk-row').click();
            const shown = await page.locator('[data-field]').evaluateAll(all => all.map(one => one.type === 'checkbox' ? one.checked : one.value));
            assert.deepEqual(shown, ['<b>"Nike" Dunk</b>', 'Nike', 'men-sneakers', '10.5', true, 'like new', '110.5', '3', 'Worn twice', 'black', '', true], 'all there after a refresh');
            console.log('PASS fill in an item until it is ready; it is saved, and there after a refresh');

            // A size only stays while its category has it
            await set('category', 'men-apparel');
            assert.match(await need(0), /Still needs: size/);
            await set('category', 'men-sneakers');
            assert.match(await need(0), /Still needs: size/, 'the server has dropped it too');
            await set('category', 'unisex-collectibles');
            assert.equal(await page.locator('label', { hasText: /^Type$/ }).count(), 1);
            await set('category', 'other');
            assert.equal(await page.locator('[data-field="size"]').count(), 0);
            assert.equal(await need(0), 'Everything is filled in');
            await saved();
            assert.equal(desk().items[0].size, '');
            console.log('PASS sizes follow the category');

            // Next goes to what still needs something, then round to the top, then it's done
            await fresh(seed(undefined, full), '#bulk-review');
            assert.equal(await isOpen(), 0);
            const next = page.locator('.bulk-foot [data-do="next"]');
            await pause(page); await next.click();
            assert.equal(await isOpen(), 2, 'the ready one is skipped');
            await pause(page); await next.click();
            assert.equal(await isOpen(), 0);
            await fresh(seed(full, full, full), '#bulk-review');
            assert.equal(await isOpen(), -1);
            await pause(page); await box(1).locator('.bulk-row').click();
            assert.deepEqual([await next.textContent(), await next.evaluate(one => getComputedStyle(one).backgroundColor)], ['Done', 'rgb(243, 12, 30)']);
            await pause(page); await next.click();
            assert.equal(await isOpen(), -1);
            console.log('PASS the next button skips what is ready');

            // Remove one, type in another, undo: nothing typed is lost
            await fresh(seed(full), '#bulk-review');
            assert.equal(await isOpen(), 1, 'it opens the first unfinished one');
            await pause(page); await page.click('[data-do="remove"]');
            await page.locator('.bulk-toast').filter({ hasText: 'Item removed' }).waitFor();
            await saved();
            assert.deepEqual([desk().items.length, desk().unsorted.length], [2, 4]);
            assert.equal(await page.locator('.bulk-loose h3').textContent(), "4 photos aren't in an item yet");
            await pause(page); await box(0).locator('.bulk-row').click();
            await set('title', 'Typed since');
            await pause(page); await page.click('.bulk-toast button');
            await saved();
            assert.equal(await page.evaluate(() => document.activeElement.id), 'bulk-row-' + waiting(1).id);
            assert.deepEqual([desk().items.map(({ id }) => id), desk().items[0].title, desk().unsorted.length], [seed().items.map(({ id }) => id), 'Typed since', 3]);
            await pause(page); await page.click('.bulk-back');
            await page.locator('.bulk-group h2').waitFor();
            // The last one takes the seller back to their photos
            await fresh({ ...seed(), items: [waiting(0)] }, '#bulk-review');
            await pause(page); await page.click('[data-do="remove"]');
            await page.locator('.bulk-group h2').waitFor();
            await saved();
            assert.deepEqual([desk().items.length, desk().unsorted.length, new URL(page.url()).hash], [0, 4, '#bulk-group']);
            await pause(page); await page.click('.bulk-back');
            await page.locator('.bulk-added').waitFor();
            console.log('PASS remove an item, and undo it');

            // Another tab deletes the open one
            await fresh(seed(), '#bulk-review');
            await bulk.save('seller1', { ...desk(), items: desk().items.slice(1) });
            await set('title', 'Too late');
            await message('You changed this in another tab.');
            assert.deepEqual([await page.locator('.bulk-item').count(), await isOpen()], [2, -1]);
            // A double click on "Make this an item" must not leave the screen
            await fresh({ ...seed(), items: [] }, '#bulk-group');
            await page.getByRole('button', { name: 'Photo 1', exact: true }).click();
            await page.setViewportSize({ width: 1280, height: 420 }); // So the bar stays put, as on a phone
            const make = await page.locator('.bulk-choice .btn-primary').boundingBox();
            await page.mouse.dblclick(make.x + make.width - 20, make.y + 20);
            await saved();
            assert.deepEqual([desk().items.length, new URL(page.url()).hash], [1, '#bulk-group']);
            console.log("PASS another tab's change, and a double click");

            // Photos still uploading count towards the 40, or every later save would be refused
            await fresh({ ...seed(), unsorted: Array.from({ length: 38 }, (_, i) => `w${i}x`.padEnd(20, '0')), items: [waiting(0, { photoIds: ids.slice(0, 2) })] });
            let arrive;
            hook = ({ isPhoto }) => isPhoto && new Promise(done => { arrive = () => done(false); });
            await choose(['late.jpg']);
            while (!arrive) await page.waitForTimeout(20);
            for (const [address, button] of [['#bulk-group', 'Ungroup Item 1'], ['#bulk-review', 'Remove item']]) {
                await page.evaluate(to => { location.hash = to; }, address);
                await page.getByRole('button', { name: button }).click();
                await page.locator('.bulk-toast').filter({ hasText: 'up to 40 photos' }).waitFor();
            }
            // One that arrives while the screen is changing
            arrive();
            await fresh(seed());
            arrive = null;
            hook = ({ isPhoto }) => isPhoto && new Promise(done => { arrive = () => done(false); });
            await choose(['late.jpg']);
            while (!arrive) await page.waitForTimeout(20);
            await page.emulateMedia({ reducedMotion: 'no-preference' });
            await page.evaluate(() => { const real = document.startViewTransition.bind(document); document.startViewTransition = change => real(async () => { await new Promise(done => setTimeout(done, 3000)); change(); }); location.hash = '#bulk-review'; });
            arrive();
            await page.locator('.bulk-item').first().waitFor();
            await saved();
            assert.deepEqual([desk().unsorted.length, errors], [4, []]);
            hook = null;
            await page.emulateMedia({ reducedMotion: 'reduce' });
            console.log('PASS photos that are still uploading');

            // Leaving the page saves at once
            await fresh(seed(), '#bulk-review');
            await page.evaluate(() => {
                const real = window.setTimeout;
                window.setTimeout = (run, ms, ...rest) => real(run, ms === 800 ? 60000 : ms, ...rest);
                Object.defineProperty(document, 'hidden', { get: () => true });
            });
            await set('title', 'Last words');
            await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
            await saved();
            assert.equal(desk().items[0].title, 'Last words');
            // keepalive: the browser finishes the save after the page is gone. Really leaving can't be checked
            // here, as Playwright holds every request for a moment and the browser then drops it.
            const leave = () => page.evaluate(() => { Object.defineProperty(document, 'hidden', { get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
            const kept = () => page.evaluate(() => window.kept);
            for (const [description, expected] of [['Short', [false, true]], ['ж'.repeat(1000), [false, false]]]) {
                await fresh({ ...seed(), items: Array.from({ length: 20 }, (_, i) => ({ ...item, id: `i${i}x`.padEnd(20, '0'), photoIds: [`p${i}x`.padEnd(20, '0')], description })) }, '#bulk-review');
                await page.evaluate(() => { window.kept = []; const real = window.fetch; window.fetch = (path, options) => { if (options?.method === 'PUT') window.kept.push(!!options.keepalive); return real(path, options); }; });
                let held = 0;
                hook = ({ req }) => req.method === 'PUT' && held++ < 1 && new Promise(done => setTimeout(done, 200));
                await set('title', 'Before');
                await page.waitForFunction(() => window.kept.length === 1);
                // Only leaving can send the next one in time, not the usual wait
                await page.evaluate(() => { const real = window.setTimeout; window.setTimeout = (run, ms, ...rest) => real(run, ms === 800 ? 100000 : ms, ...rest); });
                await set('title', 'After'); // While the first is still unanswered
                await leave();
                await saved();
                assert.deepEqual([await kept(), desk().items[0].title], [expected, 'After'], 'a full desk is over the limit, so it is sent the usual way');
            }
            console.log('PASS what was typed is saved when the page is left');
        }

        if (part === 'totals') {
            const id = name => name.padEnd(20, '0');
            const ready = (n, category, price, extra) => ({ ...item, title: n, brand: 'Nike', id: id(`i${n}`), photoIds: [id(`p${n}`)], category, size: { sneakers: '10', apparel: 'M' }[category.split('-')[1]] ?? '', condition: 'good', price, description: 'Worn twice', checked: true, ...extra });
            const seed = (items, ship = 'prepaid') => ({ rev: 1, ship, unsorted: [], items, updatedAt: 1 });
            const batch = () => [ready('A', 'men-sneakers', 100), ready('B', 'men-apparel', 50), ready('C', 'women-bags', 200, { price: null })];
            let zip = 10000; // Prices are remembered for 10 minutes, so each start ships from somewhere else
            const address = () => ({ address: '1 Main St', city: 'Austin', state: 'TX', zipCode: String(zip++), country: 'US' });
            const open = async (saved, profile = { shipping: address() }) => {
                await fresh(saved, '#bulk-review', profile);
                await page.locator('.bulk-post-bar').waitFor();
            };
            const total = name => page.locator(`[data-total="${name}"]`).textContent();
            const labels = text => page.waitForFunction(text => document.querySelector('[data-total="labels"]')?.textContent === text, text);
            const net = text => page.waitForFunction(text => document.querySelector('[data-total="net"]')?.textContent === text, text);
            const problem = text => page.locator('.bulk-side-problem').filter({ hasText: text }).waitFor();

            // Sneakers 2.5 lb: $5.50. Clothing 1.5 lb: $3.50.
            await open(seed(batch()));
            await labels('-$9.00');
            assert.deepEqual([await page.locator('.bulk-totals h3').textContent(), await total('sum'), await total('feeLabel'), await total('fee'), await total('regular'), await total('labelsLabel'), await total('net'), await total('note')],
                ['2 of 3 ready', '$150.00', 'Seller fee (7%)', '-$10.50', '', 'Est. label cost (2)', '$130.50', '']);
            assert.deepEqual([quotes.slice().sort(), await page.locator('.bulk-side #promoHeadline').isVisible(), await page.locator('[name="bulk-ship"]:checked').inputValue()], [[1.5, 2.5], true, 'prepaid']);
            await shot(page, 'totals');
            // Only the third kind is asked for, once it is ready
            await page.locator('[data-field="price"]').fill('200');
            await labels('-$15.50');
            assert.deepEqual([await total('sum'), await total('net'), quotes.length], ['$350.00', '$310.00', 3]);
            // Two bags are two sales, so two fees and two labels
            await page.locator('[data-field="quantity"]').fill('2');
            await labels('-$22.00');
            assert.deepEqual([await total('sum'), await total('fee'), await total('labelsLabel'), await total('net'), await page.locator('.bulk-totals h3').textContent(), quotes.length],
                ['$550.00', '-$38.50', 'Est. label cost (4)', '$489.50', '3 of 3 ready', 3]);
            await page.locator('[data-field="quantity"]').fill('1');
            await labels('-$15.50');
            console.log('PASS totals: ready items, the fee, and what their labels cost');

            // The same shipping cards as on the one-item form, plus one line about the batch
            const cards = where => page.locator(`${where} .shipping-btn-container`).evaluateAll(all => all.map(one => [...one.querySelectorAll('label, .shipping-pill, .shipping-note, .shipping-cost')].map(part => part.textContent).filter(text => !text.startsWith('For a batch'))));
            assert.deepEqual(await cards('.bulk-ship'), await cards('#shipping-info'));
            assert.equal((await cards('.bulk-ship')).length, 2);
            const looks = where => page.locator(`${where} .shipping-btn-container`).evaluateAll(all => all.map(one => { const { borderColor, backgroundColor, borderRadius } = getComputedStyle(one); return [borderColor, backgroundColor, borderRadius, getComputedStyle(one.querySelector('label')).color]; }));
            await page.waitForTimeout(250); // Its colors fade in
            const [on, off] = await looks('.bulk-ship');
            assert.deepEqual([on[0], on[3], off[3]], ['rgb(220, 38, 38)', 'rgb(220, 38, 38)', 'rgb(26, 26, 26)']);
            await page.locator('.bulk-ship .shipping-note').last().click({ force: true }); // Anywhere on the card
            await labels('$0.00');
            await page.locator('.bulk-ship .shipping-pill').click({ force: true });
            await labels('-$15.50');

            // One item its own way, then the whole batch
            await page.locator('.bulk-optional summary').click();
            await page.locator('[data-field="ship"]').selectOption('own');
            await labels('-$9.00');
            await page.locator('[name="bulk-ship"][value="own"]').click();
            await labels('$0.00');
            assert.deepEqual([await total('labelsLabel'), await total('net')], ['Est. label cost', '$325.50']);
            await page.locator('[data-field="ship"]').selectOption('prepaid');
            await labels('-$6.50');
            await saved();
            assert.deepEqual([desk().ship, desk().items.map(({ ship }) => ship)], ['own', ['', '', 'prepaid']]);
            await go('#bulk-review');
            await labels('-$6.50');
            assert.equal(await page.locator('[name="bulk-ship"]:checked').inputValue(), 'own');
            // A different title too, or this page's own "prepaid" would be the same save
            await bulk.save('seller1', { ...desk(), ship: 'prepaid', items: desk().items.map(one => ({ ...one, title: `${one.title}!` })) });
            // In one go, or a slow computer saves in between
            await page.evaluate(() => ['prepaid', 'own'].forEach(value => document.querySelector(`[name="bulk-ship"][value="${value}"]`).click()));
            await message('You changed this in another tab.');
            assert.equal(await page.locator('[name="bulk-ship"]:checked').inputValue(), 'prepaid', "another tab's choice shows");
            console.log('PASS shipping for the batch and for one item is saved');

            // Nowhere to ship from
            await open(seed(batch()), {});
            await problem('Add your shipping address');
            assert.deepEqual([await total('labels'), await total('net')], ['—', '—']);
            await shot(page, 'totals-address');
            await page.getByRole('button', { name: "I've added it" }).click();
            await page.waitForTimeout(100);
            await problem('Add your shipping address');
            store.set('userProfiles/seller1', { shipping: address() });
            await page.getByRole('button', { name: "I've added it" }).click();
            await net('$130.50');
            assert.deepEqual([await page.locator('.bulk-side-problem').isVisible(), await page.evaluate(() => document.activeElement.value)], [false, 'prepaid']);
            // No price for one kind: no total either, or it would look better than it is
            await open(seed(batch()));
            await labels('-$9.00');
            quoting = async ({ weight }) => { if (weight.value === 3) throw new Error('down'); };
            await page.locator('[data-field="price"]').fill('200');
            await problem("We couldn't get label prices");
            assert.deepEqual([await total('labels'), await total('net')], ['—', '—']);
            const asked = quotes.length;
            for (const price of ['', '90', '', '80', '200']) { await page.locator('[data-field="price"]').fill(price); await page.waitForTimeout(60); }
            await page.getByRole('button', { name: 'Try again' }).click();
            await problem('Still no luck.');
            assert.equal(quotes.length, asked + 1);
            await page.locator('[data-field="title"]').fill('Typing on');
            await page.waitForTimeout(60);
            assert.equal(quotes.length, asked + 1, 'typing must not ask again and again');
            quoting = async () => {};
            await page.getByRole('button', { name: 'Try again' }).click();
            await net('$310.00');
            console.log('PASS no address, or no prices: it says so, and can be tried again');

            // Fee offers
            const fees = async (offer, items = batch().slice(0, 2)) => {
                promotion = offer && { enrollmentOpen: false, ...offer };
                await open(seed(items, 'own'));
                await page.waitForFunction(() => document.querySelector('[data-total="fee"]').textContent !== '—');
                return [await total('feeLabel'), await total('regular'), await total('fee'), await total('net'), await total('note')];
            };
            const note = 'Payment processing fees still apply.';
            assert.deepEqual(await fees({ remainingCents: 1000000 }), ['Seller fee (0%)', '$10.50', '$0.00', '$150.00', note]);
            assert.deepEqual(await fees({ remainingCents: 10000 }), ['Seller fee (7% above $100.00)', '$10.50', '-$3.50', '$146.50', note]);
            assert.deepEqual(await fees({ codeWaiver: true, remainingCents: 0 }), ['Seller fee (0% on one sale)', '$10.50', '-$7.00', '$143.00', note]);
            // Several of one item: the offer covers them one sale at a time
            const five = [ready('A', 'men-sneakers', 100, { quantity: 5 })];
            assert.deepEqual(await fees({ remainingCents: 25000 }, five), ['Seller fee (7% above $250.00)', '$35.00', '-$17.50', '$482.50', note]);
            assert.deepEqual(await fees({ codeWaiver: true, remainingCents: 0 }, five), ['Seller fee (0% on one sale)', '$35.00', '-$28.00', '$472.00', note]);
            // The cheapest one sells first, however many there are of it
            const mixed = [ready('A', 'men-sneakers', 100), ready('B', 'men-apparel', 50, { quantity: 5 })];
            assert.deepEqual(await fees({ codeWaiver: true, remainingCents: 0 }, mixed), ['Seller fee (0% on one sale)', '$24.50', '-$21.00', '$329.00', note]);
            assert.deepEqual(await fees({ remainingCents: 30000 }, mixed), ['Seller fee (7% above $300.00)', '$24.50', '-$3.50', '$346.50', note]);
            assert.equal((await fees({ remainingCents: 1000000 }, [ready('A', 'men-sneakers', 100, { quantity: 1e9 })]))[2], '-$6,999,999,300.00', 'a huge one is worked out at once');
            assert.deepEqual(await fees(null), ['Seller fee (7%)', '', '-$10.50', '$139.50', 'Showing standard fees. Any eligible waiver will apply at checkout.']);
            // The one-item form's price says nothing about this batch
            promotion = { enrollmentOpen: false, remainingCents: 1000000 };
            store.set('bulkDesks/seller1', seed(batch(), 'own'));
            await go();
            await page.locator('.bulk-card').waitFor();
            await page.fill('#price', '100');
            await page.locator('#promoSavings').filter({ hasText: 'You save $7.00 on this sale.' }).waitFor();
            await page.evaluate(() => { location.hash = '#bulk-review'; });
            await page.locator('.bulk-side #promoHeadline').waitFor();
            await page.locator('.bulk-side #promoSavings').filter({ hasText: 'Applied automatically at checkout.' }).waitFor();
            await page.evaluate(() => { location.hash = ''; });
            await page.locator('#pricing-info #promoSavings').filter({ hasText: 'You save $7.00 on this sale.' }).waitFor();
            // Back and Forward faster than the screens can change
            await page.emulateMedia({ reducedMotion: 'no-preference' });
            await page.click('.bulk-card');
            await page.locator('.bulk-side, .bulk-start').first().waitFor();
            await page.evaluate(() => new Promise(done => { addEventListener('popstate', () => { history.forward(); setTimeout(done, 5000); }, { once: true }); history.back(); }));
            await page.goBack();
            await page.locator('#pricing-info #zeroFeePromo').waitFor();
            await page.emulateMedia({ reducedMotion: 'reduce' });
            console.log('PASS fee offers, and the banner goes back to the form');

            // Nothing is asked of the carriers until the seller is on this screen
            store.set('bulkDesks/seller1', seed([ready('Z', 'men-hats', 20, { size: 'M' })]));
            await go();
            await page.locator('.bulk-card').waitFor();
            await page.waitForTimeout(200);
            assert.equal(quotes.filter(weight => weight === 0.5).length, 0);
            // Every width: nothing wider than the screen, and the column drops below the items
            for (const [width, side] of [[1280, true], [961, true], [900, false], [390, false]]) {
                await page.setViewportSize({ width, height: 844 });
                await open(seed(batch()));
                const [main, column] = await Promise.all(['.bulk-main', '.bulk-side'].map(one => page.locator(one).boundingBox()));
                if (width > 390) assert.deepEqual([column.x > main.x + main.width, column.y >= main.y + main.height, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)], [side, !side, true], String(width));
                if (width === 390) {
                    assert.deepEqual([await page.locator('.bulk-totals').isVisible(), await page.locator('[data-bulk="post"]').isVisible()], [false, true], 'they wait for the last look');
                    await pause(page); await page.locator('.bulk-row').first().click();
                    await page.locator('.bulk-body').waitFor();
                    assert.equal(await page.locator('.bulk-side').isVisible(), false, 'an open item has the screen to itself');
                }
            }
            console.log('PASS no early price checks, and it fits every width');
        }

        if (part === 'posting' || part === 'results') {
            const id = name => name.padEnd(20, '0');
            const ready = (n, category, price, extra) => ({ ...item, title: n, brand: 'Nike', id: id(`i${n}`), photoIds: [id(`p${n}`)], category, size: { sneakers: '10', apparel: 'M' }[category.split('-')[1]] ?? '', condition: 'like new', price, description: 'Worn twice', checked: true, ...extra });
            const batch = () => [ready('A', 'men-sneakers', 100), ready('B', 'men-apparel', 50, { ship: 'own' }), ready('C', 'women-bags', 200, { price: null })];
            let zip = 20000;
            let rev = 0; // Never the same twice, or a late save from the page before would land on this desk
            const address = () => ({ address: '1 Main St', city: 'Austin', state: 'TX', zipCode: String(zip++), country: 'US', phoneNumber: '5555550123' });
            const open = async (items, { ship = 'prepaid', profile = { firstName: 'Jordan', lastName: 'Lee', shipping: address() }, at = '#bulk-review', unsorted = [], on = page } = {}) => {
                hook = null;
                quoting = async () => {};
                dearer = 0;
                posts.length = 0;
                await on.goto('about:blank');
                store.clear();
                store.set('userProfiles/seller1', profile);
                store.set('bulkDesks/seller1', { rev: rev += 100, ship, unsorted, items, updatedAt: 1 });
                await on.goto(home + at);
                await on.locator(at === '#bulk-review' ? '.bulk-count' : '.bulk h2:visible').first().waitFor();
                await pause(on);
            };
            const posts = [];
            // answer: what to do with the nth ask for this item
            const onPost = answer => { hook = async one => {
                const which = one.req.path.match(/^\/items\/i(\w+?)0+\/post$/)?.[1];
                if (!which) return false;
                posts.push(which);
                return answer?.(which, posts.filter(name => name === which).length, one);
            }; };
            const bar = name => page.locator(`[data-bulk="${name}"]:visible`);
            const press = async name => { await pause(page); await bar(name).click(); };
            const look = async (on = page) => { await pause(on); await on.locator('.bulk-post-bar [data-bulk="post"]').click(); await on.locator('.bulk-look').waitFor(); await on.waitForFunction(() => !document.querySelector('[data-bulk="confirm"]').disabled); await pause(on); };
            const done = async (text, on = page) => {
                await on.locator('.bulk-done h2').filter({ hasText: text }).waitFor();
                await on.waitForTimeout(100); // A browser scrolls back a moment later
                assert.ok((await on.locator('.bulk-done h2').boundingBox()).y >= 0, 'in view');
            };
            const listed = () => [...store.keys()].filter(key => key.startsWith('listings/')).map(key => key.slice(9).replace(/0+$/, '')).sort();
            const rows = where => page.locator(`${where} .bulk-line-item`).evaluateAll(all => all.map(one => [...one.querySelectorAll('b, small, strong')].map(part => part.textContent).join(' | ')));
            const hash = () => new URL(page.url()).hash;

            if (part === 'posting') {
                // The last look: what goes live, for how much, and what its label costs
                await open(batch().map((one, i) => ({ ...one, quantity: i ? 1 : 2, brand: one.title === 'B' ? 'Corteiz' : 'Nike' })));
                assert.equal(await bar('post').textContent(), 'Post all ready (2)');
                await look();
                onPost();
                assert.deepEqual([await page.locator('.bulk-look h2').textContent(), await page.locator('.bulk-look > p').first().textContent(), await rows('.bulk-look'), await bar('confirm').textContent(), await page.locator('.bulk-main').isVisible(), hash()],
                    ['Post 2 listings?', 'Buyers will see them right away. Your other item stays here to finish.', ['A | Size 10 · Like new · Quantity 2 · Prepaid label $5.50 each | $100.00 each', 'B | Size M · Like new · Ship it yourself | $50.00'], 'Post 2 listings', false, '#bulk-post']);
                assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Post 2 listings?');
                await shot(page, 'look');
                await page.locator('[name="bulk-ship"][value="own"]').click();
                assert.match((await rows('.bulk-look'))[0], /Ship it yourself/);
                await page.locator('[name="bulk-ship"][value="prepaid"]').click();
                await press('confirm');
                await done('2 listings are live');
                assert.deepEqual([listed(), desk().items.map(({ title }) => title), await rows('.bulk-done'), await page.locator('.bulk-count').textContent(), hash(), await page.locator('.bulk-message').textContent()],
                    [['iA', 'iB'], ['C'], ['A | Size 10 · Like new · Quantity 2 · Prepaid label $5.50 each | $100.00 each', 'B | Size M · Like new · Ship it yourself | $50.00'], '1 left to finish', '#bulk-review', '']);
                assert.deepEqual(['A', 'B'].map(name => store.get(`listings/${id(`i${name}`)}`).quantity), [2, 1]);
                assert.deepEqual([store.get(`listings/${id('iA')}`).shipping.estimateRate, store.get(`listings/${id('iB')}`).shipping], [5.5, '']);
                assert.equal(await page.evaluate(() => document.activeElement.textContent), '2 listings are live');
                assert.equal(await page.locator('.bulk-done a').first().getAttribute('href'), `/shop/product.html?id=${id('iA')}`);
                await shot(page, 'live');
                assert.deepEqual(await page.evaluate(() => {
                    document.getElementById('brand').dispatchEvent(new Event('input'));
                    return [...document.querySelectorAll('#brandOptions li')].slice(0, 3).map(({ textContent }) => textContent);
                }), ["Brands you've used", 'Corteiz', 'Streetwear'], 'the one-item form remembers a brand posted here');
                // The last one, and saving still works after the server changed the desk
                await page.locator('[data-field="price"]').fill('200');
                await saved();
                assert.equal(desk().items[0].price, 200);
                await look();
                await press('confirm');
                await done('3 listings are live');
                assert.deepEqual([desk().items, await page.locator('.bulk-count').isVisible(), await page.locator('.bulk-totals').isVisible(), await page.getByRole('link', { name: 'My listings' }).getAttribute('href')], [[], false, false, '/profile?tab=selling']);
                await shot(page, 'all-live');
                assert.equal(await page.locator('.bulk-back span').textContent(), 'Add more photos');
                await press('add-screen');
                await page.locator('.bulk-drop').waitFor();
                await page.evaluate(() => { location.hash = '#bulk-review'; });
                await page.waitForFunction(() => location.hash !== '#bulk-review');
                console.log('PASS the last look, posting, and what is left');

                // Edit, Back, and an address with nothing to post
                await open(batch());
                await look();
                await page.getByRole('button', { name: 'Edit B' }).click();
                await page.locator('.bulk-open-item').filter({ hasText: 'B' }).waitFor();
                assert.equal(hash(), '#bulk-review');
                await look();
                await press('back');
                await page.locator('.bulk-count').waitFor();
                await page.goto('about:blank');
                await page.goto(home + '#bulk-post');
                await page.locator('.bulk-look').waitFor();
                await pause(page); await page.click('.bulk-back');
                await page.locator('.bulk-count').waitFor();
                await open([batch()[2]], { at: '#bulk-post' });
                await page.locator('.bulk-count').waitFor();
                assert.deepEqual([hash(), await bar('post').textContent(), await bar('post').isDisabled()], ['#bulk-review', '0 of 1 ready', true]);
                console.log('PASS edit, back, and nothing ready');

                // With a long list: Edit brings the item into view, and the results are in view after scrolling down
                const many = 'ABCDEFGHJK'.split('').map(name => ready(name, 'men-apparel', 10));
                await open(many, { ship: 'own' });
                await page.evaluate(() => scrollTo(0, 1e6));
                await look();
                await page.getByRole('button', { name: 'Edit K' }).click();
                await page.locator('.bulk-open-item').waitFor();
                await page.waitForTimeout(100);
                assert.ok((await page.locator('.bulk-open-item').boundingBox()).y < 300);
                assert.equal(await page.evaluate(() => document.activeElement.id), `bulk-row-${id('iK')}`);
                await page.evaluate(() => scrollTo(0, 1e6));
                await look();
                onPost(which => { if (which !== 'A') return new Promise(slow => setTimeout(slow, 20, false)); });
                await press('confirm');
                await page.locator('.bulk-progress').filter({ hasText: /^Posting \d+ of 10… Keep this page open\.$/ }).waitFor();
                await done('10 listings are live');
                assert.equal((await rows('.bulk-done')).map(row => row[0]).join(''), 'ABCDEFGHJK', 'in the order they were in');

                // A double click on "Post all ready" must not post
                await page.setViewportSize({ width: 1280, height: 1200 }); // Both buttons in the same place
                for (const reducedMotion of ['reduce', 'no-preference']) {
                    await page.emulateMedia({ reducedMotion });
                    await open([batch()[0]], { ship: 'own' });
                    onPost();
                    const first = await bar('post').boundingBox();
                    await bar('post').dblclick();
                    await page.locator('.bulk-look').waitFor();
                    await page.waitForTimeout(300);
                    assert.ok(Math.abs((await bar('confirm').boundingBox()).y - first.y) < 10);
                    assert.deepEqual([posts, listed()], [[], []], reducedMotion);
                }
                await page.emulateMedia({ reducedMotion: 'reduce' });
                await page.setViewportSize({ width: 1280, height: 900 });
                await pause(page);
                await bar('confirm').dblclick();
                await done('1 listing is live');
                assert.deepEqual(posts, ['A'], 'and one on "Post" posts once');
                console.log('PASS double clicks');

                // Typed a moment ago, and Undo still showing: saved first, and Undo can't bring a posted item back
                await open([ready('A', 'men-sneakers', 100), ready('B', 'men-apparel', 50), batch()[2]], { ship: 'own' });
                await page.locator('.bulk-row').first().click(); await pause(page);
                await page.click('[data-do="remove"]');
                await page.locator('.bulk-toast button').waitFor();
                await pause(page); await page.locator('.bulk-row').first().click(); await pause(page);
                hook = async ({ req, isPhoto }) => { if (req.method === 'PUT' && !isPhoto) await new Promise(slow => setTimeout(slow, 400)); };
                await page.locator('[data-field="price"]').fill('77');
                await page.evaluate(() => document.querySelector('.bulk-post-bar [data-bulk="post"]').click());
                await page.locator('.bulk-look').waitFor(); await press('confirm');
                await done('1 listing is live');
                assert.deepEqual([store.get(`listings/${id('iB')}`).listingPrice, await page.locator('.bulk-toast button').isVisible()], [77, false]);
                console.log('PASS the newest details are posted, and Undo is gone');

                // Contact details: asked for once, on this screen, and back on the form afterwards
                USER = { ...USER, lastName: '', shipping: {} };
                await open([batch()[0]], { ship: 'own', profile: {} });
                await look();
                onPost();
                await page.locator('.bulk-look #seller-contact').waitFor();
                await shot(page, 'contact');
                assert.deepEqual(await page.locator('.bulk-look input').evaluateAll(all => all.filter(one => one.offsetWidth !== one.parentElement.offsetWidth).length), 0);
                await press('confirm');
                await page.locator('#seller-contact-error').filter({ hasText: 'Enter your last name.' }).waitFor();
                assert.deepEqual([posts, await bar('confirm').textContent()], [[], 'Post 1 listing']);
                await page.locator('#seller-last').fill('Lee');
                await page.locator('#seller-phone').fill('(555) 555-0123');
                await press('back');
                await page.evaluate(() => { location.hash = ''; });
                await page.locator('#shipping-info #seller-contact').waitFor();
                await page.evaluate(() => { location.hash = '#bulk-post'; });
                await page.locator('.bulk-look #seller-contact').waitFor();
                await press('confirm');
                await done('1 listing is live');
                assert.equal(store.get('userProfiles/seller1').shipping.phoneNumber, '5555550123');
                // The page thinks it has them, the server doesn't
                USER = { ...USER, lastName: 'Lee', shipping: { phoneNumber: '5555550123' } };
                await open([batch()[0], ready('B', 'men-apparel', 50)], { ship: 'own', profile: {} });
                await look();
                assert.equal(await page.locator('#seller-contact').isVisible(), false);
                await press('confirm');
                await done('2 listings are live');
                console.log('PASS contact details');
            }

            if (part === 'results') {
                // One fails, one's label got dearer: the others are live, and those two can be tried again
                await open([ready('A', 'men-sneakers', 100), ready('B', 'men-apparel', 50), ready('D', 'men-hats', 20, { size: 'M' })]);
                await look();
                const down = ({ res }) => { res.status(500).json({ message: 'raw' }); return true; };
                onPost((which, nth, one) => {
                    if (which === 'B') return down(one);
                    if (which === 'D') one.req.body.labelCost = 0.5;
                });
                await press('confirm');
                await done('1 listing is live');
                assert.deepEqual([await page.locator('.bulk-done > div p').allTextContents(), posts.filter(which => which === 'B').length, desk().items.map(({ title }) => title)],
                    [["B didn't post. Something went wrong on our side. Nothing is lost.", "D didn't post. The label now costs $1.50. Check it and post again."], 3, ['B', 'D']]);
                await shot(page, 'failed-post');
                onPost();
                await pause(page); await page.locator('.bulk-done [data-bulk="post"]').click();
                await page.locator('.bulk-look').waitFor();
                await page.waitForFunction(() => !document.querySelector('[data-bulk="confirm"]').disabled);
                await press('confirm');
                await done('3 listings are live');
                assert.deepEqual([listed(), await page.locator('.bulk-done > div').count()], [['iA', 'iB', 'iD'], 0]);
                console.log('PASS a failed one says so, and can be tried again');

                // Labels got dearer since the page was opened: the last look shows it. Once more after that: refused.
                await open([batch()[0]]);
                await page.waitForFunction(() => document.querySelector('[data-total="labels"]').textContent === '-$5.50');
                const moreExpensive = () => { dearer++; store.set('userProfiles/seller1', { firstName: 'Jordan', lastName: 'Lee', shipping: address() }); };
                moreExpensive();
                await look();
                assert.match((await rows('.bulk-look'))[0], /Prepaid label \$6\.50/);
                moreExpensive();
                await press('confirm');
                await done("Your listings didn't post");
                assert.deepEqual([await page.locator('.bulk-done > div p').allTextContents(), listed()], [["A didn't post. The label now costs $7.50. Check it and post again."], []]);
                await pause(page); await page.locator('.bulk-done [data-bulk="post"]').click();
                await page.locator('.bulk-look .bulk-line-item').filter({ hasText: '$7.50' }).waitFor();
                await press('confirm');
                await done('1 listing is live');
                console.log('PASS a label that got dearer is shown before it is used');

                // Posted, but the answer got lost: asked again, one listing, no error
                await open([batch()[0]], { ship: 'own' });
                await look();
                onPost((which, nth, { req, res }) => { if (nth === 1) { const { json } = res; res.json = () => { res.json = json; res.destroy(); }; } });
                await press('confirm');
                await done('1 listing is live');
                assert.ok(posts.length > 1);
                assert.deepEqual(listed(), ['iA']);
                // Every answer lost: the page asks what is left, and never says "didn't post" about a live one
                for (const offline of [false, true]) {
                    await open([batch()[0], ready('B', 'men-apparel', 50)].slice(0, offline ? 2 : 1), { ship: 'own' });
                    await look();
                    let lost = true; // Not a count: the browser itself also asks again
                    onPost((which, nth, { res }) => { if (lost) res.json = () => res.destroy(); });
                    const normal = hook;
                    hook = async one => (offline && lost && one.req.method === 'GET' && one.req.path === '/' ? (one.res.destroy(), true) : normal(one));
                    await press('confirm');
                    await done('Check your listings');
                    assert.deepEqual([await page.locator('.bulk-done p').first().textContent(), await page.locator('.bulk-done button').count()], ['A may be live already. Check My listings.', offline ? 1 : 0]);
                    lost = false;
                    if (!offline) continue;
                    await pause(page); await page.locator('.bulk-done [data-bulk="post"]').click();
                    await page.locator('.bulk-look').waitFor(); await press('confirm');
                    await page.locator('.bulk-count, .bulk-done h2').first().waitFor();
                    await page.waitForFunction(() => location.hash === '#bulk-review');
                    assert.deepEqual([listed(), desk().items.length], [['iA', 'iB'], 0]);
                }
                console.log('PASS lost answers');

                // Back while posting stays until it is done; a photo that finishes meanwhile is saved after
                await open([batch()[0], batch()[2]], { ship: 'own' });
                await look();
                let release;
                onPost(which => new Promise(resolve => { release = () => resolve(false); }));
                await press('confirm');
                await page.waitForFunction(() => document.querySelector('[data-bulk="confirm"]').textContent === 'Posting 1 of 1…');
                assert.equal(await asks(), true);
                await page.evaluate(() => history.back());
                await page.waitForTimeout(150);
                assert.deepEqual([await page.locator('.bulk-look').isVisible(), hash()], [true, '#bulk-post']);
                await page.getByRole('button', { name: 'Edit A' }).click();
                await page.locator('[name="bulk-ship"][value="prepaid"]').click({ force: true });
                assert.deepEqual([await page.locator('.bulk-look').isVisible(), await page.locator('[name="bulk-ship"]:checked').inputValue()], [true, 'own']);
                release();
                await done('1 listing is live');
                await open([batch()[0], batch()[2]], { ship: 'own', at: '#bulk' });
                let arrive;
                // Posted already, with the answer still on its way
                onPost((which, nth, { res }) => { const { json } = res; res.json = body => { release = () => json.call(res, body); }; });
                release = null;
                const posting = hook;
                hook = async one => (one.isPhoto ? new Promise(resolve => { arrive = () => resolve(false); }) : posting(one));
                await choose(['late.jpg']);
                while (!arrive) await page.waitForTimeout(20);
                await page.evaluate(() => { location.hash = '#bulk-post'; });
                await page.locator('.bulk-look').waitFor(); await press('confirm');
                while (!release) await page.waitForTimeout(20);
                const sent = saves.length;
                arrive();
                await page.waitForTimeout(200);
                assert.equal(saves.length, sent, 'no save until posting is done');
                release();
                await done('1 listing is live');
                await saved();
                assert.deepEqual([desk().unsorted.length, desk().items.length, await page.locator('.bulk-message').textContent()], [1, 1, '']);
                console.log('PASS nothing changes while posting');

                // Every answer about one is lost, but it's off the desk: it is live, and shown so
                await open([batch()[0], ready('B', 'men-apparel', 50)], { ship: 'own' });
                await look();
                let gone = true;
                onPost(async (which, nth, { res }) => {
                    if (which === 'A' && gone) res.json = () => res.destroy();
                    if (which === 'B') { while (!listed().includes('iA')) await page.waitForTimeout(10); await page.waitForTimeout(600); gone = false; }
                });
                await press('confirm');
                await done('2 listings are live');
                // Deleted in another tab while posting: it says so, with nothing to try again
                await open([batch()[0]], { ship: 'own' });
                await look();
                onPost(() => { store.set('bulkDesks/seller1', { ...desk(), items: [], rev: desk().rev + 1 }); });
                await press('confirm');
                await done("Your listings didn't post");
                assert.deepEqual([await page.locator('.bulk-done p').textContent(), await page.locator('.bulk-done button').count()], ["A didn't post. That item isn't here anymore.", 0]);
                console.log('PASS live or gone, it says which');

                // Left while it was getting ready: the list works at once, and nothing is posted
                for (const leave of [() => bar('back').click(), () => page.click('.bulk-back')]) {
                    await open(batch(), { ship: 'own' });
                    await look();
                    onPost();
                    const quick = hook;
                    hook = async one => { if (one.req.method === 'PUT') await new Promise(slow => setTimeout(slow, 500)); return quick(one); };
                    await bar('confirm').click();
                    await page.waitForFunction(() => document.querySelector('[data-bulk="confirm"]').textContent === 'Getting ready…');
                    await leave();
                    await page.locator('.bulk-count').waitFor(); await pause(page);
                    await page.locator('.bulk-row').nth(1).click();
                    await page.locator('.bulk-open-item').filter({ hasText: 'B' }).waitFor({ timeout: 300 });
                    await page.goForward();
                    await page.locator('.bulk-look').waitFor();
                    await page.waitForTimeout(700);
                    assert.deepEqual([posts, await bar('confirm').textContent()], [[], 'Post 2 listings']);
                }
                console.log('PASS leaving while it gets ready');

                // Another tab changed it, and nothing was changed here
                await open([batch()[0]], { ship: 'own' });
                await look();
                await bulk.save('seller1', { ...desk(), items: desk().items.map(one => ({ ...one, price: 5 })) });
                onPost();
                await press('confirm');
                await message('You changed this in another tab.');
                await page.waitForTimeout(100);
                assert.deepEqual([posts, (await rows('.bulk-look'))[0].split(' | ')[2]], [[], '$5.00']);
                await press('confirm');
                await done('1 listing is live');
                // Another tab changed it since: nothing is posted before the seller has seen that
                await open([batch()[0], ready('B', 'men-apparel', 50)], { ship: 'own' });
                await look();
                await bulk.save('seller1', { ...desk(), items: desk().items.map(one => ({ ...one, price: 5 })) });
                onPost();
                const watch = hook;
                hook = async one => { if (one.req.method === 'PUT') await new Promise(slow => setTimeout(slow, 300)); return watch(one); };
                await page.locator('[name="bulk-ship"][value="prepaid"]').click();
                await page.waitForFunction(() => !document.querySelector('[data-bulk="confirm"]').disabled);
                await bar('confirm').click();
                await page.waitForFunction(() => document.querySelector('[data-bulk="confirm"]').textContent === 'Getting ready…');
                await message('You changed this in another tab.');
                await page.waitForTimeout(150);
                assert.deepEqual([posts, (await rows('.bulk-look')).map(row => row.split(' | ')[2])], [[], ['$5.00', '$5.00']]);
                // Can't save: says so, posts nothing
                await open([batch()[0]], { ship: 'prepaid' });
                await look();
                onPost();
                const only = hook;
                hook = async one => (one.req.method === 'PUT' ? (one.res.destroy(), true) : only(one));
                await page.locator('[name="bulk-ship"][value="own"]').click();
                await press('confirm');
                await message("We can't save right now");
                await bar('confirm').filter({ hasText: 'Post 1 listing' }).waitFor();
                assert.deepEqual(posts, []);
                // No address: the last look says so and won't post
                await open([batch()[0]], { profile: { firstName: 'Jordan', lastName: 'Lee', shipping: { phoneNumber: '5555550123' } } });
                await pause(page); await bar('post').click();
                await page.locator('.bulk-look').waitFor();
                await page.locator('.bulk-side-problem').filter({ hasText: 'Add your shipping address' }).waitFor();
                assert.equal(await bar('confirm').isDisabled(), true);
                await pause(page); await page.locator('[name="bulk-ship"][value="own"]').click();
                assert.equal(await bar('confirm').isDisabled(), false);
                console.log('PASS another tab, no connection, no address');

                // On a phone
                await saved();
                await page.goto('about:blank'); // Its late save would land on the phone's desk
                const phone = await newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
                await open(batch(), { on: phone });
                const picture = async name => { if (process.env.SHOTS) await phone.screenshot({ path: path.join(process.env.SHOTS, `phone-${name}.png`) }); };
                await picture('post-list');
                await look(phone);
                await picture('look');
                const order = await Promise.all(['.bulk-ship', '.bulk-totals', '.bulk-side-promo'].map(async one => (await phone.locator(one).boundingBox()).y));
                assert.deepEqual(order, order.slice().sort((a, b) => a - b), 'shipping, totals, then the promo');
                const { y, height } = await phone.locator('[data-bulk="confirm"]').boundingBox();
                assert.deepEqual([y + height <= 844, await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)], [true, true]);
                await phone.evaluate(() => scrollTo(0, 1e6));
                await picture('look-end');
                assert.ok((await phone.locator('.bulk-side-promo').boundingBox()).y + (await phone.locator('.bulk-side-promo').boundingBox()).height <= (await phone.locator('.bulk-post-bar').boundingBox()).y, 'the bar covers nothing at the end');
                await pause(phone); await phone.getByRole('button', { name: 'Edit B' }).tap();
                await phone.locator('.bulk-one .bulk-open-item').waitFor();
                await phone.goBack();
                await phone.locator('.bulk-count').waitFor();
                await look(phone);
                await phone.locator('[data-bulk="confirm"]').tap();
                await done('2 listings are live', phone);
                await picture('live');
                await pause(phone); await phone.locator('.bulk-row').first().tap();
                await phone.locator('.bulk-one').waitFor();
                assert.equal(await phone.locator('.bulk-done').isVisible(), false);
                // A short laptop: the post button is always in reach
                await phone.goto('about:blank');
                await page.setViewportSize({ width: 1280, height: 600 });
                await open(batch());
                await page.mouse.wheel(0, 200); await page.waitForTimeout(150); // Past the header, as on the one-item form
                const button = await bar('post').boundingBox();
                assert.ok(button.y + button.height <= 600, 'with items still below');
                assert.deepEqual(errors, []);
                console.log('PASS on a phone and a short laptop');
            }
        }

        if (part === 'later') {
            const date = new Date(Date.now() + 30 * 864e5).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'America/Los_Angeles' });
            const seed = () => fresh({ rev: 1, ship: 'own', unsorted: ['loose'.padEnd(20, '0')], items: [item, { ...item, id: 'two'.padEnd(20, '0'), photoIds: ['twophoto'.padEnd(20, '0')], title: 'Second' }], updatedAt: 1 }, '#bulk-review');
            const later = page.locator('[data-bulk="later"]');
            const hash = () => new URL(page.url()).hash;
            const name = page.locator('[data-field="title"]:visible');

            // What was just typed is saved before we say so
            await seed();
            await pause(page);
            await name.fill('Typed last');
            await shot(page, 'later-review');
            await later.click();
            await page.locator('.bulk-saved').waitFor();
            assert.deepEqual([desk().items[0].title, desk().unsorted.length, hash()], ['Typed last', 1, '#bulk-saved']);
            assert.deepEqual([await page.locator('.bulk-saved h2').textContent(), await page.locator('.bulk-saved p').textContent()],
                ['2 items saved', `Buyers can't see them yet. Finish by ${date}, or we'll delete them. Any change you make gives you 30 more days.`]);
            assert.deepEqual([await page.evaluate(() => document.activeElement.textContent), await page.locator('.bulk-back:visible').count(), await page.locator('.bulk-review').isVisible(), await asks()], ['2 items saved', 0, false, false]);
            assert.equal(await page.getByRole('link', { name: 'Go to my drafts' }).getAttribute('href'), '/profile?tab=selling&subtab=products&view=draft-products');
            await shot(page, 'later-saved');
            // Back to the same items, by the button or the browser, or after a refresh
            await page.getByRole('button', { name: 'Keep working' }).click();
            await page.locator('.bulk-count').waitFor();
            assert.equal(hash(), '#bulk-review');
            await page.goForward();
            await page.locator('.bulk-saved').waitFor();
            await go('#bulk-saved');
            await page.locator('.bulk-saved').waitFor();
            await page.getByRole('button', { name: 'Keep working' }).click();
            await page.locator('.bulk-count').waitFor();
            console.log('PASS "Finish later" saves first, says until when, and goes back');

            // Not saved, so it doesn't say so
            await seed();
            await pause(page);
            hook = async ({ req, res, isPhoto }) => req.method === 'PUT' && !isPhoto && !!res.status(500).json({});
            await name.fill('Not saved');
            await later.click();
            await message("We can't save right now");
            await page.waitForFunction(() => document.querySelector('[data-bulk="later"]').textContent === 'Finish later');
            assert.deepEqual([await page.locator('.bulk-saved').isVisible(), hash()], [false, '#bulk-review']);
            hook = null;
            await saved();
            // The seller went back while it was saving: they stay where they went
            let release;
            const held = new Promise(done => { release = done; });
            hook = async ({ req, isPhoto }) => { if (req.method === 'PUT' && !isPhoto) await held; };
            await name.fill('Slow');
            await later.click();
            assert.equal(await later.textContent(), 'Saving…');
            await page.click('.bulk > .bulk-back');
            await page.locator('.bulk-group').waitFor();
            release();
            await saved();
            assert.deepEqual([await page.locator('.bulk-saved').isVisible(), desk().items[0].title], [false, 'Slow']);
            // A photo still on its way isn't saved yet
            await seed();
            await page.evaluate(() => { location.hash = '#bulk'; });
            await page.locator('.bulk-added').waitFor();
            let sent;
            const arrived = new Promise(done => { sent = done; });
            hook = async ({ isPhoto }) => { if (isPhoto) await arrived; };
            await choose(['late.jpg']);
            await page.evaluate(() => { location.hash = '#bulk-review'; });
            await page.locator('.bulk-count').waitFor();
            await pause(page);
            await later.click();
            await message('Some photos are still uploading');
            assert.equal(hash(), '#bulk-review');
            sent();
            await saved();
            await later.click();
            await page.locator('.bulk-saved').waitFor();
            assert.equal(desk().unsorted.length, 2);
            console.log('PASS it never says saved when something is not');

            // A photo that didn't upload would be lost
            await seed();
            await page.evaluate(() => { location.hash = '#bulk'; });
            await page.locator('.bulk-added').waitFor();
            hook = async ({ res, isPhoto }) => isPhoto && !!res.status(400).json({ message: 'No.' });
            await choose(['bad.jpg']);
            await page.locator('.bulk-retry:visible').waitFor();
            await page.evaluate(() => { location.hash = '#bulk-review'; });
            await page.locator('.bulk-count').waitFor();
            await pause(page);
            await later.click();
            await message("1 photo didn't upload. Try again or remove it before you go.");
            await page.locator('.bulk-retry:visible').waitFor();
            assert.equal(hash(), '#bulk');
            await shot(page, 'later-failed-photo');
            // Forward to that screen with a change that isn't saved, and then once it is
            await seed();
            await pause(page);
            await later.click();
            await page.locator('.bulk-saved').waitFor();
            await page.getByRole('button', { name: 'Keep working' }).click();
            await page.locator('.bulk-count').waitFor();
            await pause(page);
            hook = async ({ req, res, isPhoto }) => req.method === 'PUT' && !isPhoto && !!res.status(500).json({});
            await name.fill('Only here');
            await message("We can't save right now");
            await page.goForward();
            await page.waitForFunction(() => location.hash === '#bulk-review');
            assert.deepEqual([await page.locator('.bulk-saved').isVisible(), await page.locator('.bulk-count').isVisible()], [false, true]);
            hook = null;
            await saved();
            await page.goForward();
            await page.locator('.bulk-saved').waitFor();
            assert.match(await page.locator('.bulk-saved p').textContent(), new RegExp(date));
            // Changed somewhere else since, with nothing to save here
            await seed();
            await pause(page);
            store.set('bulkDesks/seller1', { rev: 2, ship: 'own', unsorted: [], items: [] });
            await later.click();
            await message("You hadn't changed these for 30 days, so we cleared them.");
            assert.equal(await page.locator('.bulk-saved').isVisible(), false);
            await seed();
            await pause(page);
            await bulk.save('seller1', { rev: 1, ship: 'own', unsorted: [], items: [item] });
            await later.click();
            await message('You changed this in another tab.');
            assert.equal(await page.locator('.bulk-saved').isVisible(), false);
            // The browser kept this page in memory while the items were posted
            await pause(page);
            await later.click();
            await page.locator('.bulk-saved').waitFor();
            store.set('bulkDesks/seller1', { rev: 9, ship: 'own', unsorted: [], items: [], updatedAt: 1 });
            await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
            await page.locator('.bulk-drop').waitFor();
            console.log('PASS nor when a photo failed, another tab changed it, or by the Forward button');

            // Nothing to come back to
            await fresh({ rev: 1, ship: 'own', unsorted: [], items: [], updatedAt: 1 }, '#bulk-saved');
            await page.locator('.bulk-drop').waitFor();
            assert.equal(hash(), '#bulk');

            for (const width of [390, 320]) {
                const phone = await newPage({ viewport: { width, height: 700 }, hasTouch: true, isMobile: true });
                store.set('bulkDesks/seller1', { rev: 1, ship: 'own', unsorted: [], items: [{ ...item, brand: 'Nike', category: 'men-apparel', size: 'M', condition: 'good', price: 40, description: 'Worn.', checked: true }], updatedAt: 1 });
                await phone.goto(home + '#bulk-review');
                await phone.locator('.bulk-count').waitFor();
                await pause(phone);
                await shot(phone, `phone-later-review-${width}`);
                const [one, two] = await Promise.all(['later', 'post'].map(which => phone.locator(`.bulk-post-bar [data-bulk="${which}"]`).boundingBox()));
                assert.ok(one.y === two.y && one.x + one.width <= two.x && two.x + two.width <= width && one.height === two.height, 'side by side');
                await phone.locator('[data-bulk="later"]').tap();
                await phone.locator('.bulk-saved').waitFor();
                assert.equal(await phone.locator('.bulk-saved h2').textContent(), '1 item saved');
                assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth), width);
                await shot(phone, `phone-later-saved-${width}`);
                await phone.close();
            }
            assert.deepEqual(errors, []);
            console.log('PASS on a phone, and with nothing waiting');
        }

        if (part === 'photos') {
            const id = name => name.padEnd(20, '0');
            const pile = (n, names, extra) => ({ ...item, title: n, id: id(`i${n}`), photoIds: names.map(id), ...extra });
            const seed = { rev: 1, ship: 'own', unsorted: ['x1', 'x2'].map(id), items: [pile('A', ['a1', 'a2', 'a3', 'a4']), pile('B', ['b1']), pile('C', ['c1', 'c2'])], updatedAt: 1 };
            const short = ids => ids.map(one => one.replace(/0+$/, '')).join(' ');
            const now = async () => { await saved(); return [short(desk().unsorted), ...desk().items.map(({ title, photoIds }) => `${title}: ${short(photoIds)}`)]; };
            const start = ['x1 x2', 'A: a1 a2 a3 a4', 'B: b1', 'C: c1 c2'];
            const at = name => `[data-pick="${id(name)}"]`;
            const tap = async (...names) => { for (const name of names) { await pause(page); await page.click(at(name)); } };
            const press = async name => { await pause(page); await page.locator('.bulk-picking').getByRole('button', { name, exact: true }).click(); };
            const toast = text => page.locator('.bulk-toast').filter({ hasText: text }).waitFor();
            const undo = async () => { await pause(page); await page.click('.bulk-toast button'); };
            const again = async () => { await fresh(seed, '#bulk-review'); await page.locator('.bulk-strip[data-sort]').waitFor(); };
            const drag = async (from, to, before) => {
                await pause(page);
                await page.locator(at(from)).evaluate(one => one.scrollIntoView({ block: 'center' }));
                await page.mouse.move(...await middle(at(from)));
                await page.mouse.down();
                await page.mouse.move(...(await middle(at(from))).map(one => one + 9));
                await page.locator('.bulk-dock').waitFor();
                await page.mouse.move(...await middle(to), { steps: 6 });
                await before?.();
                await page.mouse.up();
            };

            // Undo after the computer slept: the photo may be deleted by now
            await again();
            await tap('a2');
            await press('Delete');
            await toast('1 photo deleted.');
            await page.evaluate(() => { const real = Date.now; Date.now = () => real() + 31 * 60000; });
            await undo();
            await toast("It's too late to undo that.");
            assert.deepEqual(await now(), ['x1 x2', 'A: a1 a3 a4', ...start.slice(2)]);

            // By tapping
            await again();
            await tap('a3');
            await shot(page, 'photos-picked');
            await press('Make cover');
            await toast('Cover changed.');
            assert.deepEqual(await now(), ['x1 x2', 'A: a3 a1 a2 a4', 'B: b1', 'C: c1 c2']);
            assert.deepEqual([await page.locator('.bulk-first').getAttribute('data-pick'), await page.evaluate(() => document.activeElement.dataset.do), await page.locator('.bulk-open-item .bulk-row img').getAttribute('src')], [id('a3'), 'toggle', (await bulk.open('seller1')).items[0].photos[0].url]);
            await page.locator('[data-field="title"]').fill('Typed since');
            await undo();
            assert.deepEqual(await now(), ['x1 x2', 'Typed since: a1 a2 a3 a4', 'B: b1', 'C: c1 c2'], 'the photos go back, the typing stays');
            await again();
            await tap('a2', 'a4');
            assert.equal(await page.locator('.bulk-picking [data-do="cover"]').count(), 0, 'one cover only');
            await press('Take out');
            await toast('2 photos taken out.');
            assert.deepEqual(await now(), ['x1 x2 a2 a4', 'A: a1 a3', 'B: b1', 'C: c1 c2']);
            await tap('x1', 'a2');
            await press('B');
            await toast('Added to B.');
            assert.deepEqual(await now(), ['x2 a4', 'A: a1 a3', 'B: b1 x1 a2', 'C: c1 c2']);
            assert.equal(await page.locator('.bulk-open-item strong').textContent(), 'B', 'it opens the item they went to');
            await tap('x1');
            await tap('x2');
            assert.equal(await page.locator('[aria-pressed="true"]').count(), 1, 'only from one place at a time');
            await press('New item');
            await toast('New item made.');
            assert.deepEqual(await now(), ['a4', 'A: a1 a3', 'B: b1 x1 a2', 'C: c1 c2', ': x2']);
            await undo();
            assert.deepEqual((await now()).length, 4);
            console.log('PASS tap a photo to make it the cover, take it out or move it; undo keeps what was typed');

            // Delete, also a photo that was never saved, and an item's last photo
            await again();
            await tap('a1', 'a2');
            await press('Delete');
            await toast('2 photos deleted.');
            assert.deepEqual(await now(), ['x1 x2', 'A: a3 a4', 'B: b1', 'C: c1 c2']);
            await undo();
            assert.deepEqual([await now(), await page.locator('[data-sort] .bulk-photo').count()], [start, 4], 'on the screen too');
            await tap('x1');
            await press('Delete');
            assert.deepEqual([(await now())[0], await page.locator('.bulk-loose .bulk-photo').count()], ['x2', 1]);
            await undo();
            assert.deepEqual(await now(), start);
            await pause(page); await page.locator('.bulk-row').nth(1).click();
            await tap('b1');
            assert.equal(await page.locator('.bulk-picking').getByRole('button', { name: 'New item' }).count(), 0, 'it already is one');
            await press('Delete');
            assert.deepEqual(await now(), ['x1 x2', 'A: a1 a2 a3 a4', 'C: c1 c2'], 'an item without photos is gone');
            await undo();
            assert.deepEqual(await now(), start, 'and back where it was');
            // The very last one: undo works from the screen before, too
            await fresh({ ...seed, unsorted: [], items: [pile('B', ['b1'], { price: 5 })] }, '#bulk-review');
            await tap('b1');
            await press('Delete');
            await page.locator('.bulk-start').waitFor();
            await undo();
            await page.locator('.bulk-waiting').waitFor();
            assert.deepEqual([await now(), desk().items[0].price], [['', 'B: b1'], 5]);
            console.log('PASS delete photos and undo it, down to the last one');

            // Combining keeps the open item's details
            await again();
            await page.click('[data-do="combining"]');
            await page.locator('.bulk-combine button', { hasText: 'C' }).click();
            await toast('Items combined.');
            assert.deepEqual(await now(), ['x1 x2', 'A: a1 a2 a3 a4 c1 c2', 'B: b1']);
            await undo();
            assert.deepEqual(await now(), start);
            // Limits
            await fresh({ ...seed, items: [pile('A', ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']), pile('C', ['c1', 'c2'])] }, '#bulk-review');
            await page.click('[data-do="combining"]');
            await page.locator('.bulk-combine button').click();
            await toast('up to 8 photos');
            await tap('x1', 'x2');
            await press('A');
            await toast('up to 8 photos');
            assert.equal(await page.locator('[aria-pressed="true"]').count(), 2, 'still selected');
            await fresh({ ...seed, unsorted: Array.from({ length: 40 }, (_, i) => id(`l${i}x`)) }, '#bulk-review');
            await tap('a1');
            await press('Take out');
            await toast('up to 40 photos');
            await fresh({ ...seed, items: [seed.items[0], ...Array.from({ length: 19 }, (_, i) => pile(`F${i}x`, [`f${i}x`]))] }, '#bulk-review');
            await tap('a1');
            await press('New item');
            await toast('up to 20 items');
            console.log('PASS combine items, and the limits');

            // By dragging: order, cover, another item, out again
            await again();
            await drag('a1', at('a3'), async () => {
                assert.equal(await page.locator('.bulk-first').getAttribute('data-pick'), id('a2'), 'the others make room');
                await shot(page, 'photos-drag');
            });
            await toast('Cover changed.');
            assert.deepEqual(await now(), ['x1 x2', 'A: a2 a3 a1 a4', 'B: b1', 'C: c1 c2']);
            await drag('a4', at('a3'));
            await toast('Order changed.');
            assert.deepEqual((await now())[1], 'A: a2 a4 a3 a1');
            await tap('a3', 'a1');
            await drag('a1', at('a2'), async () => assert.equal(await page.locator('.bulk-ghost-first').count(), 1));
            assert.deepEqual((await now())[1], 'A: a3 a1 a2 a4', 'two at once');
            await drag('a2', '.bulk-dock [data-name="C"]', async () => assert.equal(await page.locator('.bulk-dock [data-name="A"]').count(), 0, 'not its own item'));
            await toast('Added to C.');
            assert.deepEqual(await now(), ['x1 x2', 'A: a3 a1 a4', 'B: b1', 'C: c1 c2 a2']);
            assert.equal(await page.locator('.bulk-open-item strong').textContent(), 'A', 'dragging stays here');
            await drag('x1', '.bulk-dock [data-name="B"]');
            assert.deepEqual((await now())[2], 'B: b1 x1');
            await drag('x2', '.bulk-loose h3');
            await drag('a4', '.bulk-check');
            await drag('a4', at('a3'), async () => page.mouse.move(...await middle('.bulk-check'), { steps: 4 })); // Out again
            const same = await now();
            await page.locator(at('a3')).evaluate(one => one.scrollIntoView({ block: 'center' }));
            await drag('a3', at('a4'), () => page.keyboard.press('Escape'));
            assert.deepEqual([await now(), await page.locator('.bulk-first').getAttribute('data-pick'), await page.locator('.bulk-sorting, .bulk-lifted').count()], [same, id('a3'), 0], 'let go elsewhere, nothing changes');
            console.log('PASS drag to change the order, the cover, or the item');

            // Another tab's change while a photo is held
            await again();
            await bulk.save('seller1', { ...desk(), items: desk().items.slice(1) });
            let release;
            hook = ({ req, isPhoto }) => !isPhoto && req.method === 'PUT' && !release && new Promise(done => { release = () => done(false); });
            await page.locator('[data-field="title"]').fill('Late');
            while (!release) await page.waitForTimeout(20);
            await drag('a2', at('a1'), () => { release(); return message('You changed this in another tab.'); });
            assert.deepEqual(await now(), ['x1 x2', 'B: b1', 'C: c1 c2']);
            // A photo deleted before its first save doesn't come back with another tab's change
            await fresh({ ...seed, unsorted: [] }, '#bulk');
            release = null;
            hook = ({ req, isPhoto }) => !isPhoto && req.method === 'PUT' && !release && new Promise(done => { release = () => done(false); });
            await choose(['new.jpg']);
            while (!release) await page.waitForTimeout(20);
            await bulk.save('seller1', { ...desk(), ship: 'prepaid' });
            await page.evaluate(() => { location.hash = '#bulk-review'; });
            await page.locator('.bulk-loose .bulk-photo').click();
            await press('Delete');
            release();
            await message('You changed this in another tab.');
            assert.deepEqual((await now())[0], '');
            assert.equal(await page.locator('.bulk-loose').isVisible(), false);
            // Nor does one that was undone disappear
            const held = () => { release = null; hook = ({ req, isPhoto }) => !isPhoto && req.method === 'PUT' && !release && new Promise(done => { release = () => done(false); }); };
            await fresh({ ...seed, unsorted: [] }, '#bulk');
            held();
            await choose(['new.jpg']);
            while (!release) await page.waitForTimeout(20);
            await bulk.save('seller1', { ...desk(), ship: 'prepaid' });
            await page.evaluate(() => { location.hash = '#bulk-review'; });
            await page.locator('.bulk-loose .bulk-photo').click();
            await press('Delete');
            await undo();
            release();
            await message('You changed this in another tab.');
            assert.notEqual((await now())[0], '');
            assert.equal(await page.locator('.bulk-loose .bulk-photo').count(), 1);
            // Photos tapped, then deleted or moved by another tab, are no longer tapped
            for (const theirs of [{ unsorted: [id('x2')] }, { unsorted: [id('x2')], items: [pile('A', ['a1', 'a2', 'a3', 'a4', 'x1']), ...seed.items.slice(1)] }]) {
                await again();
                held();
                await tap('x1', 'x2');
                await page.locator('[data-field="title"]').fill('Late');
                while (!release) await page.waitForTimeout(20);
                await bulk.save('seller1', { ...desk(), ...theirs });
                release();
                await message('You changed this in another tab.');
                assert.equal(await page.locator('[aria-pressed="true"]').count(), 1);
                await saved();
                const total = () => desk().unsorted.length + desk().items.flatMap(({ photoIds }) => photoIds).length;
                const before = total();
                await press('Delete');
                await toast('1 photo deleted.');
                await saved();
                assert.equal(total(), before - 1);
            }
            hook = null;
            console.log("PASS another tab's change while photos are moved");

            // A message that changed nothing doesn't take Undo away
            await fresh({ ...seed, items: [pile('A', ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8']), pile('C', ['c1', 'c2'])] }, '#bulk-review');
            await tap('x1');
            await press('Delete');
            await tap('x2');
            await press('A');
            await toast('up to 8 photos');
            await toast('1 photo deleted.');
            await undo();
            assert.deepEqual((await now())[0], 'x1 x2');
            // With animations on, Undo still ends on the item
            await page.emulateMedia({ reducedMotion: 'no-preference' });
            await tap('a3');
            await press('Make cover');
            await toast('Cover changed.');
            await undo();
            await page.waitForFunction(() => document.activeElement.matches('.bulk-open-item .bulk-row') && document.querySelector('.bulk-first').dataset.pick.startsWith('a10'));
            await page.waitForTimeout(400);
            assert.equal(await page.evaluate(() => document.activeElement.className), 'bulk-row');
            await page.emulateMedia({ reducedMotion: 'reduce' });
            // The keyboard stays on a loose photo while another arrives
            await fresh(seed, '#bulk');
            let arrive;
            hook = ({ isPhoto }) => isPhoto && new Promise(done => { arrive = () => done(false); });
            await choose(['late.jpg']);
            while (!arrive) await page.waitForTimeout(20);
            await page.evaluate(() => { location.hash = '#bulk-review'; });
            await page.locator(at('x2')).focus();
            arrive();
            await page.waitForFunction(() => document.querySelectorAll('.bulk-loose .bulk-photo').length === 3);
            assert.equal(await page.evaluate(() => document.activeElement.dataset.pick), id('x2'));
            hook = null;
            // Undo waits for someone who is on it (3 seconds here), and only for them
            await again();
            await tap('a1');
            await press('Take out');
            const button = page.locator('.bulk-toast button');
            await button.focus();
            await page.waitForTimeout(3300);
            assert.equal(await button.isVisible(), true);
            await page.evaluate(() => document.activeElement.blur());
            await button.waitFor({ state: 'hidden' });
            console.log('PASS undo and the keyboard keep their place');

            // The panel covers photos: letting go between its items changes nothing
            await fresh({ ...seed, items: [pile('A', ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8']), ...Array.from({ length: 19 }, (_, i) => pile(`F${i}x`, [`f${i}x`]))] }, '#bulk-review');
            await page.setViewportSize({ width: 700, height: 500 });
            await page.locator('.bulk-strip[data-sort]').evaluate(one => { one.style.gridTemplateColumns = 'repeat(4, 84px)'; scrollBy(0, one.getBoundingClientRect().top - 200); });
            await page.mouse.move(...await middle(at('a7')));
            await page.mouse.down();
            await page.mouse.move(...(await middle(at('a7'))).map(one => one + 9));
            const spot = await page.evaluate(() => {
                const dock = document.querySelector('.bulk-dock');
                for (const one of document.querySelectorAll('[data-sort] .bulk-photo')) {
                    const { x, y, width, height } = one.getBoundingClientRect();
                    for (let i = 2; i < width; i += 2) for (let j = 2; j < height; j += 2) {
                        const over = document.elementFromPoint(x + i, y + j);
                        if (dock.contains(over) && !over.closest('[data-drop]') && !one.dataset.pick.startsWith('a7')) return [x + i, y + j];
                    }
                }
            });
            assert.ok(spot, 'the panel covers a photo here');
            await page.mouse.move(...spot, { steps: 5 });
            await page.mouse.up();
            assert.equal((await now())[1], 'A: a1 a2 a3 a4 a5 a6 a7 a8');
            console.log('PASS letting go on the panel itself changes nothing');
        }

        if (part === 'phone') {
            // On a phone
            const phone = await newPage({ viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
            hook = null;
            const fits = async (name, picture = true) => {
                assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} is wider than the phone`);
                const small = await phone.locator('.bulk button:visible, .bulk-card:visible').evaluateAll(all => all.filter(one => one.offsetHeight < 44).map(one => one.textContent));
                assert.deepEqual(small, [], `${name}: buttons too small to tap`);
                if (picture) await shot(phone, `phone-${name}`);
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
            await phone.click('.bulk-hand');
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

            // Checking items: a list, then one at a time, and Back returns to the list
            const two = Array.from({ length: 2 }, (_, i) => ({ ...item, title: i ? '' : 'First', id: `v${i}x`.padEnd(20, '0'), photoIds: [0, 1, 2].map(k => `v${i}k${k}x`.padEnd(20, '0')) }));
            store.set('bulkDesks/seller1', { rev: 1, ship: 'own', unsorted: [], items: two, updatedAt: 1 });
            await phone.goto('about:blank');
            await phone.goto(home + '#bulk-group');
            await pause(phone); await phone.getByRole('button', { name: 'Add details' }).tap();
            await phone.locator('.bulk-count').waitFor();
            assert.equal(await phone.locator('.bulk-open-item').count(), 0);
            await fits('review-list');
            const top = () => phone.locator('.bulk-one-top span').textContent();
            const list = () => phone.locator('.bulk-review:not(.bulk-one) .bulk-count').waitFor();
            await pause(phone); await phone.locator('.bulk-row').first().tap();
            await phone.locator('.bulk-open-item').waitFor();
            assert.deepEqual(await phone.locator('.bulk-check').evaluate(one => [one.firstElementChild.offsetWidth, one.scrollWidth <= one.offsetWidth, one.offsetHeight < 80]), [20, true, true]);
            // The bar stays at the top of the screen, never over the middle of the form. One long picture would show it there.
            for (const [name, share] of [['opened', null], ['middle', .5], ['end', 1]]) {
                if (share !== null) await phone.evaluate(share => scrollTo(0, share * (document.documentElement.scrollHeight - innerHeight)), share);
                const { y, height } = await phone.locator('.bulk-one-top').boundingBox();
                assert.ok(y >= 0 && y < 1, `${name}: the bar is at ${y}`);
                if (name === 'opened') { const gap = (await phone.locator('.bulk-open-item').boundingBox()).y - height; assert.ok(gap >= 0 && gap < 16, `the item starts ${gap} px below the bar`); }
                if (process.env.SHOTS) await phone.screenshot({ path: path.join(process.env.SHOTS, `phone-item-${name}.png`) });
            }
            await fits('review-item', false);
            assert.deepEqual([await top(), await phone.locator('.bulk-item:visible').count(), await phone.locator('[data-do="next"]:visible').count()], ['1 of 2', 1, 1]);
            assert.ok(await phone.locator('.bulk-fields :is(input, select, textarea)').evaluateAll(all => all.every(one => parseFloat(getComputedStyle(one).fontSize) >= 16)), 'smaller text makes an iPhone zoom in');
            // The third photo, dragged to the cover spot with a finger
            await phone.locator('.bulk-strip[data-sort]').evaluate(one => scrollBy(0, one.getBoundingClientRect().top - 70)); // Where the panel would open
            const [fromX, fromY] = await middle('[data-sort] .bulk-photo >> nth=2', phone), [firstX, firstY] = await middle('[data-sort] .bulk-photo >> nth=0', phone);
            await finger('touchStart', fromX, fromY);
            await phone.locator('.bulk-ghost').waitFor();
            await finger('touchMove', (fromX + firstX) / 2, fromY);
            await finger('touchMove', firstX, firstY);
            await phone.locator('.bulk-ghost-first').waitFor();
            const [dock, strip] = await Promise.all(['.bulk-dock', '.bulk-strip[data-sort]'].map(one => phone.locator(one).boundingBox()));
            assert.ok(dock.y > strip.y + strip.height || dock.y + dock.height < strip.y, 'the panel leaves the photos in view');
            await phone.screenshot({ path: path.join(process.env.SHOTS ?? require('node:os').tmpdir(), 'phone-cover-drag.png') });
            await finger('touchEnd');
            await phone.locator('.bulk-toast').filter({ hasText: 'Cover changed.' }).waitFor();
            assert.equal(await phone.locator('.bulk-first').getAttribute('data-pick'), two[0].photoIds[2]);
            await pause(phone); await phone.locator('[data-sort] .bulk-photo').nth(1).tap();
            await phone.locator('.bulk-picking').waitFor();
            await fits('photo-picked', false);
            await phone.screenshot({ path: path.join(process.env.SHOTS ?? require('node:os').tmpdir(), 'phone-photo-picked.png') });
            await pause(phone); await phone.locator('.bulk-one-next button').tap();
            await phone.waitForFunction(() => document.querySelector('.bulk-one-top span').textContent === '2 of 2');
            await phone.reload();
            await phone.locator('.bulk-open-item').waitFor();
            assert.equal(await top(), '2 of 2', 'still open after a refresh');
            await phone.waitForFunction(() => document.activeElement.matches('.bulk-row'));
            await phone.goBack();
            await list();
            await phone.goForward();
            await phone.locator('.bulk-open-item').waitFor();
            await pause(phone); await phone.locator('[data-do="close"]').tap();
            await list();
            await pause(phone); await phone.locator('.bulk-row').first().tap();
            await pause(phone); await phone.locator('[data-do="remove"]').tap();
            await list();
            assert.equal(await phone.locator('.bulk-item').count(), 1);
            await phone.goForward(); // To the one that was removed
            await phone.waitForFunction(() => !history.state.item);
            // Turned sideways with an item open, the link still goes back in one press
            const wide = { width: 740, height: 375 }, tall = { width: 375, height: 740 };
            await pause(phone); await phone.locator('.bulk-row').tap();
            await phone.locator('.bulk-open-item').waitFor();
            await phone.setViewportSize(wide);
            await pause(phone); await phone.click('.bulk-back');
            await phone.locator('.bulk-group h2').waitFor();
            // Opened sideways and turned upright, Back closes the item first
            await pause(phone); await phone.getByRole('button', { name: "I'm done" }).tap();
            await phone.locator('.bulk-open-item').waitFor();
            await phone.setViewportSize(tall);
            await phone.waitForFunction(() => history.state.item);
            await phone.goBack();
            await list();
            // A save that fails is in sight wherever the seller is typing
            hook = ({ req, res }) => req.method === 'PUT' && res.status(500).json({});
            await pause(phone); await phone.locator('.bulk-row').tap();
            await phone.locator('[data-field="description"]').fill('Not saved');
            await phone.locator('.bulk-message').filter({ hasText: "We can't save right now" }).waitFor();
            await phone.locator('[data-field="description"]').evaluate(one => one.scrollIntoView({ block: 'center' }));
            const [warning, bar] = await Promise.all(['.bulk-message', '.bulk-one-top'].map(one => phone.locator(one).boundingBox()));
            assert.ok(warning.y >= bar.y + bar.height && warning.y < 200, `the warning is at ${warning.y}`);
            await phone.screenshot({ path: path.join(process.env.SHOTS ?? require('node:os').tmpdir(), 'phone-not-saved.png') });
            hook = null;
            await phone.waitForFunction(() => !document.querySelector('.bulk-message').textContent);
            console.log('PASS on a phone, items open one at a time and Back returns to the list');

            // A slow tap is still a tap, even when the panel opens under the finger
            await phone.close({ runBeforeUnload: false }); // Its last save would land on the next desk
            await new Promise(done => setTimeout(done, 100));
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

            // Double taps go one step, not two
            await slow.getByRole('button', { name: "I'm done" }).tap();
            await slow.locator('.bulk-row').first().tap();
            await slow.waitForTimeout(500);
            const twice = async where => {
                const at = await middle(where, slow);
                await slow.touchscreen.tap(...at);
                await slow.waitForTimeout(120);
                await slow.touchscreen.tap(...at);
                await slow.waitForTimeout(500);
            };
            await twice('.bulk-one-next button');
            assert.equal(await slow.locator('.bulk-one-top span').textContent(), '2 of 14');
            await twice('[data-do="close"]');
            assert.deepEqual([await slow.locator('.bulk-open-item').count(), new URL(slow.url()).pathname], [0, '/seller/']);
            console.log('PASS a double tap goes one step');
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
