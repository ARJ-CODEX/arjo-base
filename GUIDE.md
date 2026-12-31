# ARJO Base Guide

ARJO Base is an offline encoding studio for Linux. Everything runs on your
device; inputs are never stored or sent anywhere.

## Encode / Decode

Pick a format, type or paste, then Encode or Decode. Supported formats:
Base64, Base64url, Base32, Base32hex, Base16, spaced hex, binary, URL
percent-encoding and HTML entities. Text is UTF-8, including emoji.

Decoding is strict. Invalid characters, impossible lengths, wrong padding,
non-canonical pad bits (unused bits that are not zero) and bytes that are
not valid UTF-8 produce an error naming the problem and position. The app
never guesses, repairs or presents a partial result as success, and a
failed conversion clears the previous output so it cannot be copied by
mistake.

Options:

- **Padding** toggles `=` padding for Base64 and Base32 output. Decoders
  accept padded and unpadded input.
- **Wrap at 76** breaks Base64/Base32 output into 76-character lines.
  Decoders ignore whitespace.
- **Uppercase** applies to Base16 and hex output.
- **URL modes**: Component encodes every reserved character; Full URI
  keeps the structure of a whole URL; Form uses `+` for spaces, as in
  HTML form submissions.
- **HTML modes**: named entities (`&copy;`), numeric decimal (`&#169;`),
  numeric hex (`&#xA9;`), or minimal (only `&`, `<`, `>`, quotes).
  Decoding understands the common named entities plus any numeric entity;
  unknown entities are left unchanged and reported as warnings.

**Detect format** lists every format that strictly decodes the current
input to readable text, with a preview. A value that decodes under several
formats is listed under each; use the preview to choose.

Limits: 1,000,000 input characters and 4,000,000 output characters per
conversion. Over-limit work is refused before anything is produced.

## JWT Inspector

Paste a JSON Web Token to see its header and payload as JSON, the
algorithm, the signature size, and the `iat`, `nbf` and `exp` time claims
converted to ISO dates. Warnings flag `alg: none`, an empty signature, a
missing expiry, a token that is not valid yet, an issue time in the
future, and lifetimes longer than a year.

The signature is **not verified**. Verification needs the issuer's key,
which this app never asks for. Treat every claim as untrusted until a
server that holds the key has verified the token. Tokens are inspected in
memory only and never stored.

## UUID / ULID

Generate 1 to 1,000 identifiers at a time:

- **UUID v4** — random.
- **UUID v7** — time-ordered, with a millisecond timestamp prefix.
- **ULID** — 26-character Crockford Base32, time-ordered; identifiers
  generated in one batch are monotonic even within the same millisecond.

Inspect any UUID or ULID to see its normalized form, version and variant
(UUID), and embedded timestamp where one exists (UUID v1/v7 and ULID).

## Timestamp

Enter Unix seconds, milliseconds, microseconds or nanoseconds, or an ISO
date such as `2026-12-29T12:00:00Z`. Auto-detect guesses the unit from the
digit count (up to 11 digits: seconds; 12–14: milliseconds; 15–17:
microseconds; more: nanoseconds). Choose the unit explicitly for old or
far-future values where the guess could be wrong. Results show Unix
seconds and milliseconds, ISO 8601 UTC, UTC text, local time and a
relative description.

## Batch Files

Choose up to 50 files, encode or decode, a binary-safe format (Base64,
Base64url, Base32, Base32hex, Base16, hex or binary), then an output
folder. Encoding accepts files up to 5 MB each, 20 MB total. Encoded
files are larger than their source (binary text is about nine times the
original size), so decoding accepts encoded files up to 48 MB each,
64 MB total — everything this app encodes can be decoded back. Total
batch output is limited to 48 MB; the estimated output size is checked
before anything is processed, so an over-limit batch is refused up
front with nothing written — split it into smaller batches.

- Encoding appends an extension such as `.b64`; decoding removes it, or
  appends `.decoded` when there is nothing to remove.
- Existing files are never overwritten; a numbered name is used instead.
- Each output is written atomically and read back for verification.
- If some files fail — for example a corrupt Base64 file in a decode
  batch — the headline says "Partial" and every file is listed with its
  own result. A batch is only reported as fully successful when every
  file completed and verified.

## Privacy

No accounts, no analytics, no network requests. Only format preferences
are remembered locally; your text, tokens and files are not stored. The
three round links in the menu and footer open in your browser only when
you click them.

© A.R.J
