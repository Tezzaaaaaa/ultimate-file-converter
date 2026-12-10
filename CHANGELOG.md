# Changelog

All notable changes to this project are documented here.

## [Unreleased]

### Added

- **Combine tool.** Any number of images, in any mix of formats and sizes (including HEIC, AVIF and
  TIFF), become one animated GIF, APNG, WebP, MP4 or WebM. Frames are normalised to a common size
  (contain, cover or stretch, with a colour or transparent background), stitched through FFmpeg's
  concat demuxer with per-frame timing, and the last frame's hold time is written into the file.
  Includes `skills/image-combine/SKILL.md`, `npm run test:combine` and `npm run test:combine-e2e`.

- **Shrink tool.** A new section makes files smaller without changing what they are: images are
  resampled and re-encoded, audio and video are re-encoded at a computed bitrate, PDFs have their
  page images recompressed, Office packages are re-packed with writer previews removed, ZIPs are
  re-deflated, and text is gzipped byte for byte (JSON minified first, with the parsed value proven
  identical). Three strength presets scale with the input, and an optional target size is treated as
  an upper bound that gets one more pass when a first encode overshoots.
- A result is only offered when it is genuinely smaller: anything that grows, or saves under 5%, is
  refused with the reason shown beside the file. Every rewritten package and every compressed text
  file is read back and verified before it is offered, and a file type that cannot be handled is
  explained instead of failing.
- Video shrinking caps the *long* edge, so a rotated phone clip is capped as portrait rather than
  being blown up to a landscape width. Rotation metadata is applied by the scaler, so the output is
  upright and carries no stale rotation tag.
- `npm run test:shrink` covers format detection, the size maths, presets, FFmpeg argument builders,
  the PDF image decoder, the JSON minifier and the Office/Zip/ODF repacker in plain Node, with no
  browser and no FFmpeg download; `npm run test:shrink-media` runs the media argument builders
  against the bundled WebAssembly FFmpeg in Node and reopens every result; `npm run test:shrink-ui`
  runs the interface module against a DOM shim; `npm run test:shrink-e2e` shrinks real files in the
  built app and inspects the downloads. A new `fflate` dependency provides deterministic gzip and
  the PDF image inflater.
- PDF shrinking reads the form PDFs actually store page images in: raw pixels deflated with Flate
  (zlib-wrapped or raw deflate, RGB, grey or CMYK), not just embedded JPEGs. Images that use a
  predictor, a mask, an indexed colour space or 16-bit samples are left alone and counted.
- A file whose bytes do not match its name — a `.pdf` that is not a PDF, a `.docx` that is not a Zip
  package, a truncated archive — is refused with a sentence rather than a parser error. An ODF
  package whose `mimetype` entry is not first and stored is rejected by byte-level verification.
- A photo saved as PNG is offered as a smaller JPEG (and told so) once the lossless pass gains
  little; screenshots and line art stay lossless. A video that already runs under 240 kbps, or an
  audio file under 112 kbps, is left alone rather than encoded a second time for a few percent.
- Fixed: the FFmpeg jobs were given a fixed `input`/`output.mp4` while the orchestrator wrote and
  read a unique name per job, so every video, audio and GIF shrink failed on a real worker. The
  argument builders now take the paths, and `npm run test:shrink-engine` runs the orchestrator
  against the bundled encoder so the join between the two halves is covered.
- Fixed: a shrunken MP3 was paired with the AAC encoder and written into an M4A, which MP4 cannot
  hold. The encoder is now chosen from the output container, so an MP3 stays an MP3.
- Fixed: an animated GIF rebuilt at its original size could come out larger, because a re-encode
  adds a palette. GIF shrinking now applies the preset's scale.
- Fixed: a PNG photograph asked for at a specific target used to come back as a PNG that was well
  over that target, because the JPEG fallback only triggered below a 15% gain. A missed target now
  triggers it too, so a 45 KB request on a 211 KB photo lands at 40 KB instead of 86 KB. The
  decision is extracted as `planPngFallback` and unit-tested, including the case where a screenshot
  stays lossless.
- Fixed: an image row read "1400 x 1000 (was 0 x 0)". The original dimensions were read from the
  bitmap after it had been closed, and a closed `ImageBitmap` reports nothing. A browser was the only
  place this showed, so the canvas stand-in used by the tests now closes the same way.
- Fixed: when a browser refused every attempt to re-encode an image, the shrinker threw a
  `TypeError` instead of explaining itself - the result was inspected before it was known to
  exist. A refusal now names the encode rather than the decode, and one refused size no longer
  stops the walk.
- Fixed: a size target on a large photo could not be reached. The quality walk stopped at a third of
  the original resolution, which is still 467 px on a 1400 px image, and the result sat at 78 KB
  against a 45 KB target. The floor is now the short edge in pixels (240), with a final halving when
  a target is still missed and a smaller picture is the better answer.

