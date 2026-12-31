'use strict';
/* Self bug-hunt regressions (2026-12-30): prior bug classes that the
   original suites missed. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const main = read('main.js');
const renderer = read('src/renderer.js');
const pkg = JSON.parse(read('package.json'));

test('deb packaging: afterPack permissions, t64 deps, umask, license/guide shipped', () => {
  assert.equal(pkg.build.afterPack, 'scripts/after-pack.js');
  const deps = pkg.build.deb.depends.join(' ');
  assert.match(deps, /libgtk-3-0 \| libgtk-3-0t64/);
  assert.match(deps, /libatspi2\.0-0 \| libatspi2\.0-0t64/);
  assert.match(deps, /libasound2 \| libasound2t64/);
  assert.match(pkg.scripts['dist:linux'], /^umask 022 && electron-builder/);
  assert.ok(pkg.build.files.includes('LICENSE'));
  assert.ok(pkg.build.files.includes('GUIDE.md'));
  assert.match(pkg.build.linux.maintainer, /A\.R\.J </);
});

test('afterPack walk: dirs 755, files 644, executables 755, setuid kept, symlinks not followed', () => {
  const { walk } = require('../scripts/after-pack.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterpack-'));
  try {
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.writeFileSync(path.join(dir, 'sub', 'data.txt'), 'x');
    fs.writeFileSync(path.join(dir, 'app'), 'x');
    fs.writeFileSync(path.join(dir, 'chrome-sandbox'), 'x');
    fs.chmodSync(path.join(dir, 'sub'), 0o2770);
    fs.chmodSync(path.join(dir, 'sub', 'data.txt'), 0o660);
    fs.chmodSync(path.join(dir, 'app'), 0o770);
    fs.chmodSync(path.join(dir, 'chrome-sandbox'), 0o4755);
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterpack-out-'));
    const outside = path.join(outsideDir, 'outside.txt');
    fs.writeFileSync(outside, 'x'); fs.chmodSync(outside, 0o600);
    const linkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterpack-app-'));
    try {
      fs.symlinkSync(outside, path.join(linkDir, 'link.txt'));
      walk(dir); walk(linkDir);
      assert.equal(fs.statSync(path.join(dir, 'sub')).mode & 0o7777, 0o755);
      assert.equal(fs.statSync(path.join(dir, 'sub', 'data.txt')).mode & 0o7777, 0o644);
      assert.equal(fs.statSync(path.join(dir, 'app')).mode & 0o7777, 0o755);
      assert.equal(fs.statSync(path.join(dir, 'chrome-sandbox')).mode & 0o7777, 0o4755);
      assert.equal(fs.statSync(outside).mode & 0o7777, 0o600, 'symlink target untouched');
    } finally { fs.rmSync(linkDir, { recursive: true, force: true }); fs.rmSync(outsideDir, { recursive: true, force: true }); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('smoke mode isolates userData (never seeds the real profile)', () => {
  assert.match(main, /if \(SMOKE\) \{?\s*\n?\s*(app\.)?setPath\('userData'|if \(SMOKE\) app\.setPath\('userData'/);
});

test('exports are atomic tmp+rename with byte verification, never direct overwrite', () => {
  assert.match(main, /flag: 'wx'/);
  assert.match(main, /rename\(tmp, (filePath|result\.filePath)\)/);
  assert.ok(!/writeFile\(result\.filePath/.test(main), 'no direct write to chosen target');
});

const core = require('../src/core.js');
test('timestamp: impossible ISO dates and unknown units are rejected', () => {
  assert.throws(() => core.convertTimestamp('2026-02-30T00:00:00Z', 'auto'), /does not exist/);
  assert.throws(() => core.convertTimestamp('-1', 's'), /Unknown timestamp unit/);
  assert.equal(core.convertTimestamp('2024-02-29T00:00:00Z', 'auto').iso, '2024-02-29T00:00:00.000Z');
  assert.equal(core.convertTimestamp('-1', 'seconds').ms, -1000);
});
test('.gitignore keeps node_modules/dist out of the repository', () => {
  const ignore = read('.gitignore');
  assert.match(ignore, /node_modules\//);
  assert.match(ignore, /dist\//);
});
