'use strict';
/* Heavy tests: RFC vectors, ISTQB equivalence/boundary, seeded fuzz
   round-trips, corrupt-input tables, caps, JWT, IDs, timestamps, batch. */
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../src/core.js');

/* Deterministic PRNG so fuzz failures reproduce. */
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
function randomBytes(rand, n) {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = Math.floor(rand() * 256);
  return b;
}
function randomText(rand, n) {
  const pool = [...'abcXYZ019 éü✓😀\n\t<>&"\'%+/='];
  let out = '';
  for (let i = 0; i < n; i++) out += pool[Math.floor(rand() * pool.length)];
  return out;
}

test('RFC 4648 Base64 vectors', () => {
  const vectors = [['', ''], ['f', 'Zg=='], ['fo', 'Zm8='], ['foo', 'Zm9v'],
    ['foob', 'Zm9vYg=='], ['fooba', 'Zm9vYmE='], ['foobar', 'Zm9vYmFy']];
  for (const [plain, coded] of vectors) {
    assert.equal(core.encodeText('base64', plain), coded);
    assert.equal(core.decodeText('base64', coded).text, plain);
    assert.equal(core.decodeText('base64', coded.replace(/=+$/, '')).text, plain, 'unpadded accepted');
  }
});
test('RFC 4648 Base32 and Base32hex vectors', () => {
  const vectors = [['', ''], ['f', 'MY======'], ['fo', 'MZXQ===='], ['foo', 'MZXW6==='],
    ['foob', 'MZXW6YQ='], ['fooba', 'MZXW6YTB'], ['foobar', 'MZXW6YTBOI======']];
  for (const [plain, coded] of vectors) {
    assert.equal(core.encodeText('base32', plain), coded);
    assert.equal(core.decodeText('base32', coded).text, plain);
    assert.equal(core.decodeText('base32', coded.toLowerCase()).text, plain, 'lowercase accepted');
  }
  assert.equal(core.encodeText('base32hex', 'foobar'), 'CPNMUOJ1E8======');
  assert.equal(core.decodeText('base32hex', 'CPNMUOJ1E8======').text, 'foobar');
});
test('Base16 / hex / binary vectors', () => {
  assert.equal(core.encodeText('base16', 'foobar'), '666F6F626172');
  assert.equal(core.decodeText('base16', '666f6f626172').text, 'foobar');
  assert.equal(core.encodeText('hex', 'AB'), '41 42');
  assert.equal(core.decodeText('hex', '41:42-43').text, 'ABC');
  assert.equal(core.decodeText('hex', '0x4142').text, 'AB');
  assert.equal(core.encodeText('binary', 'A'), '01000001');
  assert.equal(core.decodeText('binary', '01000001 01000010').text, 'AB');
});
test('Base64url uses -_ and no padding by default', () => {
  const bytes = new Uint8Array([251, 255, 254]);
  assert.equal(core.bytesToBase64(bytes, false, true), '+//+');
  assert.equal(core.bytesToBase64(bytes, true, false), '-__-');
  assert.deepEqual(core.base64ToBytes('-__-', true), bytes);
  assert.throws(() => core.base64ToBytes('-__-', false), /other Base64 variant/);
  assert.throws(() => core.base64ToBytes('+//+', true), /other Base64 variant/);
});
test('URL encode/decode modes', () => {
  assert.equal(core.encodeText('url', 'a b&c=d'), 'a%20b%26c%3Dd');
  assert.equal(core.encodeText('url', 'a b', { urlMode: 'form' }), 'a+b');
  assert.equal(core.decodeText('url', 'a+b', { urlMode: 'form' }).text, 'a b');
  assert.equal(core.decodeText('url', 'a+b').text, 'a+b', 'plus is literal outside form mode');
  assert.equal(core.encodeText('url', 'https://example.com/a b?x=1&y=2', { urlMode: 'full' }),
    'https://example.com/a%20b?x=1&y=2');
  assert.equal(core.decodeText('url', '%C3%A9').text, 'é');
});
test('HTML entities encode modes and decode', () => {
  assert.equal(core.encodeText('html', '<a & "b">'), '&lt;a &amp; &quot;b&quot;&gt;');
  assert.equal(core.encodeText('html', '© é', { htmlMode: 'named' }), '&copy; &eacute;');
  assert.equal(core.encodeText('html', '©', { htmlMode: 'numeric' }), '&#169;');
  assert.equal(core.encodeText('html', '©', { htmlMode: 'hex' }), '&#xA9;');
  assert.equal(core.encodeText('html', '©', { htmlMode: 'minimal' }), '©');
  assert.equal(core.decodeText('html', '&lt;a&gt; &amp; &#169; &#xA9; &copy;').text, '<a> & © © ©');
  const unknown = core.decodeText('html', '&nosuchentity; &amp');
  assert.equal(unknown.text, '&nosuchentity; &amp', 'unknown/broken entities left unchanged');
  assert.equal(unknown.warnings.length, 2, 'and warned about, never silently dropped');
});

