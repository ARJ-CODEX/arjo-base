'use strict';
/* ARJO Base renderer. All user text is rendered via textContent/value only.
   Inputs are never persisted; only format preferences go to localStorage. */
(function () {
  const core = window.BaseCore;
  const api = window.baseApi || null;
  const $ = (id) => document.getElementById(id);

  let toastTimer = null;
  function toast(message) {
    const el = $('toast');
    el.textContent = message;
    el.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3600);
  }

  /* ---- navigation ---- */
  const drawer = $('drawer'), backdrop = $('backdrop');
  function setDrawer(open) {
    drawer.classList.toggle('is-open', open);
    backdrop.hidden = !open;
    $('menuBtn').setAttribute('aria-expanded', String(open));
  }
  $('menuBtn').addEventListener('click', () => setDrawer(true));
  $('drawerClose').addEventListener('click', () => setDrawer(false));
  backdrop.addEventListener('click', () => setDrawer(false));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') setDrawer(false);
  });
  for (const item of document.querySelectorAll('.nav-item')) {
    item.addEventListener('click', () => {
      for (const n of document.querySelectorAll('.nav-item')) n.classList.toggle('is-active', n === item);
      for (const v of document.querySelectorAll('.view')) {
        v.classList.toggle('is-active', v.id === 'view-' + item.dataset.view);
      }
      setDrawer(false);
    });
  }

  /* ---- preferences (format choices only, never input) ---- */
  const PREF_KEY = 'arjo-base-prefs-v1';
  function loadPrefs() {
    try {
      const raw = localStorage.getItem(PREF_KEY);
      if (!raw || raw.length > 2000) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) { return {}; }
  }
  function savePrefs() {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify({
        format: $('formatSelect').value,
        urlMode: $('urlMode').value,
        htmlMode: $('htmlMode').value,
        padding: $('optPadding').checked,
        upper: $('optUpper').checked,
        wrap: $('optWrap').checked,
        batchMode: $('batchMode').value,
        batchFormat: $('batchFormat').value,
        idKind: $('idKind').value,
      }));
    } catch (_) { /* preferences are optional; conversion still works */ }
  }
  function applyPrefs() {
    const p = loadPrefs();
    const setSelect = (id, allowed, value) => {
      if (allowed.includes(value)) $(id).value = value;
    };
    setSelect('formatSelect', core.FORMATS, p.format);
    setSelect('urlMode', ['component', 'full', 'form'], p.urlMode);
    setSelect('htmlMode', ['named', 'numeric', 'hex', 'minimal'], p.htmlMode);
    setSelect('batchMode', ['encode', 'decode'], p.batchMode);
    setSelect('batchFormat', core.FILE_FORMATS, p.batchFormat);
    setSelect('idKind', ['uuid4', 'uuid7', 'ulid'], p.idKind);
    if (typeof p.padding === 'boolean') $('optPadding').checked = p.padding;
    if (typeof p.upper === 'boolean') $('optUpper').checked = p.upper;
    if (typeof p.wrap === 'boolean') $('optWrap').checked = p.wrap;
  }

  /* ---- encode / decode ---- */
  let lastDirection = 'encode';
  function currentOptions() {
    return {
      padding: $('optPadding').checked,
      upper: $('optUpper').checked,
      wrap: $('optWrap').checked ? 76 : 0,
      urlMode: $('urlMode').value,
      htmlMode: $('htmlMode').value,
      allowSeparators: true,
    };
  }
  function syncOptionVisibility() {
    const format = $('formatSelect').value;
    $('urlModeWrap').hidden = format !== 'url';
    $('htmlModeWrap').hidden = format !== 'html';
    $('paddingWrap').hidden = !['base64', 'base64url', 'base32', 'base32hex'].includes(format);
    $('wrapWrap').hidden = !['base64', 'base64url', 'base32', 'base32hex'].includes(format);
    $('upperWrap').hidden = !['base16', 'hex'].includes(format);
    if (format === 'base16') $('optUpper').checked = true;
  }
  function byteLength(text) {
    try { return new TextEncoder().encode(text).length; } catch (_) { return text.length; }
  }
  function runConvert(direction) {
    lastDirection = direction;
    const format = $('formatSelect').value;
    const input = $('inputText').value;
    $('inputStats').textContent = input.length + ' characters · ' + byteLength(input) + ' UTF-8 bytes';
    $('convertError').textContent = '';
    $('convertWarn').textContent = '';
    if (!input) {
      $('outputText').value = '';
      $('outputStats').textContent = '';
      return;
    }
    try {
      if (direction === 'encode') {
        const out = core.encodeText(format, input, currentOptions());
        $('outputText').value = out;
        $('outputStats').textContent = out.length + ' characters';
      } else {
        const result = core.decodeText(format, input, currentOptions());
        $('outputText').value = result.text;
        $('outputStats').textContent = result.text.length + ' characters · ' + byteLength(result.text) + ' UTF-8 bytes';
        if (result.warnings.length) $('convertWarn').textContent = result.warnings.join(' ');
      }
    } catch (err) {
      // Honest failure: clear stale output so it can never be copied as a result.
      $('outputText').value = '';
      $('outputStats').textContent = '';
      $('convertError').textContent = err.message;
    }
  }
  $('encodeBtn').addEventListener('click', () => runConvert('encode'));
  $('decodeBtn').addEventListener('click', () => runConvert('decode'));
  let liveTimer = null;
  $('inputText').addEventListener('input', () => {
    if (liveTimer) clearTimeout(liveTimer);
    liveTimer = setTimeout(() => runConvert(lastDirection), 180);
  });
  for (const id of ['formatSelect', 'urlMode', 'htmlMode', 'optPadding', 'optUpper', 'optWrap']) {
    $(id).addEventListener('change', () => { syncOptionVisibility(); savePrefs(); runConvert(lastDirection); });
  }
  $('clearBtn').addEventListener('click', () => {
    $('inputText').value = '';
    $('detectResult').textContent = '';
    runConvert(lastDirection);
    $('inputText').focus();
  });
  $('swapBtn').addEventListener('click', () => {
    if (!$('outputText').value) { toast('Nothing to swap yet.'); return; }
    $('inputText').value = $('outputText').value;
    runConvert(lastDirection === 'encode' ? 'decode' : 'encode');
  });
  $('detectBtn').addEventListener('click', () => {
    const input = $('inputText').value;
    if (!input.trim()) { $('detectResult').textContent = 'Paste something first, then detect.'; return; }
    try {
      const found = core.detectFormat(input);
      $('detectResult').textContent = found.length
        ? 'Strictly decodes as: ' + found.map((f) => f.format + ' → “' + f.preview + '”').join(' · ')
        : 'No format strictly decodes this to readable text. It may be plain text, corrupt, or binary.';
    } catch (err) {
      $('detectResult').textContent = err.message;
    }
  });
  async function copyText(text, label) {
    if (!text) { toast('Nothing to copy.'); return; }
    if (!api) { toast('Copy needs the desktop app.'); return; }
    const result = await api.copyText(text);
    toast(result.ok ? label + ' copied and verified on the clipboard.' : 'Copy failed: ' + result.error);
  }
  $('copyBtn').addEventListener('click', () => copyText($('outputText').value, 'Result'));
  $('pasteBtn').addEventListener('click', async () => {
    if (!api) { toast('Paste needs the desktop app.'); return; }
    const result = await api.readClipboard();
    if (!result.ok) { toast('Paste failed: ' + result.error); return; }
    if (!result.text) { toast('Clipboard has no text.'); return; }
    $('inputText').value = result.text;
    runConvert(lastDirection);
    if (result.truncated) toast('Clipboard text was longer than the limit and was truncated.');
  });
  $('saveBtn').addEventListener('click', async () => {
    const text = $('outputText').value;
    if (!text) { toast('Nothing to save.'); return; }
    if (!api) { toast('Saving needs the desktop app.'); return; }
    const result = await api.saveText(text, 'arjo-base-output.txt');
    if (result.canceled) return;
    toast(result.ok ? 'Saved and verified: ' + result.path : 'Save failed: ' + result.error);
  });

  /* ---- JWT ---- */
  function kvList(rows) {
    const dl = document.createElement('dl');
    dl.className = 'kv';
    for (const [key, value] of rows) {
      const dt = document.createElement('dt'); dt.textContent = key;
      const dd = document.createElement('dd'); dd.textContent = value;
      dl.append(dt, dd);
    }
    return dl;
  }
  function inspectJwtUi() {
    $('jwtError').textContent = '';
    $('jwtResult').hidden = true;
    const token = $('jwtInput').value;
    if (!token.trim()) { $('jwtError').textContent = 'Paste a token first.'; return; }
    try {
      const info = core.inspectJwt(token);
      const statusText = {
        active: 'Status: active by its exp claim (signature NOT verified).',
        expired: 'Status: EXPIRED by its exp claim (signature NOT verified).',
        'not-yet-valid': 'Status: not valid yet by its nbf claim (signature NOT verified).',
        'no-expiry': 'Status: no expiry claim (signature NOT verified).',
      }[info.status];
      $('jwtStatus').textContent = statusText + ' Algorithm: ' + (info.alg || '(missing)') +
        '. Signature: ' + (info.signed ? info.signatureBytes + ' bytes' : 'empty') + '.';
      const list = $('jwtWarnings');
      list.textContent = '';
      for (const warning of info.warnings) {
        const li = document.createElement('li');
        li.textContent = warning;
        list.appendChild(li);
      }
      $('jwtHeader').textContent = JSON.stringify(info.header, null, 2);
      $('jwtPayload').textContent = JSON.stringify(info.payload, null, 2);
      const rows = [];
      for (const claim of ['iat', 'nbf', 'exp']) {
        rows.push([claim, info.times[claim]
          ? info.times[claim].seconds + ' → ' + info.times[claim].iso
          : '(absent or not a number)']);
      }
      rows.push(['Verification', 'NOT verified — decode only']);
      const times = $('jwtTimes');
      times.textContent = '';
      const heading = document.createElement('h3');
      heading.textContent = 'Time claims';
      times.append(heading, kvList(rows));
      $('jwtResult').hidden = false;
    } catch (err) {
      $('jwtError').textContent = err.message;
    }
  }
  $('jwtBtn').addEventListener('click', inspectJwtUi);
  $('jwtClearBtn').addEventListener('click', () => {
    $('jwtInput').value = '';
    $('jwtError').textContent = '';
    $('jwtResult').hidden = true;
  });
  $('jwtSampleBtn').addEventListener('click', () => {
    const now = Math.floor(Date.now() / 1000);
    const b64 = (obj) => core.encodeText('base64url', JSON.stringify(obj), { padding: false });
    $('jwtInput').value = b64({ alg: 'HS256', typ: 'JWT' }) + '.' +
      b64({ sub: 'demo-user', name: 'Demo', iat: now - 60, exp: now + 3600 }) +
      '.' + core.bytesToBase64(new Uint8Array(32).fill(7), true, false);
    inspectJwtUi();
  });

  /* ---- IDs ---- */
  $('idGenBtn').addEventListener('click', () => {
    $('idError').textContent = '';
    try {
      const count = Number($('idCount').value);
      const ids = core.generateIds($('idKind').value, count);
      $('idOutput').value = ids.map((id) => ($('idUpper').checked ? id.toUpperCase() : id)).join('\n');
      savePrefs();
    } catch (err) {
      $('idOutput').value = '';
      $('idError').textContent = err.message;
    }
  });
  $('idCopyBtn').addEventListener('click', () => copyText($('idOutput').value, 'IDs'));
  $('idKind').addEventListener('change', savePrefs);
  function inspectIdUi() {
    $('idInspectError').textContent = '';
    $('idInspectResult').hidden = true;
    const value = $('idInspectInput').value.trim();
    if (!value) { $('idInspectError').textContent = 'Paste an ID first.'; return; }
    try {
      let rows;
      if (/^[0-9A-Za-z]{26}$/.test(value)) {
        const info = core.parseUlid(value);
        rows = [['Type', 'ULID'], ['Normalized', info.ulid],
          ['Timestamp', info.timestampMs + ' ms → ' + info.timestampIso]];
      } else {
        const info = core.parseUuid(value);
        rows = [['Type', info.isNil ? 'Nil UUID' : info.isMax ? 'Max UUID' : 'UUID'],
          ['Normalized', info.uuid], ['Version', String(info.version)],
          ['Variant', info.variant]];
        if (info.timestampIso) rows.push(['Timestamp', info.timestampMs + ' ms → ' + info.timestampIso]);
      }
      const box = $('idInspectResult');
      box.textContent = '';
      box.appendChild(kvList(rows));
      box.hidden = false;
    } catch (err) {
      $('idInspectError').textContent = err.message;
    }
  }
  $('idInspectBtn').addEventListener('click', inspectIdUi);
  $('idInspectInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') inspectIdUi(); });

  /* ---- Timestamp ---- */
  function convertTimeUi() {
    $('timeError').textContent = '';
    $('timeResult').hidden = true;
    try {
      const info = core.convertTimestamp($('timeInput').value, $('timeUnit').value);
      const box = $('timeResult');
      box.textContent = '';
      box.appendChild(kvList([
        ['Detected unit', info.detectedUnit],
        ['Unix seconds', String(info.seconds)],
        ['Unix milliseconds', String(info.ms)],
        ['ISO 8601 (UTC)', info.iso],
        ['UTC', info.utc],
        ['Local time', info.local],
        ['Relative', info.relative],
      ]));
      box.hidden = false;
    } catch (err) {
      $('timeError').textContent = err.message;
    }
  }
  $('timeBtn').addEventListener('click', convertTimeUi);
  $('timeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') convertTimeUi(); });
  $('timeNowBtn').addEventListener('click', () => {
    $('timeInput').value = String(Math.floor(Date.now() / 1000));
    $('timeUnit').value = 'seconds';
    convertTimeUi();
  });

  /* ---- Batch ---- */
  let chosenFiles = []; // [{path, name, size}] from main; paths never rendered in full
  function renderChosen() {
    const list = $('batchList');
    list.textContent = '';
    for (const file of chosenFiles) {
      const card = document.createElement('div');
      card.className = 'card';
      const title = document.createElement('strong');
      title.textContent = file.name;
      const meta = document.createElement('p');
      meta.className = 'card-meta';
      meta.textContent = file.size + ' bytes';
      card.append(title, meta);
      list.appendChild(card);
    }
    const total = chosenFiles.reduce((sum, f) => sum + f.size, 0);
    $('batchChosen').textContent = chosenFiles.length
      ? chosenFiles.length + ' file(s) chosen, ' + total + ' bytes total (limits: 50 files; encode 5 MB each, 20 MB total; decode 48 MB each, 64 MB total; output 48 MB).'
      : 'No files chosen.';
    $('batchRunBtn').disabled = chosenFiles.length === 0;
  }
  $('batchPickBtn').addEventListener('click', async () => {
    $('batchError').textContent = '';
    if (!api) { $('batchError').textContent = 'Batch files need the desktop app.'; return; }
    const result = await api.pickBatchFiles();
    if (result.canceled) return;
    if (!result.ok) { $('batchError').textContent = result.error; return; }
    chosenFiles = result.files;
    $('batchHeadline').textContent = '';
    $('batchResults').textContent = '';
    renderChosen();
    // Validate the plan immediately so over-limit choices fail before running.
    try {
      core.planBatch(chosenFiles, $('batchMode').value, $('batchFormat').value);
    } catch (err) {
      $('batchError').textContent = err.message;
      $('batchRunBtn').disabled = true;
    }
  });
  for (const id of ['batchMode', 'batchFormat']) {
    $(id).addEventListener('change', () => {
      savePrefs();
      $('batchError').textContent = '';
      if (chosenFiles.length) {
        try {
          core.planBatch(chosenFiles, $('batchMode').value, $('batchFormat').value);
          $('batchRunBtn').disabled = false;
        } catch (err) {
          $('batchError').textContent = err.message;
          $('batchRunBtn').disabled = true;
        }
      }
    });
  }
  $('batchRunBtn').addEventListener('click', async () => {
    $('batchError').textContent = '';
    $('batchHeadline').textContent = 'Working…';
    $('batchResults').textContent = '';
    $('batchRunBtn').disabled = true;
    try {
      const result = await api.runBatch({
        files: chosenFiles.map((f) => f.path),
        mode: $('batchMode').value,
        format: $('batchFormat').value,
      });
      if (result.canceled) { $('batchHeadline').textContent = 'Canceled. Nothing was written.'; return; }
      if (!result.ok && !result.results) {
        $('batchHeadline').textContent = '';
        $('batchError').textContent = result.error || 'Batch failed.';
        return;
      }
      $('batchHeadline').textContent = result.summary.headline +
        (result.outputDir ? ' Output folder: ' + result.outputDir : '');
      const list = $('batchResults');
      for (const entry of result.results) {
        const card = document.createElement('div');
        card.className = 'card ' + (entry.ok ? 'is-ok' : 'is-fail');
        const title = document.createElement('strong');
        title.textContent = (entry.ok ? '✓ ' : '✗ ') + entry.name +
          (entry.ok ? ' → ' + entry.outputName : '');
        const meta = document.createElement('p');
        meta.className = 'card-meta';
        meta.textContent = entry.ok
          ? entry.inputBytes + ' bytes in → ' + entry.outputBytes + ' bytes out, verified by read-back.'
          : 'Failed: ' + entry.error;
        card.append(title, meta);
        list.appendChild(card);
      }
    } catch (err) {
      $('batchHeadline').textContent = '';
      $('batchError').textContent = 'Batch failed: ' + err.message;
    } finally {
      $('batchRunBtn').disabled = chosenFiles.length === 0;
    }
  });

  applyPrefs();
  syncOptionVisibility();
  renderChosen();
})();
