# Convert.

A private, browser-based universal file converter with a clean shadcn/ui-inspired interface and Lucide-style icons.

**Live app:** https://tezzaaaaaa.github.io/ultimate-file-converter/

Convert batches of media, images, documents, spreadsheets and presentations directly in the browser. Files are processed locally by the app; no conversion backend or account is required.

## Tool directory

Each card opens its own workspace. The directory has four collapsible groups:

- **Files & media:** convert files, combine images into animations, shrink files and edit album artwork.
- **Text & numbers:** word counter, case converter, unit converter and percentage calculator.
- **Code & design:** HTML viewer, JSON formatter, HTML entity encoder and colour converter.
- **Encoding & security:** Base64 and URL encoding/decoding, UUID generation and SHA-256 hashing.

Press `/` to search by tool, task or format. Star frequently used tools to collect them in **Favourites**. The browser remembers favourite tool IDs and the grid/list preference locally. **Back to tools** restores the directory without clearing work in the current tab. Each workspace also has a direct link, such as `#converter` or `#word-counter`.

Browse featured file tools using the carousel arrows, slide indicators, a swipe or a drag. Keyboard users can use Left, Right, Home and End. Automatic rotation pauses offscreen and on hover, stops after manual navigation, and is disabled with reduced motion.

The HTML viewer renders previews in a sandboxed frame with scripts and network access disabled, and can download the source as an HTML file. Utilities operate locally in the browser; no text input is sent to a conversion server. The tool directory and featured illustrations are included in the generated offline asset manifest.

## Features

- Batch file selection and drag-and-drop
- Per-file output format selection
- Audio conversion: MP3, M4A, AAC, WAV, FLAC, OGG and OPUS
- Video conversion: MP4, MOV, WEBM, MKV, AVI and GIF
- Image conversion: JPG, PNG, WEBP, BMP and TIFF, plus rasterisation of SVG inputs
- Image-to-PDF conversion
- Video frame extraction to a ZIP of JPG images
- Text-based document conversion for TXT, Markdown, HTML, DOCX, ODT, RTF and PDF
- Spreadsheet conversion for XLSX, XLS, CSV and ODS, including basic text-based PDF export
- Basic presentation text extraction/rebuilding for PPTX and ODP inputs
- File shrinking: images, audio, video, PDFs, Office documents, ZIPs and text re-encoded smaller,
  with three strength presets, an optional target size, and a result only offered when it really got
  smaller
- ZIP packaging, progress reporting, and individual or batch downloads
- Album artwork finder: reads an audio file's tags, looks up the matching release cover, and
  embeds it with the metadata intact
- Combine tool: any number of images, in any mix of formats and sizes, built into an animated GIF,
  APNG, WebP, MP4 or WebM
- Responsive shadcn/ui-inspired interface with Lucide-style icons and reduced-motion support

## Combine tool

The combine section builds one animation from as many images as you add, however different they are.

1. Add images (JPG, PNG, WebP, GIF, AVIF, HEIC, TIFF, BMP, SVG and more, mixed freely) by choosing or
   dropping them. Reorder with the arrows, sort by name, reverse, or remove.
2. Choose the output (GIF, APNG, animated WebP, MP4 or WebM), how long each image shows, an optional
   width and height, how images fit (contain, cover, stretch), the background colour (or transparent
   for GIF, APNG and WebP), the frame rate for video, and whether it loops.
3. Build, preview and download. Every image is drawn onto a same-size frame first, so different
   dimensions never matter; the bundled FFmpeg then stitches the frames with per-frame timing.

Limits: 600 images and 900 million pixels per animation (frames × width × height). MP4 and WebM
cannot carry transparency, so a transparent background is drawn black there. `npm run test:combine`
builds every format with the real FFmpeg and reads the frame count and delays back;
`npm run test:combine-e2e` does it through the built page with eight images in eight formats. The
agent-facing description is in `skills/image-combine/SKILL.md`.

## Shrink tool

The shrink section makes files smaller without changing what they are. Pick files, choose a
strength (Light, Balanced or Strong), and optionally a target size; everything runs on the device.