test('corrupt decoders fail loudly (no false success)', () => {
  const corrupt = [
    ['base64', 'Z'], ['base64', 'Zg='], ['base64', 'Zg==='], ['base64', 'Z==='],
    ['base64', 'Zm9v!'], ['base64', 'Zm=v'], ['base64', 'QR=='], // non-canonical pad bits
    ['base64', 'Zm9vYg='], ['base64url', 'ab+c'], ['base64url', 'a'],
    ['base32', 'MZX'], ['base32', 'MZXW6Y'], ['base32', 'MY====='],
    ['base32', 'MZXW6YT!'], ['base32', 'MZ======'], // non-canonical
    ['base32', 'MZXW6YTBOI====='], ['base32hex', 'CPNMUOJ!'],
    ['base16', 'abc'], ['base16', 'zz'], ['base16', '41 42'],
    ['hex', '414'], ['hex', '41 4g'], ['binary', '0100000'], ['binary', '01000002'],
    ['binary', '010000010'], ['url', '%'], ['url', '%2'], ['url', '%zz'],
    ['url', '%C3%28'], ['url', '%FF'], ['html', '&#0;'], ['html', '&#xD800;'],
    ['html', '&#1114112;'], ['base64', '/w=='], // valid b64, invalid UTF-8 text
  ];
  for (const [format, input] of corrupt) {
    assert.throws(() => core.decodeText(format, input), core.BaseError,
      format + ' must reject ' + JSON.stringify(input));
  }
});
test('whitespace inside Base64/Base32/binary is tolerated, other junk is not', () => {
  assert.equal(core.decodeText('base64', 'Zm9v\n YmFy').text, 'foobar');
  assert.equal(core.decodeText('base32', 'MZXW6 YTBOI======').text, 'foobar');
  assert.throws(() => core.decodeText('base64', 'Zm9v\tYmFy\u0000'), /invalid character/);
});
test('lone surrogates are refused instead of silently replaced', () => {
  assert.throws(() => core.encodeText('base64', 'a\uD800b'), /lone surrogate/);
  assert.throws(() => core.encodeText('url', '\uDC00'), /lone surrogate/);
  assert.equal(core.decodeText('base64', core.encodeText('base64', '😀')).text, '😀');
});

test('caps: input and output limits are hard boundaries', () => {
  const atCap = 'a'.repeat(core.LIMITS.maxTextChars);
  assert.ok(core.encodeText('hex', atCap.slice(0, 1000)).length > 0);
  assert.throws(() => core.encodeText('base64', atCap + 'a'), /too large/);
  assert.throws(() => core.decodeText('base64', 'A'.repeat(core.LIMITS.maxTextChars + 1)), /too large/);
  // Binary expands 9x: 500k chars in -> 4.5M out, over the output cap.
  assert.throws(() => core.encodeText('binary', 'a'.repeat(500000)), /Output would be/);
  assert.ok(core.encodeText('binary', 'a'.repeat(400000)).length <= core.LIMITS.maxOutputChars);
});

