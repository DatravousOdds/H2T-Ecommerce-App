// Run with node scripts/checkCategoryTilt.cjs from the repository root.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

async function check() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error));
    let requests = 0;
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    await page.route('**/*', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html>
          <link rel="stylesheet" href="/css/pages/index.css">
          <style>
            body { margin: 100px 0; height: 200vh }
            a, .category { display: block; width: 200px; height: 200px }
          </style>
          <section id="category"><div class="category-wrapper">
            <a href="#shop"><div class="category"><img alt="Sneakers"></div></a>
          </div></section>
          <script type="module">
            import { enableCategoryTilt } from '/js/components/categoryTilt.js';
            enableCategoryTilt(document.querySelector('#category'));
          </script>`,
      });
      if (path.endsWith('/three-matrix.min.js')) {
        requests++;
        await pending;
      }
      return route.fulfill({ path: 'public' + path });
    });

    await page.goto('http://test.local/');
    assert.equal(requests, 0);
    const download = page.waitForRequest('**/three-matrix.min.js');
    await page.mouse.move(100, 200);
    await download;
    await page.mouse.move(300, 200);
    release();
    await page.waitForLoadState('networkidle');
    const drift = () => page.locator('img').evaluate(img => img.style.translate);
    assert.equal(await drift(), '', 'late module load must respect pointer leave');

    await page.mouse.move(50, 180);
    await page.waitForFunction(() => document.querySelector('img').style.translate);
    const vertical = async () => Number.parseFloat((await drift()).split(' ')[1]);
    assert.ok(await vertical() < 0);
    await page.evaluate(() => window.scrollBy(0, 50));
    await page.mouse.move(60, 180);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await vertical() > 0, 'pointer is now below the center of the disc');

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => !document.querySelector('img').style.translate);
    assert.equal(requests, 1);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

check().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
