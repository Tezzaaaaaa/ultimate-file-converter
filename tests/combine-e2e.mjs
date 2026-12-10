import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { FFmpeg } from './support/ffmpeg-node.mjs';

// End-to-end: drop eight images in eight different formats and sizes into the
// built app, build an animation in each output format, and inspect the download.
// Usage: npm run build && node tests/combine-e2e.mjs  (CHROME=/path/to/chrome)

const root = resolve('dist'), fixtures = resolve('tests/fixtures-combine'), downloads = resolve('tests/downloads-combine');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.json': 'application/json', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const file = resolve(root, pathname === '/' ? 'index.html' : '.' + pathname);
    if (!file.startsWith(root)) throw Error('outside root');
    res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' });
    res.end(await readFile(file));
  } catch { if (!res.headersSent) { res.writeHead(404); res.end(); } }
});
await new Promise(ok => server.listen(4178, '127.0.0.1', ok));
await mkdir(fixtures, { recursive: true });
await mkdir(downloads, { recursive: true });

// Fixtures: eight formats, mixed dimensions, made by the bundled FFmpeg.
const ff = new FFmpeg();
await ff.load();
const specs = [
  ['01-a.png', 'red', '320x180', []], ['02-b.jpg', 'green', '200x200', ['-huffman', '0']],
  ['03-c.gif', 'blue', '100x300', []], ['04-d.webp', 'yellow', '400x100', []],
  ['05-e.bmp', 'cyan', '150x150', []], ['06-f.tiff', 'magenta', '240x160', []],
  ['07-g.png', 'orange', '64x64', []], ['08-h.jpg', 'white', '500x300', ['-huffman', '0']]
];
for (const [name, colour, size, extra] of specs) {
  await ff.exec(['-f', 'lavfi', '-i', `color=c=${colour}:s=${size}`, '-frames:v', '1', ...extra, name]);
  await writeFile(resolve(fixtures, name), await ff.readFile(name));
}
ff.terminate();

const browser = await chromium.launch({ headless: true, ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: ['--no-sandbox'] });
const page = await browser.newPage({ acceptDownloads: true });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
let failures = 0;
const check = (name, ok, detail = '') => { if (!ok) failures++; console.log((ok ? 'PASS: ' : 'FAIL: ') + name + (ok ? '' : ' ' + detail)); };

await page.goto('http://127.0.0.1:4178/#combine');
await page.setInputFiles('#combineFile', specs.map(s => resolve(fixtures, s[0])).reverse());
await page.waitForSelector('.combine-item');
check('all eight images listed', (await page.locator('.combine-item').count()) === 8);

await page.click('#combineSort');
const names = await page.locator('.combine-item .file-name').allTextContents();
check('sort by name orders the frames', names[0] === '01-a.png' && names[7] === '08-h.jpg', names.join());

await page.click('.combine-item[data-id] [data-act="down"]');
const moved = await page.locator('.combine-item .file-name').allTextContents();
check('move down swaps neighbours', moved[0] === '02-b.jpg' && moved[1] === '01-a.png', moved.join());
await page.click('#combineSort');

const magic = {
  gif: b => b.slice(0, 3).toString() === 'GIF',
  apng: b => b.slice(1, 4).toString() === 'PNG',
  webp: b => b.slice(8, 12).toString() === 'WEBP',
  mp4: b => b.slice(4, 8).toString() === 'ftyp',
  webm: b => b[0] === 0x1a && b[1] === 0x45
};
await page.fill('#combineMs', '300');
for (const format of Object.keys(magic)) {
  await page.selectOption('#combineFormat', format);
  await page.fill('#combineWidth', '320');
  await page.evaluate(() => { document.querySelector('#combineResult').hidden = true; });
  await page.click('#combineGo');
  try {
    await page.waitForSelector('#combineDownload', { timeout: 240000 });
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#combineDownload')]);
    const path = resolve(downloads, download.suggestedFilename());
    await download.saveAs(path);
    const bytes = await readFile(path);
    check(format + ' downloaded and valid (' + bytes.length + ' B, ' + download.suggestedFilename() + ')', magic[format](bytes) && bytes.length > 200);
    const info = await page.locator('#combineResult .combine-summary').textContent();
    check(format + ' reports 8 frames at 320 wide', /8 frames · 320×/.test(info), info);
  } catch (e) {
    check(format + ' built', false, (await page.locator('#combineSummary').textContent()) || e.message);
  }
  await page.evaluate(() => { document.querySelector('#combineResult').innerHTML = ''; });
}
check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close();
server.close();
if (failures) { console.log('FAIL: ' + failures); process.exit(1); }
console.log('PASS: all combine e2e checks succeeded.');
