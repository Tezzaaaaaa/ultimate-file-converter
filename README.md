# Convert.

A private, browser-based universal file converter with a clean shadcn/ui-inspired interface and Lucide-style icons.

**Live app:** https://tezzaaaaaa.github.io/ultimate-file-converter/

Convert batches of media, images, documents, spreadsheets and presentations directly in the browser. Files are processed locally by the app; no conversion backend or account is required.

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
- ZIP packaging, progress reporting, and individual or batch downloads
- Album artwork finder: reads an audio file's tags, looks up the matching release cover, and
  embeds it with the metadata intact
- Responsive shadcn/ui-inspired interface with Lucide-style icons and reduced-motion support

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
   that artist has (Deezer's artist catalogue, MusicBrainz releases and Apple's album catalogue),
   a song title lists the releases containing it, and both can be combined. Browsing filters by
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

Files are selected and processed in the browser. The app does not implement a file-upload API or require an account. The first visit requires an internet connection to load the app and install its offline cache, which also stores the self-hosted UI fonts (DM Sans and Manrope) so no request leaves the device afterwards. The service worker stores the application, FFmpeg WebAssembly engine and conversion libraries on this device. Once the offline cache has finished installing, the app can be reopened and used without an internet connection. Keep this site's stored data to retain offline support. Selected media files are never sent to a conversion server.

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