How each kind is reduced:

| Files | What is done |
| --- | --- |
| JPG, PNG, WEBP, AVIF, HEIC, BMP, TIFF | Decoded, resampled to a smaller long edge and re-encoded. PNG stays lossless; photographs become JPEG. Encoding quality is walked down (and the scale reduced) until the result fits, so a file is never handed back bigger than it arrived. |
| GIF | Every frame is re-encoded through FFmpeg with its own palette and the timing kept, so the animation survives. |
| MP3, M4A, AAC, OGG, OPUS | Re-encoded once at a lower bitrate. A file that is already below 112 kbps is barely touched and told so, because a second lossy pass costs more quality than the size is worth. |
| WAV, AIFF, FLAC, ALAC | Kept lossless as FLAC (every sample preserved) unless a specific size is asked for, in which case a smaller lossy copy is offered. |
| MP4, MOV, WEBM, MKV, AVI | Re-encoded as H.264 at a bitrate computed from resolution, frame rate and the preset, capped at the preset's long edge (1080p on Balanced, 720p on Strong). A rotated phone clip is capped as portrait, not landscape. WebM and AVI are written as MP4, because WebM cannot carry H.264 and an AVI's index makes seeking unreliable. |
| PDF | Each page image is inflated (Flate or JPEG), re-encoded at a lower DPI and JPEG quality, and written back in the same place with the same footprint. Text, vector art, links and form fields are untouched. |
| DOCX, XLSX, PPTX, ODT, ODS, ODP, EPUB | The Zip parts are recompressed with stored junk dropped (writer thumbnails, custom previews), then the package is re-opened and every content part is verified before download. |
| ZIP | Entries are re-deflated; entries that are already compressed are stored instead of wasted work. |
| TXT, MD, CSV, JSON, HTML, XML | Compressed to `.gz` byte for byte. JSON is minified first, with the parsed value proven identical. |

Rules the tool follows:

- **A result is only offered when it is really smaller.** A rewrite that grows, or saves under 5%,
  is refused and the reason is shown beside the file instead of a bigger file labelled "shrunk".
- **A target size is an upper bound, not a promise.** Video and images get a second, slower pass
  aimed at what actually came out (an audio target is already a hard bitrate ceiling). When the
  target cannot be reached without making the file unusable, the tool says so.
- **Nothing is invented.** No OCR, no upscaling, no quietly dropped pages, tracks, sheets or entries.
  Every rewritten package and every compressed text file is read back before it is offered.
- **Formats a browser cannot write back are named honestly.** A TIFF becomes a `.jpg`; a WebM
  re-encoded to H.264 becomes an `.mp4`; a WMA that has to be re-containerised says so.

`npm run test:shrink` checks the format detection, the size maths, the presets, the FFmpeg
argument builders, the PDF image decoder and sizing helpers, the JSON minifier and the Zip/ODF
repacker in plain Node, with no browser and no FFmpeg download. `npm run test:shrink-media` goes
further: it runs the real argument builders against the bundled WebAssembly FFmpeg in Node, encoding
a generated video, WAV, MP3, PNG and GIF, then reopening each result to confirm the stream survived.
`npm run test:shrink-engine` runs the whole orchestrator against that same encoder, so the dispatch,
probing, naming and 5% gate are covered end to end rather than layer by layer — the join between two
correct halves is where the bugs were. `npm run test:shrink-image` and `npm run test:shrink-pdf`
do the same for the canvas and PDF paths, with the canvas backed by FFmpeg. `npm run test:shrink-ui`
runs the actual interface module against a small DOM, so the queue, states and download list are
exercised without a browser. `npm run test:shrink-all` runs every suite that needs no browser.
`npm run test:shrink-e2e` drives the built app in Chromium — or WebKit with
`PLAYWRIGHT_BROWSER=webkit` — shrinking an image, text, JSON, a DOCX and an ODT, and inspecting each
download for validity and content.

## Album artwork tool

The artwork section finds the right cover for an audio file and writes it into the file, ready to
download.

