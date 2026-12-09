# Skill: shrink files

Make a file smaller without changing what it is — the right way for each kind, with a result
that is only offered when it genuinely shrank.

This skill runs entirely in the browser as part of the Convert app. The reference implementation is
`src/shrink/shrink.js` (format detection, presets, the size maths, the outcome rules), `src/shrink/shrink-file.js` (one
entry point that picks the reducer), `src/shrink/shrink-media.js` (FFmpeg encoders), `src/shrink/shrink-pdf.js` (page-image
recompression), `src/shrink/shrink-image.js` (canvas encoding, GIF pass-through to FFmpeg), `src/shrink/shrink-text.js`
(text and JSON) and `src/shrink/shrink-zip.js` (Office and Zip packages). `src/shrink/shrink-ui.js` is the interface.

The regression suites run in layers, and each one catches something the layer above cannot:

| command | what it proves |
| --- | --- |
| `npm run test:shrink` | the rules in isolation: detection, size maths, presets, argument lists |
| `npm run test:shrink-ui` | the interface module against a DOM shim: queue, states, downloads |
| `npm run test:shrink-media` | the argument builders against a real encoder, every result reopened |
| `npm run test:shrink-image` | the canvas path, with the canvas backed by FFmpeg |
| `npm run test:shrink-pdf` | a real PDF with a photo: replaced stream, page and size checked |
| `npm run test:shrink-engine` | the orchestrator end to end: dispatch, probing, naming, the 5% gate |
| `npm run test:shrink-e2e` | the built page in Chromium (or WebKit), downloading and checking files |

`npm run test:shrink-all` runs every suite that needs no browser.

## When to use it

- An attachment is too large to email, upload or send.
- A phone video or photo is 40 MB for a 20-second clip.
- A scanned PDF is enormous because of the images inside it.
- A DOCX carries a 3 MB preview thumbnail nobody sees.
- A log, CSV or JSON export needs to be attached and can be compressed.
- Someone wants "the same file, just smaller", not a different format.

## Inputs

- One or more files of any kind the app knows (images, audio, video, PDFs, Office packages, ZIPs,
  text).
- A strength preset: **Light** (barely visible), **Balanced** (good trade-off) or **Strong**
  (smallest sensible result). Presets are relative to the input, never fixed numbers.
- Optionally a **target size** in KB or MB, treated as an upper bound.

## Steps

1. **Identify the kind.** Use the extension first, then the MIME type. Names lie: a `.mp3` that is
   really FLAC, a ZIP renamed `.docx`, a `.pdf` that is not a PDF. Byte-level checks catch these
   (PDF header, required package parts) and refuse instead of damaging the file.
2. **Compute a target from the input, not from a constant.**
   - Video: bitrate ≈ pixels × fps × bits-per-pixel for the preset, adjusted for the source codec's
     efficiency, then capped at the source's own video bitrate and split with the audio budget.
     Resolution is capped at the preset's **long** edge, keeping portrait portrait.
   - Audio: a fraction of the source bitrate; lossless sources stay lossless (FLAC) unless a size
     target forces a lossy copy.
   - Images: a long-edge cap plus a quality, both walked down if the result is not small enough.
   - PDF: page images are limited to the DPI their drawn size can actually show.
3. **Reduce with the right encoder.**
   - Canvas for still images (no engine download), FFmpeg for GIF, audio and video.
   - pdf-lib plus a canvas for PDF page images: inflate the pixels, re-encode as JPEG, rewrite the
     image stream in place so the page layout cannot move.
   - JSZip for Office and Zip: recompress the parts, drop only writer previews, keep the ODF
     `mimetype` first and stored.
   - gzip for text, with JSON minified first.
4. **Verify before offering.**
   - Re-open every rebuilt package, compare it part by part with the original, and check the part
     that makes it that file type is present and non-empty.
   - Decompress every compressed text file and compare bytes (or, for minified JSON, the parsed
     value).
   - Measure the result against the original and refuse it when it grew or saved under 5%.
5. **Explain refusals.** "Already efficiently compressed", "the images use masks or CMYK", "this is
   a legacy binary Office file" are more useful than a bigger file labelled "shrunk".

## Formats and what is actually done

| Kind | Method | Lossy? |
| --- | --- | --- |
| JPG, WEBP, HEIC, AVIF, BMP | Canvas resize and JPEG/WebP re-encode | yes |
| PNG | Canvas resize, lossless PNG re-encode | no |
| GIF | FFmpeg, all frames, palette per frame | yes |
| MP3, M4A, AAC, OGG, OPUS | FFmpeg re-encode at a lower bitrate | yes |
| WAV, AIFF, FLAC, ALAC | FFmpeg to FLAC (level 8) or a lossy copy on request | no (default) |
| MP4, MOV, WEBM, MKV, AVI | FFmpeg to H.264, scaled and rate-controlled | yes |
| PDF | Page images inflated, resized and re-encoded as JPEG | yes (images only) |
| DOCX, XLSX, PPTX, ODT, ODS, ODP, EPUB | Re-packed Zip, previews dropped | no |
| ZIP | Re-deflated entries, stored where already compressed | no |
| TXT, MD, CSV, HTML, XML, RTF | gzip of the same bytes | no |
| JSON | Minified, then gzipped, parsed value compared | no |

## Rules that keep it fail-proof

- **Never offer a bigger file.** Compare against the original, require at least a 5% saving, and keep
  the original otherwise — with the reason.
- **Never change more than asked.** No OCR, no upscaling, no dropped pages, sheets, tracks or Zip
  entries. A PDF's text, links and form fields are never re-rendered.
- **A target size is an upper bound.** Video and images get one extra pass aimed at the overshoot;
  audio targets are already a hard bitrate ceiling. If the target is impossible, say so rather than
  producing an unwatchable file.
- **The encoder must fit the container.** An MP3 cannot be written into an M4A; the output format is
  chosen first and the codec follows it. The same rule applies to every FFmpeg job: the input and
  output paths are passed in, never assumed to be `input` and `output.mp4`.
- **Refuse what cannot be done safely** and name the format: legacy binary Office files, masked or
  indexed-colour PDF images, encrypted PDFs that will not open, files that already run too lean for
  a second lossy pass to be worth it.
- **Detect from bytes where it matters.** A PDF must start with `%PDF-`; an Office package must hold
  its document part; a file type without a writer is left alone.
- **Verify every rewrite** before handing it over, using the same reader a user's application would
  use.
- **Keep the name honest.** A TIFF re-saved as JPEG is named `.jpg`; a WebM re-encoded to H.264 is
  named `.mp4`.
- **Nothing leaves the device.** Every encoder is local: the canvas, pdf-lib, JSZip/fflate and the
  self-hosted FFmpeg WebAssembly build.

## Files

- `src/shrink/shrink.js` — kinds, presets, bitrate/resolution maths, outcome rules, naming, format notes.
- `src/shrink/shrink-file.js` — the single entry point and the per-kind dispatch.
- `src/shrink/shrink-media.js` — FFmpeg loading, stream probing, video/audio/GIF argument builders.
- `src/shrink/shrink-pdf.js` — PDF page-image recompression and its sizing helpers.
- `src/shrink/shrink-image.js` — canvas encode loop, image decoding, text hand-off.
- `src/shrink/shrink-text.js` — deterministic gzip, JSON minification.
- `src/shrink/shrink-zip.js` — Office/Zip repacking and verification.
- `src/shrink/shrink-ui.js` — the shrink section: intake, presets, target size, results, downloads.
- `tests/shrink-units.mjs` — 150+ checks with no browser and no FFmpeg download.