test('seeded fuzz: byte round-trips for every file format', () => {
  const rand = rng(20261229);
  for (let trial = 0; trial < 300; trial++) {
    const bytes = randomBytes(rand, Math.floor(rand() * 200));
    for (const format of core.FILE_FORMATS) {
      const coded = core.encodeBytes(format, bytes);
      assert.deepEqual(core.decodeToBytes(format, coded), bytes,
        format + ' round-trip trial ' + trial);
    }
  }
});
test('seeded fuzz: text round-trips incl. unicode and markup', () => {
  const rand = rng(424242);
  for (let trial = 0; trial < 200; trial++) {
    const text = randomText(rand, Math.floor(rand() * 120));
    for (const format of core.FORMATS) {
      const coded = core.encodeText(format, text);
      assert.equal(core.decodeText(format, coded).text, text,
        format + ' text round-trip trial ' + trial);
    }
  }
});
test('seeded fuzz: mutated encodings never crash with a foreign error', () => {
  const rand = rng(777);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=-_!%&#; \n';
  for (let trial = 0; trial < 500; trial++) {
    let s = '';
    const n = Math.floor(rand() * 40);
    for (let i = 0; i < n; i++) s += alphabet[Math.floor(rand() * alphabet.length)];
    for (const format of core.FORMATS) {
      try { core.decodeText(format, s); }
      catch (err) { assert.ok(err instanceof core.BaseError, format + ' threw ' + err); }
    }
    try { core.inspectJwt(s); } catch (err) { assert.ok(err instanceof core.BaseError); }
    try { core.parseUuid(s); } catch (err) { assert.ok(err instanceof core.BaseError); }
    try { core.parseUlid(s); } catch (err) { assert.ok(err instanceof core.BaseError); }
    try { core.convertTimestamp(s, 'auto'); } catch (err) { assert.ok(err instanceof core.BaseError); }
  }
});
test('detectFormat only reports strict decodings', () => {
  const found = core.detectFormat('Zm9vYmFy').map((f) => f.format);
  assert.ok(found.includes('base64'));
  assert.deepEqual(core.detectFormat('!!!'), []);
  assert.deepEqual(core.detectFormat('   '), []);
  const jwt = makeJwt({ alg: 'HS256', typ: 'JWT' }, { sub: 'x' }, 'c2ln');
  assert.equal(core.detectFormat(jwt)[0].format, 'jwt');
});

function makeJwt(header, payload, signature) {
  const b64 = (o) => core.encodeText('base64url', JSON.stringify(o), { padding: false });
  return b64(header) + '.' + b64(payload) + '.' + signature;
}
test('JWT inspect: active, expired, unsigned, warnings', () => {
  const now = 1800000000000;
  const active = core.inspectJwt(makeJwt({ alg: 'HS256', typ: 'JWT' },
    { sub: 'u1', iat: 1799999000, exp: 1800003600 }, 'c2lnbmF0dXJl'), now);
  assert.equal(active.status, 'active');
  assert.equal(active.verified, false);
  assert.equal(active.alg, 'HS256');
  assert.ok(active.signatureBytes > 0);
  assert.equal(active.times.exp.iso, new Date(1800003600000).toISOString());

  const expired = core.inspectJwt(makeJwt({ alg: 'RS256' }, { exp: 1700000000 }, 'c2ln'), now);
  assert.equal(expired.status, 'expired');

  const none = core.inspectJwt(makeJwt({ alg: 'none' }, { sub: 'x' }, ''), now);
  assert.equal(none.signed, false);
  assert.ok(none.warnings.some((w) => w.includes('"none"')));
  assert.ok(none.warnings.some((w) => w.includes('never expires')));

  const future = core.inspectJwt(makeJwt({ alg: 'HS256' },
    { nbf: 1900000000, exp: 2000000000, iat: 1900000000 }, 'c2ln'), now);
  assert.equal(future.status, 'not-yet-valid');
  assert.ok(future.warnings.some((w) => w.includes('over a year')));
});
test('JWT inspect: corrupt tokens are errors', () => {
  const bad = ['', 'abc', 'a.b', 'a.b.c.d', '..', '!!!.e30.c2ln',
    core.encodeText('base64url', 'not json') + '.e30.c2ln',
    core.encodeText('base64url', '[1,2]') + '.e30.c2ln',
    makeJwt({ alg: 'HS256' }, { exp: 'tomorrow' }, 'c2ln') && 'x.y.!!!'];
  for (const token of bad) {
    assert.throws(() => core.inspectJwt(token), core.BaseError, JSON.stringify(token));
  }
  // Non-numeric exp is a warning + no-expiry, not a crash or fake "active".
  const weird = core.inspectJwt(makeJwt({ alg: 'HS256' }, { exp: 'tomorrow' }, 'c2ln'), 1800000000000);
  assert.equal(weird.status, 'no-expiry');
  assert.ok(weird.warnings.some((w) => w.includes('"exp" is not a number')));
  assert.throws(() => core.inspectJwt('a'.repeat(core.LIMITS.maxJwtChars + 1)), /too large/);
  const dupHeader = core.encodeText('base64url', '{"alg":"HS256","alg":"none"}', { padding: false });
  const dupPayload = core.encodeText('base64url', '{"sub":"a","sub":"b","exp":2000000000}', { padding: false });
  const dup = core.inspectJwt(dupHeader + '.' + dupPayload + '.c2ln', 1800000000000);
  assert.ok(dup.warnings.some((w) => w.includes('duplicate key "alg"')));
  assert.ok(dup.warnings.some((w) => w.includes('duplicate key "sub"')));
});

