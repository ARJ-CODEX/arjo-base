# ARJO Base

Offline encoding studio for Linux, version 1.0.0. Convert text and files
between Base64, Base64url, Base32, Base32hex, Base16, hex, binary, URL
percent-encoding and HTML entities; inspect JWTs; generate and inspect
UUIDs and ULIDs; convert timestamps. Nothing leaves your device: no
accounts, no analytics, no network requests, and your inputs are never
stored.

![ARJO Base icon](assets/icon-256.png)

## Features

- **Encode / Decode** — Base64, Base64url, Base32, Base32hex, Base16,
  spaced hex, binary, URL percent-encoding (component, full URI and form
  modes) and HTML entities (named, numeric decimal, numeric hex, minimal).
  Live conversion, padding and 76-character wrap options, clipboard
  paste/copy with read-back verification, save output to a file.
- **Strict decoding** — invalid characters, impossible lengths, wrong
  padding, non-canonical pad bits and invalid UTF-8 are reported with the
  exact problem. Corrupt input is never silently repaired or presented as
  a successful result; stale output is cleared on error.
- **Detect format** — shows which formats strictly decode a pasted value
  to readable text, including JWT recognition.
- **JWT Inspector** — header, payload, algorithm, signature size and
  exp/iat/nbf times, with warnings for unsigned tokens, `alg: none`,
  missing expiry, future issue times and lifetimes over a year. Decoding
  only: the signature is **not verified**, and the app says so plainly.
- **UUID / ULID** — generate up to 1,000 UUID v4, UUID v7 or monotonic
  ULID identifiers at once; inspect any UUID or ULID for version, variant
  and embedded timestamp.
- **Timestamp converter** — Unix seconds, milliseconds, microseconds and
  nanoseconds (auto-detected or explicit) and ISO dates, shown in UTC,
  local time and relative terms.
- **Batch files** — encode or decode up to 50 files at once in
  binary-safe formats. Encoding: 5 MB per file, 20 MB total. Decoding
  encoded files: 48 MB per file, 64 MB total, so the app can always
  decode its own batch output. Batch output is limited to 48 MB,
  checked before processing begins. Outputs are written atomically,
  never overwrite existing files, and are read back and verified.
  Partial failures are reported file by file.
- **Guide** built into the app, plus [GUIDE.md](GUIDE.md) in this
  repository.

## Privacy

Everything runs offline. Inputs — including tokens — are never stored,
logged or sent anywhere. Only format preferences are remembered locally.
The three round links in the app open in your browser only when you click
them.

## Run from source

```sh
npm install
npm start
```

## Tests

```sh
npm test            # core + static UI test suites (node:test)
npm run test:smoke  # real Electron launch under Xvfb, UI + batch + overflow checks
npm run icons       # regenerate icons
```

## Build Linux packages

```sh
npm run dist:linux  # AppImage + .deb via electron-builder
```

## License

Proprietary — see [LICENSE](LICENSE). © A.R.J