- Searching an artist, a song title, or both now **browses** rather than matching: an artist alone
  lists every album that artist has, including compilations and releases with unrelated names. Uses
  Deezer's artist catalogue, MusicBrainz releases and Apple's album catalogue. Browsing keeps only
  results by that artist, preselects nothing, scrolls the grid for large discographies, and shows
  what it is listing. Matching a file's own cover keeps its strict rules.

- Album artwork searches Apple Music first, then MusicBrainz, Deezer and Wikipedia. Apple's 100 px
  thumbnail is upgraded to the 3000 px store artwork, and the search retries across storefronts.
- When no cover matches, the artwork tool now shows editable **song title, artist and album** fields
  (pre-filled with whatever it read) and searches again, so untagged or oddly tagged files can still
  be matched.
- An **Apple Music link** box fetches artwork straight from a release, track or artist — the same
  approach as the Apple Music Artwork Finder. Album, song and artist links are read.
- A lookup that fails because the services are unreachable is now reported as exactly that, with a
  suggestion, instead of "no cover found".

- Album artwork tool. Drop in an audio file and it reads the file's tags in the browser, searches
  MusicBrainz/Cover Art Archive, iTunes, Deezer and Wikipedia for the matching release cover, scores
  the candidates against the file's title, artist and album, and embeds the chosen image before
  download. MP3, FLAC, M4A/MP4, WAV, AIFF and DSF are written natively (no re-encode, tags kept);
  OGG/Opus use a `METADATA_BLOCK_PICTURE` comment; WMA and raw AAC are re-containerised so the art
  can be carried. Containers are detected from the file bytes, so renamed files still embed
  correctly, and every download is verified before it is offered.
- `npm run test:artwork` exercises the whole flow with the search services mocked and checks each
  output with `ffprobe`, covering artwork presence and tag retention.

### Fixed

- Artwork searches no longer produce random covers. Results are now filtered by agreement, not just
  sorted: a different artist, a different album, or a different song is discarded, while
  deluxe/live/remastered editions of the right release are kept. A search with too little to go on
  (a title alone, or a filename such as `audio_2024_05_01.mp3`) is not run at all, and the message
  says so instead of showing unrelated covers.
- Song titles and album names containing qualifiers ("Demo Album (Deluxe Edition)", "Song
  (Remastered)") now match the plain release instead of scoring as a different record.
- A file that already contains artwork offers that artwork first and preselected, instead of
  replacing it with whatever a search returns.
- Album names typed for one file no longer leak into the search for the next file.
- Apple is no longer searched with the artist name alone, which filled the grid with unrelated
  albums by that artist.

- Large videos (over 100 MB) convert to MP4 about twice as fast (ultrafast preset, capped at 720p) and
  the conversion timeout is 90 minutes instead of 15, so multi-minute music videos finish on phones.
- 10-bit/HDR video now converts to 8-bit H.264 MP4. The single-threaded WebAssembly x265 path never
  finished 4K clips (stuck at 10%) and blocked deploys.
- Progress no longer sits at 10% for sources without a duration (browser-recorded WebM, screen
  captures, live streams). FFmpeg reports no progress fraction for them, so the bar now follows
  the processed media time ("0:12 processed") instead of freezing until the file finishes.
- JPG output no longer aborts the FFmpeg engine. The bundled `mjpeg` encoder crashed
  ("memory access out of bounds") whenever a quality scale was requested, so image-to-JPG,
  video-to-JPG and video frame extraction could hang indefinitely. JPEG writes now pin the
  Huffman tables (`-huffman 0`).
- Frame extraction to a ZIP of JPGs works again, including multi-frame runs.
- Document-to-PDF conversion works. PDF was offered for TXT, Markdown, HTML, DOCX, ODT, RTF
  and PDF inputs but every attempt failed with "this output pathway is not supported".
- SVG inputs convert instead of failing. They are rasterised through the browser and then
  converted, instead of being handed to an FFmpeg build with no SVG decoder.
- TIFF-to-PDF conversion rasterises through the FFmpeg engine when the browser's image
  decoder cannot read the source.
- GIF-to-WEBM conversion no longer fails on the source's alpha channel (now pinned to
  `yuv420p`).
- PDF export escapes characters that the standard PDF fonts cannot encode.

### Changed

- Source reorganised into `src/convert`, `src/shrink`, `src/artwork`, `src/combine` and `src/shared`.
  Shrink, Artwork and Combine now share one lazily loaded FFmpeg instance instead of each loading
  its own 30 MB copy.
- The UI fonts (DM Sans and Manrope) are self-hosted from the Fontsource packages and
  included in the offline cache. The Google Fonts import meant the site was not fully
  offline and the typography silently degraded without a connection.
- `npm run test:offline` now verifies media, image, document, spreadsheet and SVG
  conversions with the network disabled, plus offline font loading and cache contents.

## [1.0.0] — 2026-09-07

### Added

- Initial macOS audio conversion Shortcut project.
- Local FFmpeg-based processing.
- Documentation for installation, usage, privacy, compatibility, and troubleshooting.