test('UUID v4/v7 shape, version, variant, uniqueness', () => {
  const v4 = core.generateIds('uuid4', 200);
  assert.equal(new Set(v4).size, 200);
  for (const id of v4) {
    const info = core.parseUuid(id);
    assert.equal(info.version, 4);
    assert.equal(info.variant, 'RFC 9562');
  }
  const fixedMs = 1767000000123;
  const v7 = core.uuidV7(fixedMs);
  const info7 = core.parseUuid(v7);
  assert.equal(info7.version, 7);
  assert.equal(info7.timestampMs, fixedMs);
  assert.equal(core.parseUuid('{' + v7.toUpperCase() + '}').uuid, v7);
  assert.equal(core.parseUuid('urn:uuid:' + v7).uuid, v7);
  assert.ok(core.parseUuid('00000000-0000-0000-0000-000000000000').isNil);
  assert.ok(core.parseUuid('ffffffff-ffff-ffff-ffff-ffffffffffff').isMax);
  // Known v1 vector: 2023-11-14T22:13:20Z approx.
  const v1 = core.parseUuid('a8098c1a-83b3-11ee-9c2d-0242ac120002');
  assert.equal(v1.version, 1);
  assert.ok(Math.abs(v1.timestampMs - 1700000000000) < 86400000, 'v1 timestamp sane: ' + v1.timestampIso);
});
test('UUID/ULID corrupt inputs and count caps', () => {
  for (const bad of ['', 'xyz', '018bcfe5-6800-7be3-baf5', '018bcfe5_6800_7be3_baf5_572fb039861c',
    'gggggggg-6800-7be3-baf5-572fb039861c']) {
    assert.throws(() => core.parseUuid(bad), core.BaseError, bad);
  }
  assert.throws(() => core.generateIds('uuid4', 0), /between 1 and/);
  assert.throws(() => core.generateIds('uuid4', 1001), /between 1 and/);
  assert.throws(() => core.generateIds('uuid4', 2.5), /between 1 and/);
  assert.throws(() => core.generateIds('nope', 1), /Unknown ID kind/);
});
test('ULID shape, timestamp, monotonic factory, overflow guards', () => {
  const ms = 1700000000000;
  const ids = core.generateIds('ulid', 100, null, ms);
  assert.equal(new Set(ids).size, 100);
  assert.deepEqual([...ids].sort(), ids, 'same-ms ULIDs are monotonic');
  for (const id of ids) {
    assert.match(id, /^[0-9A-HJKMNP-TV-Z]{26}$/);
    assert.equal(core.parseUlid(id).timestampMs, ms);
  }
  assert.equal(core.parseUlid(ids[0].toLowerCase()).ulid, ids[0]);
  for (const bad of ['', '01HF7YAT00', '01HF7YAT00DC2SY4FZBF1Q2HMI',
    '01HF7YAT00DC2SY4FZBF1Q2HML', '81HF7YAT00DC2SY4FZBF1Q2HMX',
    '01HF7YAT00DC2SY4FZBF1Q2HMX'.slice(0, 25)]) {
    assert.throws(() => core.parseUlid(bad), core.BaseError, bad);
  }
  const factory = core.createUlidFactory(() => new Uint8Array(10).fill(255));
  factory(1000);
  assert.throws(() => factory(1000), /overflowed/);
  const factory2 = core.createUlidFactory();
  factory2(2000);
  assert.throws(() => factory2(1999), /backwards/);
});

