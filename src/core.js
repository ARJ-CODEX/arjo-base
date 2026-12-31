'use strict';
/* ARJO Base core: pure encoding logic, shared by renderer and tests.
   No network, no storage of user input. Every decoder is strict:
   corrupt input is an error, never a silent partial success. */
(function (global) {
  const LIMITS = Object.freeze({
    maxTextChars: 1000000,        // single encode/decode input
    maxOutputChars: 4000000,
    maxJwtChars: 100000,
    maxBatchFiles: 50,
    maxBatchFileBytes: 5 * 1024 * 1024,          // encode input, per file
    maxBatchTotalBytes: 20 * 1024 * 1024,        // encode input, total
    /* Encoded files are larger than their source (binary is 9x), so decode
       input gets its own, larger caps; otherwise the app could not decode
       its own batch output. */
    maxBatchDecodeFileBytes: 48 * 1024 * 1024,   // decode input, per file
    maxBatchDecodeTotalBytes: 64 * 1024 * 1024,  // decode input, total
    /* Covers one maximum 5 MiB binary encode (~47.2 MB of text). Checked
       up front in planBatch via an upper-bound output estimate. */
    maxBatchOutputBytes: 48 * 1024 * 1024,
    maxIdCount: 1000,
  });

  class BaseError extends Error {
    constructor(message) { super(message); this.name = 'BaseError'; }
  }
  function fail(msg) { throw new BaseError(msg); }

  function assertText(input, cap) {
    if (typeof input !== 'string') fail('Input must be text.');
    if (input.length > (cap || LIMITS.maxTextChars)) {
      fail('Input is too large: ' + input.length + ' characters (limit ' +
        (cap || LIMITS.maxTextChars) + '). Nothing was converted.');
    }
    // Lone surrogates would be silently replaced by TextEncoder: refuse.
    for (let i = 0; i < input.length; i++) {
      const c = input.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff) {
        const n = input.charCodeAt(i + 1);
        if (!(n >= 0xdc00 && n <= 0xdfff)) fail('Input contains a lone surrogate at position ' + i + '; it cannot be encoded as UTF-8.');
        i++;
      } else if (c >= 0xdc00 && c <= 0xdfff) {
        fail('Input contains a lone surrogate at position ' + i + '; it cannot be encoded as UTF-8.');
      }
    }
    return input;
  }
  function assertOutput(out) {
    if (out.length > LIMITS.maxOutputChars) {
      fail('Output would be ' + out.length + ' characters (limit ' + LIMITS.maxOutputChars + '). Nothing was produced.');
    }
    return out;
  }
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  function textToBytes(text) { return encoder.encode(assertText(text)); }
  function bytesToText(bytes) {
    try { return decoder.decode(bytes); }
    catch (_) { fail('Decoded bytes are not valid UTF-8. The input is corrupt or was not text.'); }
  }

  /* ---------------- Base64 / Base64url ---------------- */
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  function bytesToBase64(bytes, urlSafe, padding) {
    const alpha = urlSafe ? B64URL : B64;
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
      const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
      out += alpha[a >> 2] + alpha[((a & 3) << 4) | ((b || 0) >> 4)];
      if (b === undefined) { if (padding) out += '=='; }
      else {
        out += alpha[((b & 15) << 2) | ((c || 0) >> 6)];
        if (c === undefined) { if (padding) out += '='; }
        else out += alpha[c & 63];
      }
    }
    return out;
  }
  function base64ToBytes(input, urlSafe, cap) {
    assertText(input, cap);
    const compact = input.replace(/\s+/g, '');
    if (!compact) return new Uint8Array(0);
    const alpha = urlSafe ? B64URL : B64;
    const label = urlSafe ? 'Base64url' : 'Base64';
    const padAt = compact.indexOf('=');
    let body = compact, pad = 0;
    if (padAt !== -1) {
      body = compact.slice(0, padAt);
      const tail = compact.slice(padAt);
      if (!/^={1,2}$/.test(tail)) fail(label + ': padding "=" may only appear once or twice at the very end.');
      pad = tail.length;
      if (compact.length % 4 !== 0) fail(label + ': padded length must be a multiple of 4.');
    }
    const map = new Map(Array.from(alpha, (ch, i) => [ch, i]));
    const vals = new Array(body.length);
    for (let i = 0; i < body.length; i++) {
      const v = map.get(body[i]);
      if (v === undefined) {
        const other = urlSafe ? '+/' : '-_';
        if (other.includes(body[i])) fail(label + ': character "' + body[i] + '" belongs to the other Base64 variant. Switch the variant and try again.');
        fail(label + ': invalid character "' + body[i] + '" at position ' + i + '.');
      }
      vals[i] = v;
    }
    if (body.length % 4 === 1) fail(label + ': length is impossible (a final group of 1 character).');
    if (pad === 1 && body.length % 4 !== 3) fail(label + ': one "=" needs a final group of 3 characters.');
    if (pad === 2 && body.length % 4 !== 2) fail(label + ': two "=" need a final group of 2 characters.');
    const rem = body.length % 4;
    const outLen = Math.floor(body.length / 4) * 3 + (rem === 0 ? 0 : rem - 1);
    const out = new Uint8Array(outLen);
    let o = 0;
    for (let i = 0; i < body.length; i += 4) {
      const n = Math.min(4, body.length - i);
      const v0 = vals[i], v1 = vals[i + 1], v2 = vals[i + 2] || 0, v3 = vals[i + 3] || 0;
      out[o++] = (v0 << 2) | (v1 >> 4);
      if (n > 2) out[o++] = ((v1 & 15) << 4) | (v2 >> 2);
      if (n > 3) out[o++] = ((v2 & 3) << 6) | v3;
    }
    // Canonical check: rejects non-zero pad bits (e.g. "QR==" for "A").
    if (bytesToBase64(out, urlSafe, false) !== body) {
      fail(label + ': non-canonical encoding (unused pad bits are not zero). Refusing to guess.');
    }
    return out;
  }

  /* ---------------- Base32 (RFC 4648) ---------------- */
  const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const B32HEX = '0123456789ABCDEFGHIJKLMNOPQRSTUV';
  function bytesToBase32(bytes, hex, padding) {
    const alpha = hex ? B32HEX : B32;
    let out = '', bits = 0, value = 0;
    for (const byte of bytes) {
      value = (value << 8) | byte; bits += 8;
      while (bits >= 5) { out += alpha[(value >>> (bits - 5)) & 31]; bits -= 5; }
    }
    if (bits > 0) out += alpha[(value << (5 - bits)) & 31];
    if (padding) while (out.length % 8) out += '=';
    return out;
  }
  function base32ToBytes(input, hex, cap) {
    assertText(input, cap);
    const compact = input.replace(/\s+/g, '').toUpperCase();
    if (!compact) return new Uint8Array(0);
    const label = hex ? 'Base32hex' : 'Base32';
    const padAt = compact.indexOf('=');
    let body = compact, pad = 0;
    if (padAt !== -1) {
      body = compact.slice(0, padAt);
      const tail = compact.slice(padAt);
      if (!/^=+$/.test(tail)) fail(label + ': padding "=" may only appear at the very end.');
      pad = tail.length;
      if (compact.length % 8 !== 0) fail(label + ': padded length must be a multiple of 8.');
    }
    const rem = body.length % 8;
    if (![0, 2, 4, 5, 7].includes(rem)) fail(label + ': length is impossible (final group of ' + rem + ' characters).');
    const expectedPad = rem === 0 ? 0 : 8 - rem;
    if (pad && pad !== expectedPad) fail(label + ': expected ' + expectedPad + ' "=" padding, found ' + pad + '.');
    const alpha = hex ? B32HEX : B32;
    const map = new Map(Array.from(alpha, (ch, i) => [ch, i]));
    let bits = 0, value = 0;
    const out = [];
    for (let i = 0; i < body.length; i++) {
      const v = map.get(body[i]);
      if (v === undefined) fail(label + ': invalid character "' + body[i] + '" at position ' + i + '.');
      value = (value << 5) | v; bits += 5;
      if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
    }
    const bytes = Uint8Array.from(out);
    if (bytesToBase32(bytes, hex, false) !== body) {
      fail(label + ': non-canonical encoding (unused pad bits are not zero). Refusing to guess.');
    }
    return bytes;
  }

  /* ---------------- Base16 / hex / binary ---------------- */
  function bytesToHex(bytes, upper, separator) {
    const parts = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'));
    const joined = parts.join(separator || '');
    return upper ? joined.toUpperCase() : joined;
  }
  function hexToBytes(input, allowSeparators, cap) {
    assertText(input, cap);
    let compact = input.trim();
    if (/^0x/i.test(compact)) compact = compact.slice(2);
    if (allowSeparators) compact = compact.replace(/[\s:_-]+/g, '');
    else if (/[\s:_-]/.test(compact)) fail('Hex: separators found. Enable "allow separators" or remove them.');
    if (!compact) return new Uint8Array(0);
    if (compact.length % 2) fail('Hex: odd number of digits (' + compact.length + '); every byte needs two digits.');
    const bad = compact.search(/[^0-9a-fA-F]/);
    if (bad !== -1) fail('Hex: invalid character "' + compact[bad] + '" at position ' + bad + '.');
    const out = new Uint8Array(compact.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(compact.slice(i * 2, i * 2 + 2), 16);
    return out;
  }
  function bytesToBinary(bytes, separator) {
    return Array.from(bytes, (b) => b.toString(2).padStart(8, '0')).join(separator === undefined ? ' ' : separator);
  }
  function binaryToBytes(input, cap) {
    assertText(input, cap);
    const compact = input.replace(/\s+/g, '');
    if (!compact) return new Uint8Array(0);
    const bad = compact.search(/[^01]/);
    if (bad !== -1) fail('Binary: invalid character "' + compact[bad] + '" at position ' + bad + '; only 0 and 1 are allowed.');
    if (compact.length % 8) fail('Binary: ' + compact.length + ' bits is not a whole number of bytes (multiple of 8).');
    const out = new Uint8Array(compact.length / 8);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(compact.slice(i * 8, i * 8 + 8), 2);
    return out;
  }

  /* ---------------- URL ---------------- */
  function urlEncode(text, mode) {
    assertText(text);
    try {
      if (mode === 'full') return encodeURI(text);
      if (mode === 'form') return encodeURIComponent(text).replace(/%20/g, '+');
      return encodeURIComponent(text);
    } catch (_) { fail('URL encode failed: the text cannot be percent-encoded.'); }
  }
  function urlDecode(text, mode) {
    assertText(text);
    const src = mode === 'form' ? text.replace(/\+/g, ' ') : text;
    const badPct = src.search(/%(?![0-9a-fA-F]{2})/);
    if (badPct !== -1) fail('URL: "%" at position ' + badPct + ' is not followed by two hex digits.');
    try {
      return mode === 'full' ? decodeURI(src) : decodeURIComponent(src);
    } catch (_) { fail('URL: percent-escapes do not form valid UTF-8. The input is corrupt.'); }
  }

  /* ---------------- HTML entities ---------------- */
  const NAMED = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
    copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–',
    lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
    deg: '°', plusmn: '±', times: '×', divide: '÷', frac12: '½', sup2: '²', sup3: '³',
    micro: 'µ', para: '¶', middot: '·', bull: '•', dagger: '†', permil: '‰',
    euro: '€', pound: '£', yen: '¥', cent: '¢', curren: '¤',
    agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', auml: 'ä', aring: 'å', aelig: 'æ',
    ccedil: 'ç', egrave: 'è', eacute: 'é', ecirc: 'ê', euml: 'ë',
    igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï', ntilde: 'ñ',
    ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ', ouml: 'ö', oslash: 'ø',
    ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü', yacute: 'ý', yuml: 'ÿ',
    Agrave: 'À', Aacute: 'Á', Acirc: 'Â', Atilde: 'Ã', Auml: 'Ä', Aring: 'Å', AElig: 'Æ',
    Ccedil: 'Ç', Egrave: 'È', Eacute: 'É', Ecirc: 'Ê', Euml: 'Ë',
    Igrave: 'Ì', Iacute: 'Í', Icirc: 'Î', Iuml: 'Ï', Ntilde: 'Ñ',
    Ograve: 'Ò', Oacute: 'Ó', Ocirc: 'Ô', Otilde: 'Õ', Ouml: 'Ö', Oslash: 'Ø',
    Ugrave: 'Ù', Uacute: 'Ú', Ucirc: 'Û', Uuml: 'Ü', Yacute: 'Ý',
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', lambda: 'λ',
    mu: 'μ', pi: 'π', sigma: 'σ', tau: 'τ', phi: 'φ', omega: 'ω',
    Alpha: 'Α', Beta: 'Β', Gamma: 'Γ', Delta: 'Δ', Lambda: 'Λ', Pi: 'Π',
    Sigma: 'Σ', Phi: 'Φ', Omega: 'Ω', infin: '∞', ne: '≠', le: '≤', ge: '≥',
    approx: '≈', minus: '−', radic: '√', sum: '∑', prod: '∏', int: '∫',
    larr: '←', uarr: '↑', rarr: '→', darr: '↓', harr: '↔',
    spades: '♠', clubs: '♣', hearts: '♥', diams: '♦', check: '✓', cross: '✗',
    star: '★', phone: '☎', female: '♀', male: '♂',
  };
  const NAMED_BY_CHAR = new Map(Object.entries(NAMED).map(([k, v]) => [v, k]));
  function htmlEncode(text, mode) {
    assertText(text);
    let out = '';
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      if (ch === '&') out += '&amp;';
      else if (ch === '<') out += '&lt;';
      else if (ch === '>') out += '&gt;';
      else if (ch === '"') out += '&quot;';
      else if (ch === "'") out += '&#39;';
      else if (mode === 'named' && NAMED_BY_CHAR.has(ch)) out += '&' + NAMED_BY_CHAR.get(ch) + ';';
      else if (mode === 'numeric' && cp > 126) out += '&#' + cp + ';';
      else if (mode === 'hex' && cp > 126) out += '&#x' + cp.toString(16).toUpperCase() + ';';
      else if (mode !== 'minimal' && cp > 126 && NAMED_BY_CHAR.has(ch)) out += '&' + NAMED_BY_CHAR.get(ch) + ';';
      else out += ch;
    }
    return out;
  }
  function htmlDecode(text) {
    assertText(text);
    const warnings = [];
    const out = text.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]+);|&(?![A-Za-z#])/g,
      (whole, body) => {
        if (body === undefined) return '&'; // bare ampersand, left as-is
        if (body[0] === '#') {
          const cp = body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
          if (!Number.isSafeInteger(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
            fail('HTML: numeric entity &' + body + '; is not a valid Unicode code point.');
          }
          return String.fromCodePoint(cp);
        }
        if (Object.prototype.hasOwnProperty.call(NAMED, body)) return NAMED[body];
        warnings.push('Unknown entity &' + body + '; left unchanged.');
        return whole;
      });
    // A known "&name" without ";" looks like a broken entity: warn, do not guess.
    let warned = 0;
    for (const m of text.matchAll(/&(#\d+|#x[0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*)(;?)/g)) {
      if (m[2] === ';' || warned >= 5) continue;
      if (m[1][0] === '#' || Object.prototype.hasOwnProperty.call(NAMED, m[1])) {
        warnings.push('"' + m[0] + '" has no closing ";" and was left unchanged.');
        warned++;
      }
    }
    return { text: out, warnings };
  }

  /* ---------------- Unified convert ---------------- */
  const FORMATS = ['base64', 'base64url', 'base32', 'base32hex', 'base16', 'hex', 'binary', 'url', 'html'];
  function wrapLines(text, width) {
    if (!width || text.length <= width) return text;
    const lines = [];
    for (let i = 0; i < text.length; i += width) lines.push(text.slice(i, i + width));
    return lines.join('\n');
  }
  /* options: {padding, upper, separator, wrap, urlMode, htmlMode, allowSeparators} */
  function encodeText(format, text, options) {
    const o = options || {};
    let out;
    switch (format) {
      case 'base64': out = bytesToBase64(textToBytes(text), false, o.padding !== false); break;
      case 'base64url': out = bytesToBase64(textToBytes(text), true, o.padding === true); break;
      case 'base32': out = bytesToBase32(textToBytes(text), false, o.padding !== false); break;
      case 'base32hex': out = bytesToBase32(textToBytes(text), true, o.padding !== false); break;
      case 'base16': out = bytesToHex(textToBytes(text), o.upper !== false, ''); break;
      case 'hex': out = bytesToHex(textToBytes(text), o.upper === true, o.separator === undefined ? ' ' : o.separator); break;
      case 'binary': out = bytesToBinary(textToBytes(text), o.separator); break;
      case 'url': out = urlEncode(text, o.urlMode || 'component'); break;
      case 'html': out = htmlEncode(text, o.htmlMode || 'named'); break;
      default: fail('Unknown format: ' + format);
    }
    if (o.wrap && ['base64', 'base64url', 'base32', 'base32hex'].includes(format)) {
      out = wrapLines(out, Math.max(8, Math.min(200, o.wrap | 0)));
    }
    return assertOutput(out);
  }
  function decodeText(format, text, options) {
    const o = options || {};
    let result;
    switch (format) {
      case 'base64': result = bytesToText(base64ToBytes(text, false)); break;
      case 'base64url': result = bytesToText(base64ToBytes(text, true)); break;
      case 'base32': result = bytesToText(base32ToBytes(text, false)); break;
      case 'base32hex': result = bytesToText(base32ToBytes(text, true)); break;
      case 'base16': result = bytesToText(hexToBytes(text, o.allowSeparators === true)); break;
      case 'hex': result = bytesToText(hexToBytes(text, o.allowSeparators !== false)); break;
      case 'binary': result = bytesToText(binaryToBytes(text)); break;
      case 'url': result = urlDecode(text, o.urlMode || 'component'); break;
      case 'html': return htmlDecode(text);
      default: fail('Unknown format: ' + format);
    }
    return { text: assertOutput(result), warnings: [] };
  }
  /* Byte-level variants for batch files (binary-safe). */
  function encodeBytes(format, bytes, options) {
    const o = options || {};
    if (!(bytes instanceof Uint8Array)) fail('Bytes expected.');
    switch (format) {
      case 'base64': return wrapLines(bytesToBase64(bytes, false, o.padding !== false), o.wrap || 76);
      case 'base64url': return bytesToBase64(bytes, true, o.padding === true);
      case 'base32': return wrapLines(bytesToBase32(bytes, false, o.padding !== false), o.wrap || 64);
      case 'base32hex': return wrapLines(bytesToBase32(bytes, true, o.padding !== false), o.wrap || 64);
      case 'base16': return bytesToHex(bytes, o.upper !== false, '');
      case 'hex': return bytesToHex(bytes, o.upper === true, o.separator === undefined ? ' ' : o.separator);
      case 'binary': return bytesToBinary(bytes, o.separator);
      default: fail('Format "' + format + '" is text-only and cannot encode files. Use Base64, Base32, hex or binary for files.');
    }
  }
  function decodeToBytes(format, text, options) {
    const o = options || {};
    /* Batch decode path: encoded files may be far larger than the
       1,000,000-character single-text cap, so use the batch decode cap.
       The single-text convert path (decodeText) keeps its own cap. */
    const cap = LIMITS.maxBatchDecodeFileBytes;
    switch (format) {
      case 'base64': return base64ToBytes(text, false, cap);
      case 'base64url': return base64ToBytes(text, true, cap);
      case 'base32': return base32ToBytes(text, false, cap);
      case 'base32hex': return base32ToBytes(text, true, cap);
      case 'base16': return hexToBytes(text, o.allowSeparators === true, cap);
      case 'hex': return hexToBytes(text, o.allowSeparators !== false, cap);
      case 'binary': return binaryToBytes(text, cap);
      default: fail('Format "' + format + '" is text-only and cannot decode files.');
    }
  }
  const FILE_FORMATS = ['base64', 'base64url', 'base32', 'base32hex', 'base16', 'hex', 'binary'];

  /* Heuristic detection: candidates that strictly decode to printable text. */
  function detectFormat(text) {
    assertText(text);
    const t = text.trim();
    if (!t) return [];
    const found = [];
    const printable = (s) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s);
    for (const format of ['base64', 'base64url', 'base32', 'base32hex', 'base16', 'hex', 'binary']) {
      try {
        const decoded = decodeText(format, t).text;
        if (decoded && printable(decoded)) found.push({ format, preview: decoded.slice(0, 80) });
      } catch (_) { /* not this format */ }
    }
    if (/%[0-9a-fA-F]{2}/.test(t)) {
      try { found.push({ format: 'url', preview: urlDecode(t).slice(0, 80) }); } catch (_) {}
    }
    if (/&(?:#\d+|#x[0-9a-fA-F]+|[A-Za-z]+);/.test(t)) {
      found.push({ format: 'html', preview: htmlDecode(t).text.slice(0, 80) });
    }
    if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/.test(t)) {
      try { inspectJwt(t); found.unshift({ format: 'jwt', preview: 'JSON Web Token' }); } catch (_) {}
    }
    return found;
  }

  /* ---------------- JWT inspect (decode only, never verify) ---------------- */

  /* Top-level duplicate keys in a JSON object text (JSON.parse hides them). */
  function duplicateKeys(text) {
    const seen = new Set(), dupes = [];
    let i = 0, depth = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '"') {
        let j = i + 1, key = '';
        while (j < text.length && text[j] !== '"') {
          if (text[j] === '\\') { key += text[j + 1] || ''; j += 2; }
          else { key += text[j]; j++; }
        }
        let k = j + 1;
        while (k < text.length && /\s/.test(text[k])) k++;
        if (depth === 1 && text[k] === ':') {
          if (seen.has(key) && !dupes.includes(key)) dupes.push(key);
          seen.add(key);
        }
        i = j + 1; continue;
      }
      if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') depth--;
      i++;
    }
    return dupes;
  }
  function inspectJwt(token, nowMs) {
    assertText(token, LIMITS.maxJwtChars);
    const t = token.trim();
    const parts = t.split('.');
    if (parts.length !== 3) fail('JWT: expected 3 dot-separated parts (header.payload.signature), found ' + parts.length + '.');
    const decodeJson = (part, label) => {
      if (!part) fail('JWT: the ' + label + ' part is empty.');
      let bytes;
      try { bytes = base64ToBytes(part, true); }
      catch (e) { fail('JWT: ' + label + ' is not valid Base64url (' + e.message + ')'); }
      const text = bytesToText(bytes);
      let obj;
      try { obj = JSON.parse(text); }
      catch (_) { fail('JWT: ' + label + ' does not contain valid JSON.'); }
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        fail('JWT: ' + label + ' JSON must be an object, not ' + (Array.isArray(obj) ? 'an array' : typeof obj) + '.');
      }
      return { obj, text };
    };
    const header = decodeJson(parts[0], 'header');
    const payload = decodeJson(parts[1], 'payload');
    let signatureBytes = 0;
    if (parts[2]) {
      try { signatureBytes = base64ToBytes(parts[2], true).length; }
      catch (e) { fail('JWT: signature is not valid Base64url (' + e.message + ')'); }
    }
    const nowSec = Math.floor((nowMs === undefined ? Date.now() : nowMs) / 1000);
    const warnings = [];
    for (const key of duplicateKeys(header.text)) warnings.push('Header contains duplicate key "' + key + '"; only the last value is shown.');
    for (const key of duplicateKeys(payload.text)) warnings.push('Payload contains duplicate key "' + key + '"; only the last value is shown.');
    const alg = header.obj.alg;
    if (typeof alg !== 'string' || !alg) warnings.push('Header has no "alg" claim.');
    else if (alg.toLowerCase() === 'none') warnings.push('alg is "none": this token is unsigned and must never be trusted.');
    if (!parts[2]) warnings.push('Signature part is empty: the token is unsigned.');
    if (header.obj.typ !== undefined && String(header.obj.typ).toUpperCase() !== 'JWT') {
      warnings.push('typ is "' + header.obj.typ + '", not "JWT".');
    }
    const times = {};
    for (const claim of ['exp', 'iat', 'nbf']) {
      const v = payload.obj[claim];
      if (v === undefined) { times[claim] = null; continue; }
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        warnings.push('Claim "' + claim + '" is not a number; time checks cannot use it.');
        times[claim] = null; continue;
      }
      times[claim] = { seconds: v, iso: new Date(v * 1000).toISOString() };
    }
    let status = 'no-expiry';
    if (times.exp) status = nowSec >= times.exp.seconds ? 'expired' : 'active';
    else warnings.push('No "exp" claim: this token never expires.');
    if (times.nbf && nowSec < times.nbf.seconds) { status = 'not-yet-valid'; warnings.push('Token is not valid yet (nbf is in the future).'); }
    if (times.iat && times.iat.seconds > nowSec + 300) warnings.push('iat is in the future; check the issuer clock.');
    if (times.exp && times.iat && times.exp.seconds - times.iat.seconds > 366 * 86400) {
      warnings.push('Lifetime is over a year; long-lived tokens are risky.');
    }
    return {
      header: header.obj, payload: payload.obj,
      headerText: header.text, payloadText: payload.text,
      signatureBytes, signed: parts[2].length > 0,
      alg: typeof alg === 'string' ? alg : null,
      status, times, warnings,
      verified: false,
      note: 'Decoded only. The signature was NOT verified; never trust claims from an unverified token.',
    };
  }

  /* ---------------- UUID / ULID ---------------- */
  function randomBytes(n, rng) {
    if (rng) { const b = rng(n); if (!(b instanceof Uint8Array) || b.length !== n) fail('Random source returned the wrong size.'); return b; }
    const b = new Uint8Array(n);
    const c = global.crypto;
    if (!c || !c.getRandomValues) fail('Secure random source is unavailable on this system.');
    c.getRandomValues(b);
    return b;
  }
  function formatUuid(bytes) {
    const h = bytesToHex(bytes, false, '');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' +
      h.slice(16, 20) + '-' + h.slice(20, 32);
  }
  function uuidV4(rng) {
    const b = Uint8Array.from(randomBytes(16, rng));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    return formatUuid(b);
  }
  function uuidV7(nowMs, rng) {
    const ms = nowMs === undefined ? Date.now() : nowMs;
    if (!Number.isSafeInteger(ms) || ms < 0 || ms > 0xffffffffffff) fail('UUIDv7 timestamp is out of the 48-bit range.');
    const b = Uint8Array.from(randomBytes(16, rng));
    b[0] = Math.floor(ms / 2 ** 40) & 255; b[1] = Math.floor(ms / 2 ** 32) & 255;
    b[2] = Math.floor(ms / 2 ** 24) & 255; b[3] = Math.floor(ms / 2 ** 16) & 255;
    b[4] = Math.floor(ms / 2 ** 8) & 255; b[5] = ms & 255;
    b[6] = (b[6] & 0x0f) | 0x70;
    b[8] = (b[8] & 0x3f) | 0x80;
    return formatUuid(b);
  }
  function parseUuid(input) {
    assertText(input, 200);
    let t = input.trim();
    if (/^urn:uuid:/i.test(t)) t = t.slice(9);
    if (t.startsWith('{') && t.endsWith('}')) t = t.slice(1, -1);
    const m = /^([0-9a-fA-F]{8})-([0-9a-fA-F]{4})-([0-9a-fA-F]{4})-([0-9a-fA-F]{4})-([0-9a-fA-F]{12})$/.exec(t);
    if (!m) fail('UUID: expected 8-4-4-4-12 hexadecimal groups.');
    const hex = (m[1] + m[2] + m[3] + m[4] + m[5]).toLowerCase();
    const bytes = hexToBytes(hex, false);
    const version = bytes[6] >> 4;
    const variantBits = bytes[8] >> 6;
    const variant = variantBits === 2 ? 'RFC 9562' : variantBits === 3 ? 'Microsoft' : variantBits === 0 || variantBits === 1 ? 'NCS (reserved)' : 'future (reserved)';
    const isNil = bytes.every((b) => b === 0);
    const isMax = bytes.every((b) => b === 255);
    let timestampMs = null;
    if (version === 7) {
      timestampMs = bytes[0] * 2 ** 40 + bytes[1] * 2 ** 32 + bytes[2] * 2 ** 24 +
        bytes[3] * 2 ** 16 + bytes[4] * 2 ** 8 + bytes[5];
    } else if (version === 1) {
      // 60-bit Gregorian 100ns ticks since 1582-10-15.
      const low = BigInt('0x' + hex.slice(0, 8));
      const mid = BigInt('0x' + hex.slice(8, 12));
      const hi = BigInt('0x' + hex.slice(13, 16));
      const ticks = (hi << 48n) | (mid << 32n) | low;
      timestampMs = Number(ticks / 10000n) - 12219292800000;
    }
    return {
      uuid: formatUuid(bytes), version: isNil ? 0 : version, variant,
      isNil, isMax, timestampMs,
      timestampIso: timestampMs === null ? null : new Date(timestampMs).toISOString(),
    };
  }
  const ULID_ALPHA = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  function ulidEncodeTime(ms) {
    if (!Number.isSafeInteger(ms) || ms < 0 || ms > 0xffffffffffff) fail('ULID timestamp is out of the 48-bit range.');
    let out = '', v = ms;
    for (let i = 0; i < 10; i++) { out = ULID_ALPHA[v % 32] + out; v = Math.floor(v / 32); }
    return out;
  }
  function ulidFromParts(ms, randBytes) {
    if (!(randBytes instanceof Uint8Array) || randBytes.length !== 10) fail('ULID needs 10 random bytes.');
    let out = ulidEncodeTime(ms);
    let bits = 0, value = 0;
    for (const byte of randBytes) {
      value = (value << 8) | byte; bits += 8;
      while (bits >= 5) { out += ULID_ALPHA[(value >>> (bits - 5)) & 31]; bits -= 5; }
    }
    return out;
  }
  function ulid(nowMs, rng) {
    return ulidFromParts(nowMs === undefined ? Date.now() : nowMs, randomBytes(10, rng));
  }
  /* Monotonic ULID factory: same-millisecond calls increment randomness. */
  function createUlidFactory(rng) {
    let lastMs = -1, lastRand = null;
    return function next(nowMs) {
      const ms = nowMs === undefined ? Date.now() : nowMs;
      if (ms === lastMs && lastRand) {
        const rand = Uint8Array.from(lastRand);
        let i = 9;
        while (i >= 0 && rand[i] === 255) { rand[i] = 0; i--; }
        if (i < 0) fail('ULID randomness overflowed within one millisecond; wait and retry.');
        rand[i]++;
        lastRand = rand;
        return ulidFromParts(ms, rand);
      }
      if (ms < lastMs) fail('ULID clock moved backwards; refusing to emit an out-of-order ID.');
      lastMs = ms;
      lastRand = Uint8Array.from(randomBytes(10, rng));
      return ulidFromParts(ms, lastRand);
    };
  }
  function parseUlid(input) {
    assertText(input, 200);
    const t = input.trim().toUpperCase();
    if (t.length !== 26) fail('ULID: expected exactly 26 characters, found ' + t.length + '.');
    const map = new Map(Array.from(ULID_ALPHA, (ch, i) => [ch, i]));
    for (let i = 0; i < 26; i++) {
      if (!map.has(t[i])) fail('ULID: invalid character "' + t[i] + '" at position ' + i + ' (Crockford Base32 has no I, L, O or U).');
    }
    if (t[0] > '7') fail('ULID: first character must be 0-7; larger values overflow the 48-bit timestamp.');
    let ms = 0;
    for (let i = 0; i < 10; i++) ms = ms * 32 + map.get(t[i]);
    return { ulid: t, timestampMs: ms, timestampIso: new Date(ms).toISOString() };
  }
  function generateIds(kind, count, rng, nowMs) {
    if (!Number.isInteger(count) || count < 1 || count > LIMITS.maxIdCount) {
      fail('Count must be between 1 and ' + LIMITS.maxIdCount + '.');
    }
    const out = [];
    if (kind === 'uuid4') for (let i = 0; i < count; i++) out.push(uuidV4(rng));
    else if (kind === 'uuid7') for (let i = 0; i < count; i++) out.push(uuidV7(nowMs, rng));
    else if (kind === 'ulid') { const next = createUlidFactory(rng); for (let i = 0; i < count; i++) out.push(next(nowMs)); }
    else fail('Unknown ID kind: ' + kind);
    if (new Set(out).size !== out.length) fail('Generated duplicate IDs; refusing to present them as unique.');
    return out;
  }

  /* ---------------- Timestamp ---------------- */
  const MAX_DATE_MS = 8640000000000000;
  function describeMs(ms, nowMs) {
    if (!Number.isFinite(ms) || Math.abs(ms) > MAX_DATE_MS) fail('Timestamp is outside the representable date range.');
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) fail('Timestamp is not a valid date.');
    const now = nowMs === undefined ? Date.now() : nowMs;
    const diffSec = Math.round((ms - now) / 1000);
    const abs = Math.abs(diffSec);
    const units = [[31536000, 'year'], [2592000, 'month'], [604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute'], [1, 'second']];
    let relative = 'now';
    for (const [size, name] of units) {
      if (abs >= size) {
        const n = Math.floor(abs / size);
        relative = n + ' ' + name + (n === 1 ? '' : 's') + (diffSec < 0 ? ' ago' : ' from now');
        break;
      }
    }
    return {
      ms, seconds: ms / 1000,
      iso: d.toISOString(),
      utc: d.toUTCString(),
      local: d.toLocaleString('en-GB', { hour12: false }),
      relative,
    };
  }
  /* unit: auto|seconds|milliseconds|microseconds|nanoseconds|iso */
  function convertTimestamp(input, unit, nowMs) {
    assertText(input, 200);
    const t = input.trim();
    if (!t) fail('Enter a timestamp or an ISO date.');
    if (!['auto', 'seconds', 'milliseconds', 'microseconds', 'nanoseconds', 'iso'].includes(unit)) {
      fail('Unknown timestamp unit: ' + unit);
    }
    if (unit === 'iso' || (unit === 'auto' && /[Tt]/.test(t) && /[-:]/.test(t))) {
      // Date.parse rolls impossible dates over (2026-02-30 -> Mar 2): reject.
      const isoDate = t.match(/^(\d{4})-(\d{2})-(\d{2})(?:[Tt ]|$)/);
      if (isoDate) {
        const y = +isoDate[1], mo = +isoDate[2], d = +isoDate[3];
        const probe = new Date(Date.UTC(y, mo - 1, d));
        if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) {
          fail('That calendar date does not exist: ' + isoDate[0].trim());
        }
      }
      const ms = Date.parse(t);
      if (Number.isNaN(ms)) fail('That is not a valid ISO date. Example: 2026-12-29T12:00:00Z');
      return Object.assign(describeMs(ms, nowMs), { detectedUnit: 'iso' });
    }
    if (!/^[+-]?\d+(\.\d+)?$/.test(t)) fail('Enter a whole or decimal number, or an ISO date.');
    let detected = unit;
    if (unit === 'auto') {
      const digits = t.replace(/^[+-]/, '').split('.')[0].replace(/^0+(?=\d)/, '').length;
      detected = digits <= 11 ? 'seconds' : digits <= 14 ? 'milliseconds' : digits <= 17 ? 'microseconds' : 'nanoseconds';
    }
    let ms;
    if (detected === 'seconds') ms = Math.round(parseFloat(t) * 1000);
    else if (detected === 'milliseconds') ms = Math.round(parseFloat(t));
    else {
      // BigInt path keeps micro/nanosecond integers exact.
      const neg = t.startsWith('-');
      const clean = t.replace(/^[+-]/, '');
      const [whole, frac = ''] = clean.split('.');
      const divisor = detected === 'microseconds' ? 1000n : 1000000n;
      // Round to nearest millisecond; any fractional part is below 1 ms.
      void frac;
      const value = (BigInt(whole) + divisor / 2n) / divisor;
      ms = Number(neg ? -value : value);
    }
    return Object.assign(describeMs(ms, nowMs), { detectedUnit: detected });
  }

  /* ---------------- Batch planning (caps + honest outcomes) ---------------- */
  function sanitizeFileName(name) {
    let base = String(name || '').split(/[\\/]/).pop() || '';
    base = base.replace(/[\u0000-\u001f\u007f]/g, '_').replace(/^\.+/, '').trim();
    if (!base) base = 'file';
    if (base.length > 180) {
      const dot = base.lastIndexOf('.');
      const ext = dot > 0 ? base.slice(dot).slice(0, 20) : '';
      base = base.slice(0, 180 - ext.length) + ext;
    }
    return base;
  }
  const ENCODE_EXT = { base64: '.b64', base64url: '.b64url', base32: '.b32', base32hex: '.b32hex', base16: '.hex', hex: '.hex', binary: '.bin.txt' };
  function batchOutputName(name, mode, format, taken) {
    let base = sanitizeFileName(name);
    if (mode === 'encode') base = base + (ENCODE_EXT[format] || '.txt');
    else {
      const exts = Object.values(ENCODE_EXT).sort((a, b) => b.length - a.length);
      const lower = base.toLowerCase();
      const hit = exts.find((e) => lower.endsWith(e));
      base = hit ? base.slice(0, -hit.length) : base + '.decoded';
      if (!base || base === '.decoded') base = 'decoded-file';
    }
    let candidate = base, n = 2;
    while (taken.has(candidate.toLowerCase())) {
      const dot = base.lastIndexOf('.');
      candidate = dot > 0 ? base.slice(0, dot) + ' (' + n + ')' + base.slice(dot) : base + ' (' + n + ')';
      n++;
    }
    taken.add(candidate.toLowerCase());
    return candidate;
  }
  /* Upper bound on the output bytes for one file, used for the preflight
     check below so an over-limit batch is refused before anything is
     processed instead of failing late, file by file. Encode bounds include
     padding, line wrap (76 for Base64, 64 for Base32) and separators, plus
     the trailing newline written after each encoded file. Decode bounds are
     the format's byte ratio, always at most the input size (whitespace in
     the encoded file only makes the real output smaller). */
  function estimateBatchOutputBytes(mode, format, size) {
    if (mode === 'decode') {
      switch (format) {
        case 'base64': case 'base64url': return Math.ceil(size / 4) * 3;
        case 'base32': case 'base32hex': return Math.ceil(size / 8) * 5;
        case 'base16': case 'hex': return Math.ceil(size / 2);
        case 'binary': return Math.ceil(size / 8);
        default: return size;
      }
    }
    switch (format) {
      case 'base64': case 'base64url': {
        const chars = Math.ceil(size / 3) * 4;
        return chars + Math.ceil(chars / 76) + 1;
      }
      case 'base32': case 'base32hex': {
        const chars = Math.ceil(size / 5) * 8;
        return chars + Math.ceil(chars / 64) + 1;
      }
      case 'base16': return size * 2 + 1;
      case 'hex': return size * 3 + 1;    // two digits + space separator
      case 'binary': return size * 9 + 1; // eight bits + space separator
      default: return size;
    }
  }
  /* files: [{name, size}] -> validated plan or throws. No partial silent caps.
     Encode input: 5 MiB per file, 20 MiB total. Decode input (encoded files,
     which are larger than their source): 48 MiB per file, 64 MiB total.
     Either way the estimated output must fit the 48 MiB batch output limit,
     checked here before any file is processed. */
  function planBatch(files, mode, format) {
    if (!Array.isArray(files) || files.length === 0) fail('Choose at least one file.');
    if (files.length > LIMITS.maxBatchFiles) {
      fail('Too many files: ' + files.length + ' chosen, limit is ' + LIMITS.maxBatchFiles + '. Nothing was processed.');
    }
    if (!FILE_FORMATS.includes(format)) fail('Batch files support Base64, Base64url, Base32, Base32hex, Base16, hex and binary.');
    if (mode !== 'encode' && mode !== 'decode') fail('Batch mode must be encode or decode.');
    const perFileLimit = mode === 'decode' ? LIMITS.maxBatchDecodeFileBytes : LIMITS.maxBatchFileBytes;
    const totalLimit = mode === 'decode' ? LIMITS.maxBatchDecodeTotalBytes : LIMITS.maxBatchTotalBytes;
    let total = 0;
    let estimatedOutput = 0;
    const taken = new Set();
    const items = files.map((f) => {
      const name = sanitizeFileName(f && f.name);
      const size = f && f.size;
      if (!Number.isSafeInteger(size) || size < 0) fail('File "' + name + '" has an invalid size.');
      if (size > perFileLimit) {
        fail('File "' + name + '" is ' + size + ' bytes; the per-file limit for ' + mode + ' is ' +
          perFileLimit + ' bytes (' + (mode === 'decode' ? '48 MB for encoded files' : '5 MB') +
          '). Nothing was processed.');
      }
      total += size;
      estimatedOutput += estimateBatchOutputBytes(mode, format, size);
      return { name, size, outputName: batchOutputName(name, mode, format, taken) };
    });
    if (total > totalLimit) {
      fail('Chosen files total ' + total + ' bytes; the batch limit for ' + mode + ' is ' +
        totalLimit + ' bytes (' + (mode === 'decode' ? '64 MB for encoded files' : '20 MB') +
        '). Nothing was processed.');
    }
    if (estimatedOutput > LIMITS.maxBatchOutputBytes) {
      fail('This batch would produce about ' + estimatedOutput + ' bytes of output, over the ' +
        '48 MB batch output limit (' + LIMITS.maxBatchOutputBytes + ' bytes). ' +
        'Nothing was processed; choose fewer or smaller files, or split the batch.');
    }
    return { mode, format, items, totalBytes: total, estimatedOutputBytes: estimatedOutput };
  }
  /* Summarize per-file results honestly: partial success is never "done". */
  function summarizeBatch(results) {
    const ok = results.filter((r) => r.ok);
    const failed = results.filter((r) => !r.ok);
    return {
      total: results.length, succeeded: ok.length, failed: failed.length,
      allOk: failed.length === 0 && results.length > 0,
      headline: results.length === 0 ? 'Nothing was processed.'
        : failed.length === 0 ? 'All ' + ok.length + ' file(s) completed and verified.'
        : ok.length === 0 ? 'No files completed. ' + failed.length + ' failed; see details below.'
        : 'Partial: ' + ok.length + ' of ' + results.length + ' file(s) completed, ' + failed.length + ' failed. See details below.',
    };
  }

  const api = {
    LIMITS, BaseError, FORMATS, FILE_FORMATS,
    textToBytes, bytesToText,
    bytesToBase64, base64ToBytes, bytesToBase32, base32ToBytes,
    bytesToHex, hexToBytes, bytesToBinary, binaryToBytes,
    urlEncode, urlDecode, htmlEncode, htmlDecode,
    encodeText, decodeText, encodeBytes, decodeToBytes, detectFormat,
    inspectJwt, uuidV4, uuidV7, parseUuid, ulid, parseUlid,
    createUlidFactory, generateIds,
    convertTimestamp, describeMs,
    sanitizeFileName, batchOutputName, planBatch, estimateBatchOutputBytes, summarizeBatch,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.BaseCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
