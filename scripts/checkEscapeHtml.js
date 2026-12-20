// Self-check for public/js/core/escapeHtml.js: node scripts/checkEscapeHtml.js
const assert = require("assert");

(async () => {
  const { escapeHtml, safeIcon } = await import("../public/js/core/escapeHtml.js");

  assert.strictEqual(escapeHtml(`<b a="1" b='2'>&`), "&lt;b a=&quot;1&quot; b=&#39;2&#39;&gt;&amp;");
  assert.strictEqual(escapeHtml(null), "");
  assert.strictEqual(escapeHtml(0), "0");

  const icon = '<i class="fa-solid fa-bolt"></i>';
  assert.strictEqual(safeIcon(icon), icon);
  for (const other of [undefined, "", "N/A", `${icon}<b></b>`, '<i class="a" id="b"></i>', '<i class="a"><b></b></i>']) {
    assert.strictEqual(safeIcon(other), "", `${other} is not a plain icon`);
  }

  console.log("escapeHtml checks passed");
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