test('timestamp units, auto-detect, ISO, relative, range', () => {
  const now = 1767000000000;
  assert.equal(core.convertTimestamp('1767000000', 'auto', now).detectedUnit, 'seconds');
  assert.equal(core.convertTimestamp('1767000000000', 'auto', now).detectedUnit, 'milliseconds');
  assert.equal(core.convertTimestamp('1767000000000000', 'auto', now).detectedUnit, 'microseconds');
  assert.equal(core.convertTimestamp('1767000000000000000', 'auto', now).detectedUnit, 'nanoseconds');
  for (const [value, unit] of [['1767000000', 'seconds'], ['1767000000000', 'milliseconds'],
    ['1767000000000000', 'microseconds'], ['1767000000000000000', 'nanoseconds']]) {
    assert.equal(core.convertTimestamp(value, unit, now).ms, now, unit);
  }
  assert.equal(core.convertTimestamp('2025-12-29T09:20:00Z', 'auto', now).ms, now);
  assert.equal(core.convertTimestamp('0', 'seconds', now).iso, '1970-01-01T00:00:00.000Z');
  assert.equal(core.convertTimestamp('-1', 'seconds', now).ms, -1000);
  assert.equal(core.convertTimestamp('1767000000.5', 'seconds', now).ms, now + 500);
  assert.equal(core.convertTimestamp(String(now / 1000 - 3600), 'seconds', now).relative, '1 hour ago');
  assert.equal(core.convertTimestamp(String(now / 1000 + 7200), 'seconds', now).relative, '2 hours from now');
  for (const bad of ['', 'abc', '1.2.3', '2025-13-40T99:99:99Z', '99999999999999999999999999']) {
    assert.throws(() => core.convertTimestamp(bad, 'auto', now), core.BaseError, bad);
  }
  assert.throws(() => core.convertTimestamp('99999999999999', 'seconds', now), /outside/);
});

