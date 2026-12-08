// Saves a layout guide picture for a map: node tools/guide.cjs <mapId> <out.png>   (needs `npm run dev:client` running)
const { chromium } = require('playwright');
const fs = require('node:fs');
(async () => {
  const [map, out] = process.argv.slice(2);
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(`http://localhost:5173/?guide=${map}`);
  await page.waitForFunction(() => window.__guide);
  const { png, ...placement } = await page.evaluate(() => window.__guide);
  fs.writeFileSync(out, Buffer.from(png.split(',')[1], 'base64'));
  console.log(JSON.stringify(placement));
  await browser.close();
})();
