// Run with node scripts/checkCheckoutLeave.cjs [--webkit]
// Real checkout page, fake Stripe and sign-in: leaving must let go of the item, paying must not.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium, webkit } = require('playwright');

const root = path.join(__dirname, '../public');
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const stripe = `<script>window.Stripe = () => ({
    elements: () => ({
        create: () => ({ mount() {}, on(_, change) { window.enterAddress = change; } }),
        fetchUpdates: async () => ({})
    }),
    confirmPayment: () => new Promise(() => {})
});</script>`;
const stubs = {
    '/js/api/firebase-client.js': 'export const db = {}, collection = () => {}, getDocs = () => {};',
    '/js/auth/auth.js': "export const checkUserStatus = async () => ({ userId: 'buyer', idToken: 'token' });"
};
const released = [];
let payments = 0;

const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
        const { pathname } = new URL(req.url, 'http://localhost');
        const send = (type, content) => { res.setHeader('Content-Type', type); res.end(content); };
        const json = data => send('application/json', JSON.stringify(data));
        if (pathname === '/item') return send('text/html', '<title>Item</title>');
        if (pathname === '/checkout') return send('text/html', fs.readFileSync(path.join(root, 'checkout.html'), 'utf8')
            .replace('<head>', '<head><base href="/">' + stripe).replace(/<(script|link)[^>]*https:[^>]*>/g, '<$1>'));
        if (stubs[pathname]) return send('text/javascript', stubs[pathname]);
        if (pathname === '/order-summary') return json({ price: 100, originalPrice: 100, total: 107, marketplaceFee: '7.00', tax: '0.00', delivery: 0 });
        if (pathname === '/create-checkout-session') return json({ clientSecret: `pi_${++payments}_secret`, livemode: false, publishableKey: 'pk_test_x' });
        if (pathname === '/tax/calculate') return json({ tax: '1.00', total: '108.00' });
        if (pathname === '/checkout/release') {
            released.push([JSON.parse(body).paymentIntentId, req.headers.authorization]);
            res.statusCode = 204;
            return res.end();
        }
        const file = path.join(root, pathname);
        if (file.startsWith(root + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
            return send(types[path.extname(file)] || 'application/octet-stream', fs.readFileSync(file));
        }
        return json({});
    });
});

(async () => {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const browser = await (process.argv.includes('--webkit') ? webkit : chromium).launch();
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(10000);
        const until = async (check, what) => {
            for (let i = 0; i < 50 && !check(); i++) await page.waitForTimeout(100);
            assert.ok(check(), what);
        };
        const ready = () => page.waitForFunction(() => window.enterAddress);

        await page.goto(origin + '/item');
        await page.evaluate(() => sessionStorage.setItem('item', JSON.stringify({ listingPrice: 100, productName: 'Shirt' })));
        await page.goto(origin + '/checkout?listingId=shirt');
        await ready();
        await page.goBack();
        await until(() => released.length === 1, 'Back lets go of the item');
        assert.deepEqual(released[0], ['pi_1', 'Bearer token']);

        await page.goForward();
        await until(() => payments === 2, 'Forward starts a fresh payment');
        await ready();
        await page.reload();
        await until(() => payments === 3 && released.length === 2, 'refresh starts a fresh payment');
        assert.equal(released[1][0], 'pi_2', 'refresh lets go of the old payment, never the new one');

        await ready();
        await page.evaluate(() => window.enterAddress({ complete: true,
            value: { firstName: 'A', lastName: 'B', phone: '4155550100', address: { line1: '1 Main St' } } }));
        await page.locator('#submit:not([disabled])').click();
        await page.goto(origin + '/item');
        await page.waitForTimeout(700);
        assert.equal(released.length, 2, 'leaving while paying must not cancel the payment');
        console.log('PASS checkout lets go of the item on Back and refresh, but not while paying');
    } finally {
        await browser.close();
        server.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
