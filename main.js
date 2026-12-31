'use strict';
const { app, BrowserWindow, clipboard, ipcMain, dialog, shell, Menu } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const core = require('./src/core.js');

const SMOKE = process.env.ARJO_BASE_SMOKE === '1';
if (SMOKE) {
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'arjo-base-smoke-')));
}
/* Anchor hrefs are normalized by Chromium: a bare origin gains a trailing
   slash. Allow both spellings or two of the three A.R.J links do nothing. */
const ALLOWED_EXTERNAL = new Set([
  'https://github.com/ARJ-CODEX',
  'https://arj-apps.pages.dev',
  'https://arj-apps.pages.dev/',
  'https://arj-donate.pages.dev',
  'https://arj-donate.pages.dev/',
]);

let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1120, height: 780, minWidth: 480, minHeight: 560,
    title: 'ARJO Base',
    icon: path.join(__dirname, 'assets', 'icon-256.png'),
    backgroundColor: '#150c0a',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (ALLOWED_EXTERNAL.has(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  const indexUrl = require('url').pathToFileURL(path.join(__dirname, 'src', 'index.html')).href;
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== indexUrl && !url.startsWith(indexUrl + '#') && !url.startsWith(indexUrl + '?')) {
      event.preventDefault();
    }
  });
  win.on('closed', () => { win = null; });
  return win;
}

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

/* Write bytes without ever overwriting: temp file in the same folder,
   hard-link into place (fails if the target exists), read back and verify. */
async function writeVerifiedNoOverwrite(dir, outputName, bytes) {
  const safeName = core.sanitizeFileName(outputName);
  let candidate = safeName;
  for (let attempt = 0; attempt < 200; attempt++) {
    const target = path.join(dir, candidate);
    if (path.dirname(target) !== dir) throw new Error('Output path escaped the chosen folder.');
    const temp = path.join(dir, '.arjo-base-tmp-' + crypto.randomBytes(8).toString('hex'));
    try {
      await fs.promises.writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
      try {
        await fs.promises.link(temp, target);
      } catch (err) {
        if (err.code === 'EEXIST') {
          const dot = safeName.lastIndexOf('.');
          candidate = dot > 0
            ? safeName.slice(0, dot) + ' (' + (attempt + 2) + ')' + safeName.slice(dot)
            : safeName + ' (' + (attempt + 2) + ')';
          continue;
        }
        throw err;
      }
      const readBack = await fs.promises.readFile(target);
      if (readBack.length !== bytes.length || sha256(readBack) !== sha256(bytes)) {
        await fs.promises.unlink(target).catch(() => {});
        throw new Error('Read-back verification failed; the bad output was removed.');
      }
      return candidate;
    } finally {
      await fs.promises.unlink(temp).catch(() => {});
    }
  }
  throw new Error('Could not find a free output name after 200 attempts.');
}

/* Core batch engine, shared by IPC and the smoke test.
   Returns honest per-file results; partial success is never "all ok". */
