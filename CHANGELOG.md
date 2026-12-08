# Changelog

All notable changes to this project are documented here.

## [Unreleased]

### Added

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
