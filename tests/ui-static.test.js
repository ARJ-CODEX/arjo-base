'use strict';
/* Static UI/law checks: CSP, links, copyright, no white, offline, guide. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const html = read('src/index.html');
const css = read('src/styles.css');
const renderer = read('src/renderer.js');
const main = read('main.js');
const pkg = JSON.parse(read('package.json'));

test('CSP is strict and offline', () => {
  assert.match(html, /default-src 'self'/);
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /object-src 'none'/);
  assert.doesNotMatch(html, /unsafe-inline|unsafe-eval/);
  assert.doesNotMatch(renderer + main, /fetch\(|XMLHttpRequest|WebSocket/);
});
test('exactly three A.R.J links in menu and footer, © A.R.J, no By-line', () => {
  const links = html.match(/class="arj-links"/g) || [];
  assert.equal(links.length, 2, 'menu + footer link sets');
  for (const href of ['https://github.com/ARJ-CODEX', 'https://arj-apps.pages.dev',
    'https://arj-donate.pages.dev']) {
    assert.equal(html.split('href="' + href + '"').length - 1, 2, href + ' twice');
  }
  assert.equal((html.match(/© A\.R\.J/g) || []).length, 2);
  assert.doesNotMatch(html + read('README.md') + read('GUIDE.md'), /By A\.R\.J/);
  assert.doesNotMatch(html, /© A\.R\.J \d{4}/, 'no year after copyright');
  // No external URL other than the three allowed links.
  const urls = html.match(/https?:\/\/[^\s"']+/g) || [];
  for (const url of urls) {
    assert.ok(['https://github.com/ARJ-CODEX', 'https://arj-apps.pages.dev',
      'https://arj-donate.pages.dev', 'https://example.com/a'].some((a) => url.startsWith(a)),
      'unexpected URL ' + url);
  }
});
test('no white in CSS or icon, ARJO red/gold/black present', () => {
  assert.doesNotMatch(css, /#fff\b|#ffffff|:\s*white\b|rgb\(\s*255\s*,\s*255\s*,\s*255/i);
  assert.match(css, /--red: #d61f2c/);
  assert.match(css, /--gold: #e8b028/);
  const icon = fs.readFileSync(path.join(root, 'assets/icon-512.png'));
  assert.ok(icon.length > 1000);
  assert.equal(icon.readUInt32BE(16), 512);
  assert.equal(icon.readUInt32BE(20), 512);
});
test('renderer never injects user text as HTML and never stores input', () => {
  assert.doesNotMatch(renderer, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  const stored = renderer.match(/localStorage\.setItem\([^)]*\)/g) || [];
  assert.equal(stored.length, 1, 'only preferences are stored');
  assert.match(stored[0], /PREF_KEY/);
});
test('all views and guide sections exist', () => {
  for (const view of ['encode', 'jwt', 'ids', 'time', 'batch', 'guide']) {
    assert.ok(html.includes('id="view-' + view + '"'), view + ' view');
    assert.ok(html.includes('data-view="' + view + '"'), view + ' nav');
  }
  for (const format of ['base64', 'base64url', 'base32', 'base32hex', 'base16',
    'hex', 'binary', 'url', 'html']) {
    assert.ok(html.includes('value="' + format + '"'), format + ' option');
  }
  assert.match(html, /not verified/i);
  assert.match(read('GUIDE.md'), /JWT/);
  assert.match(read('GUIDE.md'), /Batch/);
});
test('package metadata: proprietary, English, Linux targets', () => {
  assert.equal(pkg.author, 'A.R.J');
  assert.equal(pkg.license, 'SEE LICENSE IN LICENSE');
  assert.match(read('LICENSE'), /A\.R\.J Proprietary License/);
  assert.deepEqual(pkg.build.linux.target, ['AppImage', 'deb']);
  assert.equal(pkg.version, '1.0.0');
  assert.match(read('README.md'), /1\.0\.0|ARJO Base/);
});
test('main process hardening', () => {
  assert.match(main, /contextIsolation: true/);
  assert.match(main, /nodeIntegration: false/);
  assert.match(main, /sandbox: true/);
  assert.match(main, /setWindowOpenHandler/);
  assert.match(main, /will-navigate/);
  assert.doesNotMatch(main, /shell\.openExternal\((?!url)/);
});