async function runBatchToDir(filePaths, mode, format, outputDir) {
  if (!Array.isArray(filePaths) || filePaths.length === 0) {
    return { ok: false, error: 'Choose at least one file.' };
  }
  if (filePaths.length > core.LIMITS.maxBatchFiles) {
    return { ok: false, error: 'Too many files: ' + filePaths.length + ' chosen, limit is ' + core.LIMITS.maxBatchFiles + '. Nothing was processed.' };
  }
  const dirStat = await fs.promises.stat(outputDir).catch(() => null);
  if (!dirStat || !dirStat.isDirectory()) return { ok: false, error: 'Output folder is not a folder.' };
  const realDir = await fs.promises.realpath(outputDir);

  const entries = [];
  for (const filePath of filePaths) {
    if (typeof filePath !== 'string' || !filePath || filePath.length > 4096) {
      entries.push({ name: '(invalid path)', size: 0, statError: 'Invalid file path.' });
      continue;
    }
    try {
      const stat = await fs.promises.stat(filePath);
      if (!stat.isFile()) {
        entries.push({ name: path.basename(filePath), size: 0, statError: 'Not a regular file.' });
      } else {
        entries.push({ path: filePath, name: path.basename(filePath), size: stat.size });
      }
    } catch (err) {
      entries.push({ name: path.basename(filePath), size: 0, statError: 'Cannot read file: ' + err.message });
    }
  }
  let plan;
  try {
    plan = core.planBatch(entries.filter((e) => !e.statError), mode, format);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  const planned = new Map();
  let planIndex = 0;
  for (const entry of entries) {
    if (!entry.statError) planned.set(entry, plan.items[planIndex++]);
  }

  const results = [];
  let totalOutput = 0;
  for (const entry of entries) {
    const name = core.sanitizeFileName(entry.name);
    if (entry.statError) {
      results.push({ ok: false, name, error: entry.statError });
      continue;
    }
    try {
      const bytes = await fs.promises.readFile(entry.path);
      if (bytes.length !== entry.size) {
        throw new Error('File changed while reading (' + entry.size + ' → ' + bytes.length + ' bytes). Skipped.');
      }
      const perFileLimit = mode === 'decode'
        ? core.LIMITS.maxBatchDecodeFileBytes : core.LIMITS.maxBatchFileBytes;
      if (bytes.length > perFileLimit) {
        throw new Error('File grew past the per-file limit for ' + mode + ' (' +
          perFileLimit + ' bytes). Skipped.');
      }
      let outputBytes;
      if (mode === 'encode') {
        outputBytes = Buffer.from(core.encodeBytes(format, new Uint8Array(bytes)) + '\n', 'utf8');
      } else {
        const text = core.bytesToText(new Uint8Array(bytes));
        outputBytes = Buffer.from(core.decodeToBytes(format, text));
      }
      if (totalOutput + outputBytes.length > core.LIMITS.maxBatchOutputBytes) {
        throw new Error('Batch output limit (48 MB, ' + core.LIMITS.maxBatchOutputBytes + ' bytes) would be exceeded. Skipped.');
      }
      const outputName = await writeVerifiedNoOverwrite(realDir, planned.get(entry).outputName, outputBytes);
      totalOutput += outputBytes.length;
      results.push({ ok: true, name, outputName, inputBytes: bytes.length, outputBytes: outputBytes.length });
    } catch (err) {
      results.push({ ok: false, name, error: err.message });
    }
  }
  const summary = core.summarizeBatch(results);
  return { ok: summary.allOk, results, summary, outputDir: realDir };
}

/* Atomic export: unique tmp beside the target (wx, never follows a planted
   symlink), byte-verify the tmp, then rename over the target (a symlink
   target is replaced, not followed). A failed write leaves the old file. */
async function writeExportVerified(filePath, buffer, mode = 0o644) {
  const tmp = filePath + '.tmp-' + process.pid + '-' + require('crypto').randomBytes(6).toString('hex');
  try {
    await fs.promises.writeFile(tmp, buffer, { mode, flag: 'wx' });
    await fs.promises.chmod(tmp, mode).catch(() => {});
    const written = await fs.promises.readFile(tmp);
    if (!written.equals(buffer)) throw new Error('Write verification failed.');
    await fs.promises.rename(tmp, filePath);
  } catch (err) {
    try { await fs.promises.unlink(tmp); } catch (_) { /* already gone */ }
    throw err;
  }
}

function registerIpc() {
  const fromMainWindow = (e) => !!win && !win.isDestroyed() && e.sender === win.webContents;

  ipcMain.handle('base:copy', (e, text) => {
    if (!fromMainWindow(e)) return { ok: false, error: 'Rejected.' };
    if (typeof text !== 'string' || !text) return { ok: false, error: 'Nothing to copy.' };
    if (text.length > core.LIMITS.maxOutputChars) return { ok: false, error: 'Text is too large to copy.' };
    try {
      clipboard.writeText(text);
      if (clipboard.readText() !== text) return { ok: false, error: 'Clipboard read-back did not match.' };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('base:read-clipboard', (e) => {
    if (!fromMainWindow(e)) return { ok: false, error: 'Rejected.' };
    try {
      const text = clipboard.readText();
      const truncated = text.length > core.LIMITS.maxTextChars;
      return { ok: true, text: truncated ? text.slice(0, core.LIMITS.maxTextChars) : text, truncated };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('base:save-text', async (e, payload) => {
    if (!fromMainWindow(e)) return { ok: false, error: 'Rejected.' };
    const text = payload && payload.text;
    if (typeof text !== 'string' || !text) return { ok: false, error: 'Nothing to save.' };
    if (text.length > core.LIMITS.maxOutputChars) return { ok: false, error: 'Text is too large to save.' };
    const result = await dialog.showSaveDialog(win, {
      title: 'Save ARJO Base output',
      defaultPath: core.sanitizeFileName(payload.defaultName || 'arjo-base-output.txt'),
      filters: [{ name: 'Text', extensions: ['txt'] }],
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    try {
      const bytes = Buffer.from(text, 'utf8');
      await writeExportVerified(result.filePath, bytes, 0o600);
      return { ok: true, path: result.filePath };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('base:pick-batch-files', async (e) => {
    if (!fromMainWindow(e)) return { ok: false, error: 'Rejected.' };
    const result = await dialog.showOpenDialog(win, {
      title: 'Choose files to encode or decode',
      properties: ['openFile', 'multiSelections'],
    });
    if (result.canceled || !result.filePaths.length) return { ok: false, canceled: true };
    if (result.filePaths.length > core.LIMITS.maxBatchFiles) {
      return { ok: false, error: 'Too many files: ' + result.filePaths.length + ' chosen, limit is ' + core.LIMITS.maxBatchFiles + '. Choose fewer files.' };
    }
    const files = [];
    for (const filePath of result.filePaths) {
      try {
        const stat = await fs.promises.stat(filePath);
        if (!stat.isFile()) return { ok: false, error: '"' + path.basename(filePath) + '" is not a regular file.' };
        files.push({ path: filePath, name: path.basename(filePath), size: stat.size });
      } catch (err) {
        return { ok: false, error: 'Cannot read "' + path.basename(filePath) + '": ' + err.message };
      }
    }
    return { ok: true, files };
  });

  ipcMain.handle('base:run-batch', async (e, payload) => {
    if (!fromMainWindow(e)) return { ok: false, error: 'Rejected.' };
    if (!payload || typeof payload !== 'object') return { ok: false, error: 'Invalid batch request.' };
    const { files, mode, format } = payload;
    if (!Array.isArray(files) || !core.FILE_FORMATS.includes(format) || !['encode', 'decode'].includes(mode)) {
      return { ok: false, error: 'Invalid batch request.' };
    }
    const picked = await dialog.showOpenDialog(win, {
      title: 'Choose the output folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, canceled: true };
    try {
      return await runBatchToDir(files, mode, format, picked.filePaths[0]);
    } catch (err) {
      return { ok: false, error: 'Batch failed: ' + err.message };
    }
  });

  ipcMain.handle('base:open-external', (e, url) => {
    if (!fromMainWindow(e)) return { ok: false, error: 'Rejected.' };
    if (ALLOWED_EXTERNAL.has(url)) { shell.openExternal(url); return { ok: true }; }
    return { ok: false, error: 'Link not allowed.' };
  });
}

async function runSmoke() {
  const out = { ok: false, checks: [] };
  const consoleErrors = [];
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) consoleErrors.push(message);
  });
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('load timeout')), 15000);
      win.webContents.once('did-finish-load', () => { clearTimeout(t); resolve(); });
    });
    await new Promise((r) => setTimeout(r, 500));

    out.ui = await win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const result = {};
      const input = document.querySelector('#inputText');
      input.value = 'Hello, ARJO Base! é✓';
      document.querySelector('#encodeBtn').click();
      result.encoded = document.querySelector('#outputText').value;
      input.value = result.encoded;
      document.querySelector('#decodeBtn').click();
      result.roundTrip = document.querySelector('#outputText').value;
      // Corrupt input: error shown, stale output cleared (no false success).
      input.value = '!!!not-base64!!!';
      document.querySelector('#decodeBtn').click();
      result.corruptError = document.querySelector('#convertError').textContent;
      result.corruptOutput = document.querySelector('#outputText').value;
      // JWT sample + inspect
      document.querySelector('[data-view="jwt"]').click();
      document.querySelector('#jwtSampleBtn').click();
      result.jwtStatus = document.querySelector('#jwtStatus').textContent;
      result.jwtHeader = document.querySelector('#jwtHeader').textContent;
      // IDs
      document.querySelector('[data-view="ids"]').click();
      document.querySelector('#idCount').value = '10';
      document.querySelector('#idGenBtn').click();
      result.idLines = document.querySelector('#idOutput').value.split('\\n').filter(Boolean).length;
      document.querySelector('#idInspectInput').value =
        document.querySelector('#idOutput').value.split('\\n')[0];
      document.querySelector('#idInspectBtn').click();
      result.idInspect = document.querySelector('#idInspectResult').textContent;
      // Timestamp
      document.querySelector('[data-view="time"]').click();
      document.querySelector('#timeInput').value = '1767000000';
      document.querySelector('#timeBtn').click();
      result.timeResult = document.querySelector('#timeResult').textContent;
      // Long unbroken input must not overflow the encode view.
      document.querySelector('[data-view="encode"]').click();
      input.value = 'x'.repeat(5000);
      document.querySelector('#encodeBtn').click();
      await sleep(150);
      result.longOutput = document.querySelector('#outputText').value.length;
      // Drawer + menu links
      document.querySelector('#menuBtn').click();
      await sleep(350);
      const drawer = document.querySelector('#drawer');
      const foot = document.querySelector('.arj-menu-foot').getBoundingClientRect();
      result.drawerOpen = drawer.classList.contains('is-open');
      result.menuFootInView = foot.bottom <= window.innerHeight + 1 && foot.top >= 0;
      result.menuLinks = drawer.querySelectorAll('.arj-links a').length;
      document.querySelector('#drawerClose').click();
      result.hrefs = Array.from(document.querySelectorAll('.arj-links a')).map((a) => a.href);
      return result;
    })()`);

    // Real batch engine: 2 good files + 1 corrupt decode, overwrite guard.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arjo-base-batch-'));
    const inDir = path.join(tmp, 'in'); const outDir = path.join(tmp, 'out');
    fs.mkdirSync(inDir); fs.mkdirSync(outDir);
    const binPath = path.join(inDir, 'data.bin');
    const binBytes = crypto.randomBytes(4096);
    fs.writeFileSync(binPath, binBytes);
    const txtPath = path.join(inDir, 'note.txt');
    fs.writeFileSync(txtPath, 'plain note é\n');
    const enc = await runBatchToDir([binPath, txtPath], 'encode', 'base64', outDir);
    const encodedFile = path.join(outDir, 'data.bin.b64');
    const backDir = path.join(tmp, 'back'); fs.mkdirSync(backDir);
    const dec = await runBatchToDir([encodedFile], 'decode', 'base64', backDir);
    const restored = fs.readFileSync(path.join(backDir, 'data.bin'));
    // Corrupt file in a decode batch: partial, never all-ok.
    const badPath = path.join(inDir, 'bad.b64');
    fs.writeFileSync(badPath, '%%corrupt%%');
    const partial = await runBatchToDir([encodedFile, badPath], 'decode', 'base64', backDir);
    // Overwrite guard: pre-existing output keeps its content, new name used.
    const guardDir = path.join(tmp, 'guard'); fs.mkdirSync(guardDir);
    fs.writeFileSync(path.join(guardDir, 'note.txt.b64'), 'ORIGINAL');
    const guard = await runBatchToDir([txtPath], 'encode', 'base64', guardDir);
    out.batch = {
      encOk: enc.ok, decOk: dec.ok,
      restoredMatches: sha256(restored) === sha256(binBytes),
      partialOk: partial.ok, partialHeadline: partial.summary.headline,
      partialResults: partial.results.map((r) => r.ok),
      guardOriginalKept: fs.readFileSync(path.join(guardDir, 'note.txt.b64'), 'utf8') === 'ORIGINAL',
      guardOutputName: guard.results[0] && guard.results[0].outputName,
      tempLeftovers: fs.readdirSync(guardDir).filter((f) => f.startsWith('.arjo-base-tmp-')).length,
    };
    fs.rmSync(tmp, { recursive: true, force: true });

    if (process.env.ARJO_BASE_SHOT) {
      const image = await win.webContents.capturePage();
      fs.writeFileSync(process.env.ARJO_BASE_SHOT, image.toPNG());
    }
    const views = ['encode', 'jwt', 'ids', 'time', 'batch', 'guide'];
    for (const [w, h] of [[1120, 780], [820, 640], [520, 720], [480, 560]]) {
      win.setSize(w, h);
      await new Promise((r) => setTimeout(r, 300));
      for (const view of views) {
        const report = await win.webContents.executeJavaScript(`(() => {
          document.querySelector('[data-view="${view}"]').click();
          const de = document.documentElement;
          const footer = document.querySelector('.arj-footer').getBoundingClientRect();
          const main = document.querySelector('main').getBoundingClientRect();
          let worst = 0;
          for (const el of document.querySelectorAll('#view-${view} *')) {
            const r = el.getBoundingClientRect();
            if (r.width && (r.right > window.innerWidth + 1 || r.left < -1)) {
              worst = Math.max(worst, r.right - window.innerWidth, -r.left);
            }
          }
          return {
            view: '${view}', innerW: window.innerWidth,
            hOverflow: de.scrollWidth > de.clientWidth + 1,
            worstElementOverflow: Math.round(worst),
            footerOverlapsMain: footer.top < main.bottom - 1,
            footerBottom: Math.round(footer.bottom), innerH: window.innerHeight,
            links: document.querySelectorAll('.arj-links a').length,
            copyText: (document.querySelector('.arj-footer .arj-copy') || {}).textContent || '',
            bridge: typeof window.baseApi,
            title: document.title,
          };
        })()`);
        out.checks.push({ size: w + 'x' + h, ...report });
      }
    }
    out.consoleErrors = consoleErrors;
    out.ok = out.ui.encoded.length > 0 &&
      out.ui.roundTrip === 'Hello, ARJO Base! é✓' &&
      out.ui.corruptError.length > 0 && out.ui.corruptOutput === '' &&
      out.ui.jwtStatus.includes('NOT verified') && out.ui.jwtHeader.includes('HS256') &&
      out.ui.idLines === 10 && out.ui.idInspect.includes('UUID') &&
      out.ui.timeResult.includes('2025') && out.ui.longOutput > 6000 &&
      out.ui.drawerOpen && out.ui.menuFootInView && out.ui.menuLinks === 3 &&
      out.ui.hrefs.includes('https://arj-apps.pages.dev/') &&
      out.ui.hrefs.includes('https://arj-donate.pages.dev/') &&
      out.batch.encOk && out.batch.decOk && out.batch.restoredMatches &&
      out.batch.partialOk === false && out.batch.partialHeadline.startsWith('Partial') &&
      out.batch.guardOriginalKept && out.batch.tempLeftovers === 0 &&
      consoleErrors.length === 0 &&
      out.checks.every((c) => !c.hOverflow && c.worstElementOverflow <= 1 &&
        !c.footerOverlapsMain && c.links === 6 &&
        c.copyText.trim() === '© A.R.J' && c.bridge === 'object' &&
        Math.abs(c.footerBottom - c.innerH) <= 1);
  } catch (err) {
    out.error = err.message;
  }
  console.log('ARJO_BASE_SMOKE ' + JSON.stringify(out));
  app.exit(out.ok ? 0 : 1);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock && !SMOKE) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.whenReady().then(() => {
    registerIpc();
    createWindow();
    if (SMOKE) runSmoke();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}