test('batch planning: caps, names, collisions, traversal names', () => {
  const plan = core.planBatch(
    [{ name: 'a.bin', size: 10 }, { name: 'a.bin', size: 10 }, { name: '../../etc/passwd', size: 5 }],
    'encode', 'base64');
  assert.deepEqual(plan.items.map((i) => i.outputName),
    ['a.bin.b64', 'a.bin (2).b64', 'passwd.b64']);
  const decode = core.planBatch(
    [{ name: 'a.bin.b64', size: 10 }, { name: 'notes', size: 10 }, { name: '.b64', size: 1 }],
    'decode', 'base64');
  assert.deepEqual(decode.items.map((i) => i.outputName),
    ['a.bin', 'notes.decoded', 'b64.decoded']);
  assert.throws(() => core.planBatch([], 'encode', 'base64'), /at least one/);
  assert.throws(() => core.planBatch(
    Array.from({ length: 51 }, (_, i) => ({ name: 'f' + i, size: 1 })), 'encode', 'base64'),
    /Too many files/);
  assert.throws(() => core.planBatch(
    [{ name: 'big', size: core.LIMITS.maxBatchFileBytes + 1 }], 'encode', 'base64'),
    /per-file limit/);
  assert.throws(() => core.planBatch(
    Array.from({ length: 5 }, (_, i) => ({ name: 'f' + i, size: core.LIMITS.maxBatchFileBytes })),
    'encode', 'base64'), /batch limit/);
  assert.throws(() => core.planBatch([{ name: 'x', size: -1 }], 'encode', 'base64'), /invalid size/);
  assert.throws(() => core.planBatch([{ name: 'x', size: 1 }], 'encode', 'url'), /Batch files support/);
  // Exactly at the caps passes.
  const atCap = core.planBatch(
    Array.from({ length: 4 }, (_, i) => ({ name: 'f' + i, size: core.LIMITS.maxBatchFileBytes })),
    'encode', 'base64');
  assert.equal(atCap.totalBytes, core.LIMITS.maxBatchTotalBytes);
  assert.equal(core.sanitizeFileName('a/b\\c:d\u0000e'), 'c:d_e');
  assert.equal(core.sanitizeFileName('...hidden'), 'hidden');
  assert.equal(core.sanitizeFileName(''), 'file');
});
test('batch summary never calls partial success a success', () => {
  assert.equal(core.summarizeBatch([{ ok: true }, { ok: true }]).allOk, true);
  const partial = core.summarizeBatch([{ ok: true }, { ok: false }]);
  assert.equal(partial.allOk, false);
  assert.match(partial.headline, /^Partial: 1 of 2/);
  assert.match(core.summarizeBatch([{ ok: false }]).headline, /^No files completed/);
  assert.match(core.summarizeBatch([]).headline, /^Nothing/);
});
test('file encode/decode rejects text-only formats', () => {
  assert.throws(() => core.encodeBytes('url', new Uint8Array([1])), /text-only/);
  assert.throws(() => core.decodeToBytes('html', '&amp;'), /text-only/);
  // Binary bytes that are not UTF-8 still round-trip at the byte level.
  const bytes = new Uint8Array([0, 255, 254, 128, 10]);
  assert.deepEqual(core.decodeToBytes('base64', core.encodeBytes('base64', bytes)), bytes);
});

/* Reviewer round regressions: batch decode must accept the app's own batch
   output (encoded text far beyond the 1,000,000-char single-text cap), and
   the 48 MB batch output limit must be refused up front, not late. */