1. Drop in an audio file. Its tags are read locally; the file itself never leaves the device.
2. The tags (or, for an untagged file, the filename) are used to search Apple Music, MusicBrainz and
   the Cover Art Archive, Deezer and Wikipedia. Candidates are scored against the file's title,
   artist and album, and the best match is preselected.
3. Results are filtered, not just sorted: a cover is only offered when it actually agrees with the
   file. A same-titled release by another artist, or the right song on a different album, is
   discarded, and a vague search (a title alone, or a filename like `audio_2024_05_01`) is not run at
   all rather than filling the grid with unrelated covers. Deluxe/live/remastered editions of the
   right release still count as a match. A file that already has artwork offers its own cover first,
   so nothing is replaced by accident.
4. If nothing matches, the tool shows the **song title, artist and album** it searched for and lets
   you correct them and search again — so a file with no tags, a typo or an awkward title can still
   be matched by typing what the track actually is.
   Typing into those fields **browses** instead of matching: an artist on its own lists every album
   that artist has (Deezer's artist catalogue, MusicBrainz releases and Apple's album catalogue), a
   song title lists the releases containing it, and both can be combined. Browsing filters by
   *relevance* — results must be by that artist — so the list is a discography, not noise, and
   nothing is preselected.
5. Still nothing? Paste an **Apple Music link** (the same idea as the
   [Apple Music Artwork Finder](https://bendodson.com/projects/apple-music-artwork-finder/)) and the
   artwork is taken straight from that release, or paste any image URL.
6. Pick a cover and press **Embed artwork**. The image is centre-cropped to a square, resized to
   1000 px and re-encoded, so oversized or oddly shaped covers are handled.

Apple Music is the first service searched because its catalogue is the largest of the free ones. The
search is deliberately narrow: Apple is queried with the artist plus the album or track, and never
with the artist alone (that returns every other release by that artist). Its
store API is keyless, and the 100 px thumbnail it returns is rewritten to the 3000 px
`…/3000x3000bb.jpg` file before download. If a storefront does not list a release, the search retries
across several regions; the same link reading powers the Apple Music link box, which accepts album,
song, artist, music-video, playlist and curator URLs.

The audio is never re-encoded when the container has a native writer, and existing tags are kept:
only the artwork frame is replaced, plus any title/artist/album field that was missing and can be
filled from the chosen release (this second option can be turned off).

| Container | How the cover is written |
| --- | --- |
| MP3 | ID3v2.3 `APIC` frame, prepended |
| FLAC | FLAC `PICTURE` block plus Vorbis comments |
| M4A, MP4, MOV, ALAC | `covr` atom inside a rebuilt `moov`/`udta`/`meta`/`ilst` |
| WAV | `id3 ` chunk (existing `LIST/INFO` tags migrate into the new ID3 tag) |
| AIFF, DSF | `ID3 ` chunk / appended ID3 tag |
| OGG, OPUS | `METADATA_BLOCK_PICTURE` comment on the audio stream, via the bundled FFmpeg |
| WMA, raw AAC | re-containerised to M4A/MKA that can carry the art, via the bundled FFmpeg |

The container is detected from the file's bytes, not its extension, so a FLAC file renamed to `.mp3`
is still written as FLAC. Every download is read back inside the browser before it is offered, and
the tool refuses to hand over a file whose artwork or tags did not survive.

The artwork search is the only part that uses the network, and only the title/artist/album text (or
an Apple Music link you paste) is sent. If the services cannot be reached the tool says so instead of
claiming nothing was found, and a pasted image URL still works offline. The search is powered by
public catalogues whose terms apply.

## Folder layout

| Path | What lives there |
| --- | --- |
| `tool-library.js`, `src/library/`, `images/` | the tool directory, utilities, carousel, icons and featured artwork |
| `src/convert/` | the main converter (`app.js`) |
| `src/combine/` | images to animation |
| `src/shrink/` | file shrinking |
| `src/artwork/` | album artwork finder |
| `src/shared/` | the one FFmpeg engine all tools share |
| `skills/` | step-by-step descriptions of each tool for agents, including `image-combine` and `image-video-layer-separation` |
| `tests/` | Node suites, the Playwright browser suites, and `support/` harnesses |
| `index.html`, `styles.css`, `sw.js`, `build.mjs` | the page, its styles, the offline service worker and the esbuild bundler |

## Agent skills

- [Combine images into an animation](skills/image-combine/SKILL.md) — combine mixed image formats and sizes into GIF, APNG, WebP, MP4 or WebM.
- [Separate an image or video into editable layers](skills/image-video-layer-separation/SKILL.md) — identify elements, create transparent layer assets, reconstruct the background and verify a layered reconstruction. This is an agent workflow, not an in-app segmentation feature.

## Important format limitations

This is a browser-based converter, not a full-fidelity Office rendering suite.

- Scanned/image-only PDFs are not OCR-processed.
- Document conversion focuses on text. Original page design, styles, tracked changes, images, tables and embedded objects may not be preserved.
- Spreadsheet-to-PDF output is a readable text export, not a reproduction of the original spreadsheet layout.
- Presentation-to-PDF output is a basic text export. Rebuilt PPTX files do not retain the original themes, layouts, animations, media or transitions.
- CSV can represent only one sheet; exporting a multi-sheet workbook to CSV may omit other sheets.
- Legacy binary DOC/PPT conversion, multi-page PDF-to-image export and high-fidelity Office-to-PDF rendering are not implemented.
- SVG inputs are rasterised to PNG before conversion, so text and shapes are flattened.
- TIFF inputs cannot be decoded by every browser, so they are rasterised through the FFmpeg engine first.
- ZIP packages files; it does not convert their internal formats.

## Privacy and processing

Files are selected and processed in the browser. The app does not implement a file-upload API or require an account. The first visit requires an internet connection to load the app and install its offline cache, which also stores the searchable tool directory, all bundled conversion libraries, FFmpeg WebAssembly files and self-hosted UI fonts (DM Sans and Manrope). After installation, every local utility, HTML preview and file-processing workflow works without a network connection. Album-artwork catalogue searches remain an online-only feature; local artwork embedding can still run offline when the image is on the device. The service worker stores the application, FFmpeg WebAssembly engine and conversion libraries on this device. Once the offline cache has finished installing, the app can be reopened and used without an internet connection. Keep this site's stored data to retain offline support. Selected media files are never sent to a conversion server.

## Offline use

Open the site once while online and wait for the service worker to finish installing the offline cache. Subsequent visits and conversions can run without a network connection. The FFmpeg WebAssembly engine, its worker and the UI fonts are served locally; conversion does not call a CDN.

`npm run test:offline` builds the app and then converts a media file, an image, a document, a spreadsheet and an SVG with the network disabled, which guards against offline regressions. Run `npm run fixtures` first if the sample files are missing (it needs the FFmpeg CLI).

## Run locally

Serve the project through a local web server rather than opening `index.html` directly with `file://`, because browser module and WebAssembly security rules can block local-file execution.

The project is a static HTML, CSS and JavaScript app suitable for GitHub Pages or another static host.

## Technology

- HTML, CSS and JavaScript
- [FFmpeg WebAssembly](https://github.com/ffmpegwasm/ffmpeg.wasm) for media conversion and the
  artwork fallback for Ogg-family containers
- [SheetJS](https://sheetjs.com/) for spreadsheet processing
- [JSZip](https://stuk.github.io/jszip/) for Office-file reading and ZIP creation
- [pdf-lib](https://pdf-lib.js.org/) for PDF creation
- [PDF.js](https://mozilla.github.io/pdf.js/) for text-based PDF extraction
- [Fontsource](https://fontsource.org/) for the self-hosted DM Sans and Manrope webfonts

## Branding

The `favicon.svg` file is used for the browser-tab icon and the header logo.

## Credits and licensing

This project uses third-party open-source libraries. Their respective licenses apply. FFmpeg and its codecs may also have separate licensing considerations; review the applicable licenses for your use case.

## Status

Convert is a static, browser-based converter. Conversion support and output fidelity depend on the source format, target format, browser and included libraries.
