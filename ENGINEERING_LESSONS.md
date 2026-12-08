# Global Engineering Lessons & Permanent Regression Guardrails

## Lesson 01 — ZIP Archive Extraction Errors (`zip压缩包解压出错`)

### Symptoms
Users downloading an exported Chrome extension `.zip` encounter extraction failures on **macOS Archive Utility** (Error 1 / Error 22 / Error 79), **Windows Explorer**, or strict archivers, even when naive JSZip unit tests pass.

### Root Causes Identified
1. **JSZip Non-Standard Header Metadata**:
   - JSZip defaults to writing `versionNeeded = 10` (`1.0`) on `DEFLATE` (`method = 8`) entries, violating PKWARE APPNOTE Section 4.4.3.2 (which strictly requires `versionNeeded >= 20` / `2.0`).
   - Passing `platform: 'UNIX'` causes JSZip to emit mixed Unix external attributes (`0o10177200020` on auto-created folders and `0o20155000000` on files) that macOS `BOMArchiveHelper` / Archive Utility and Windows Explorer frequently reject.
2. **Reverse-Proxy / Iframe Binary Transfer Corruption**:
   - Returning raw binary `application/zip` from Express behind reverse proxies without explicit `Content-Encoding: identity` and `X-Content-Type-Options: nosniff` can allow intermediate compression or error-HTML substitution to corrupt the downloaded bytes.
3. **Unverified Client-Side Blob Save**:
   - Saving `await res.arrayBuffer()` directly into a `.zip` download without validating `PK\x03\x04` header magic, `PK\x05\x06` End-of-Central-Directory trailer, exact byte length, and full-archive CRC-32 lets corrupted downloads reach the user's disk silently.

### Mandatory Permanent Engineering Standard
1. **Use `src/lib/standardZip.ts` (Pure PKWARE APPNOTE 6.3.x Builder)** — NEVER use `JSZip.generateAsync({ platform: 'UNIX' })` for user-downloaded ZIPs:
   - `versionMadeBy = 0x0014` (2.0 MS-DOS/FAT — universally accepted on macOS, Windows, Linux).
   - `versionNeeded = 20` (`2.0`) for `DEFLATE` (`method = 8`), `10` (`1.0`) for `STORE` (`method = 0`).
   - `generalPurposeBitFlag = 0x0800` (UTF-8 filenames, NO bit-3 data descriptors).
   - `STORE` (`method = 0`) for already-compressed binaries (`.png`, `.jpg`, `.woff2`) and explicit directory entries (`externalAttr = 0x10`); `externalAttr = 0x20` for regular files.
   - Pre-compress static files once in memory (`prepareZipEntry`) so per-request ZIP assembly runs in `< 1ms`.
2. **Hardened Server & Client Download Protocol**:
   - Server sets `Content-Type: application/zip`, `Content-Encoding: identity`, `X-Content-Type-Options: nosniff`, `X-Lumina-Zip-Size`, and `X-Lumina-Zip-Crc32`.
   - Server also exposes `?encoding=base64` (pure ASCII JSON) as an automatic proxy-corruption fallback.
   - Client verifies `PK\x03\x04` header, `PK\x05\x06` EOCD trailer, exact byte count, and IEEE CRC-32 BEFORE triggering `<a download>`. If binary transfer fails any check, client automatically retries via `?encoding=base64` and re-verifies before saving.
3. **Mandatory Release Gate**:
   - Every ZIP change MUST pass: `unzip -t`, full `unzip -q` extraction to a temp directory, `python3 zipfile.testzip()`, `zipinfo` header audit (`version needed = 2.0` on DEFLATE, `MS-DOS` made-by), AND byte-for-byte SHA-256 verification of extracted files.

---

## Lesson 02 — High-Frequency UI & Large-Document 120fps Discipline
1. **Never store pointer-hover IDs in parent React state** over lists of 50+ elements (e.g., bilingual document sentences). Use delegated DOM class toggling for 0-re-render hover and `React.memo` row isolation.
2. **Never statically import multi-hundred-KB parsers (`pdfjs-dist`, `jszip`) into the initial entry bundle.** Dynamically import them strictly on demand when a user drops a `.pdf` or `.docx`.
3. **Never call `getBoundingClientRect()` on every `pointermove` frame.** Cache layout geometry on `pointerenter`/`resize` and mutate CSS variables or `translate3d` inside a single coalesced `requestAnimationFrame`.
4. **Always defer offscreen data fetches** (such as source code inspectors) using `IntersectionObserver` and apply `content-visibility: auto` to below-the-fold sections.