test('batch decode round-trips encoded text over 1,000,000 chars in every file format', () => {
  const cases = [
    ['base64', 900000], ['base64url', 900000],
    ['base32', 700000], ['base32hex', 700000],
    ['base16', 600000], ['hex', 600000], ['binary', 200000],
  ];
  for (const [format, n] of cases) {
    const bytes = new Uint8Array(n);
    for (let i = 0; i < n; i++) bytes[i] = (i * 31 + 7) & 255;
    const coded = core.encodeBytes(format, bytes);
    assert.ok(coded.length > 1000000, format + ' fixture exceeds the single-text cap: ' + coded.length);
    assert.deepEqual(core.decodeToBytes(format, coded), bytes, format + ' batch round-trip');
  }
});
test('single-text cap is unchanged at 1,000,000 characters', () => {
  assert.equal(core.LIMITS.maxTextChars, 1000000);
  assert.throws(() => core.decodeText('base64', 'A'.repeat(1000001)), /too large/);
  assert.throws(() => core.decodeText('binary', '0'.repeat(1000008)), /too large/);
});
test('batch limits: decode input 48 MiB/file and 64 MiB total, output 48 MiB', () => {
  const MiB = 1024 * 1024;
  assert.equal(core.LIMITS.maxBatchDecodeFileBytes, 48 * MiB);
  assert.equal(core.LIMITS.maxBatchDecodeTotalBytes, 64 * MiB);
  assert.equal(core.LIMITS.maxBatchOutputBytes, 48 * MiB);
  // A 47 MiB encoded file (e.g. binary text from a ~5 MiB source) plans fine.
  for (const format of ['binary', 'base64', 'hex']) {
    const plan = core.planBatch([{ name: 'big.txt', size: 47 * MiB }], 'decode', format);
    assert.equal(plan.totalBytes, 47 * MiB, format);
    assert.ok(plan.estimatedOutputBytes <= core.LIMITS.maxBatchOutputBytes, format);
  }
  assert.throws(() => core.planBatch(
    [{ name: 'too-big.txt', size: 48 * MiB + 1 }], 'decode', 'binary'),
    /per-file limit for decode is 50331648 bytes \(48 MB/);
  assert.throws(() => core.planBatch(
    [{ name: 'a.txt', size: 40 * MiB }, { name: 'b.txt', size: 40 * MiB }], 'decode', 'binary'),
    /batch limit for decode is 67108864 bytes \(64 MB/);
  // Encode caps are unchanged.
  assert.throws(() => core.planBatch(
    [{ name: 'big', size: 6 * MiB }], 'encode', 'base64'), /per-file limit for encode/);
  // Exactly at the decode caps passes: 2 x 32 MiB Base64 -> 48 MiB output.
  const atCap = core.planBatch(
    [{ name: 'a.b64', size: 32 * MiB }, { name: 'b.b64', size: 32 * MiB }], 'decode', 'base64');
  assert.equal(atCap.estimatedOutputBytes, 48 * MiB);
});
test('batch output preflight: max binary encode passes, over-limit batches refuse up front', () => {
  const MiB = 1024 * 1024;
  // One maximum 5 MiB file as binary text (~47.2 MB) fits the 48 MB output cap.
  const one = core.planBatch([{ name: 'max.bin', size: 5 * MiB }], 'encode', 'binary');
  assert.ok(one.estimatedOutputBytes >= 47185919, 'estimate covers real binary output');
  assert.ok(one.estimatedOutputBytes <= core.LIMITS.maxBatchOutputBytes);
  // 20 MiB total as binary would produce ~180 MB: refused before processing.
  assert.throws(() => core.planBatch(
    Array.from({ length: 4 }, (_, i) => ({ name: 'f' + i, size: 5 * MiB })), 'encode', 'binary'),
    /48 MB batch output limit.*Nothing was processed/s);
  // Even two maximum binary files are refused up front, never late/partial.
  assert.throws(() => core.planBatch(
    [{ name: 'a', size: 5 * MiB }, { name: 'b', size: 5 * MiB }], 'encode', 'binary'),
    /48 MB batch output limit/);
  // 20 MiB total as spaced hex (~60 MB out) also refuses up front...
  assert.throws(() => core.planBatch(
    Array.from({ length: 4 }, (_, i) => ({ name: 'f' + i, size: 5 * MiB })), 'encode', 'hex'),
    /48 MB batch output limit/);
  // ...while 20 MiB total as Base64 (~28 MB out) still plans fine.
  const b64 = core.planBatch(
    Array.from({ length: 4 }, (_, i) => ({ name: 'f' + i, size: 5 * MiB })), 'encode', 'base64');
  assert.ok(b64.estimatedOutputBytes <= core.LIMITS.maxBatchOutputBytes);
});
test('output estimate is a true upper bound for every file format', () => {
  for (const format of core.FILE_FORMATS) {
    for (const n of [0, 1, 2, 3, 5, 57, 58, 100, 257]) {
      const bytes = new Uint8Array(n);
      for (let i = 0; i < n; i++) bytes[i] = (i * 17 + 3) & 255;
      const coded = core.encodeBytes(format, bytes);
      // +1 for the trailing newline written after each encoded file.
      assert.ok(core.estimateBatchOutputBytes('encode', format, n) >= coded.length + 1,
        format + ' encode estimate at ' + n);
      assert.ok(core.estimateBatchOutputBytes('decode', format, coded.length) >= n,
        format + ' decode estimate at ' + n);
      assert.ok(core.estimateBatchOutputBytes('decode', format, coded.length) <= Math.max(coded.length, 3),
        format + ' decode estimate never exceeds input (small-size rounding aside)');
    }
  }
});
