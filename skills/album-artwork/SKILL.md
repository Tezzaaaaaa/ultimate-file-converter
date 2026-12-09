# Skill: album artwork

Find the matching album cover for an audio file and embed it without losing metadata.

This skill runs entirely in the browser as part of the Convert app. The reference
implementation is `src/artwork/artwork.js` (tag reading, search, byte-level writers) plus
`src/artwork/artwork-ui.js` (the interface) and `src/artwork/artwork-engine.js` (FFmpeg fallback). The
regression suite is `tests/artwork.mjs`.

## When to use it

- A download, rip or voice memo has no cover art and the file should look right in a player.
- A file's artwork is wrong, missing or too small and should be replaced.
- A file's title/artist/album tags are missing and the matching release is known.
- Artwork must be added without re-encoding the audio or losing replay gain, lyrics or ratings.

## Inputs

- An audio file (any container; see the table below).
- Optionally, a specific image URL to use instead of searching.

## Steps

1. **Read the tags locally.** The container is detected from the file's magic bytes, never the
   extension, then the tags are parsed:
   - MP3: ID3v2.2/2.3/2.4 (plus ID3v1 fallback); AIFF/DSF/WAV: their ID3 chunks; WAV also
     reads any `LIST/INFO` chunk.
   - FLAC: Vorbis comments and `PICTURE` blocks.
   - M4A/MP4/MOV: `ilst` atoms inside `moov/udta/meta`.
   - OGG/Opus: the comment header of the first logical stream.
   - WMA/ASF: Content Description and Extended Content Description objects.
2. **Search.** Query Apple Music (songs, then albums, then artist), MusicBrainz (recording or
   release), Cover Art Archive, Deezer and Wikipedia. Search text is title/artist/album from the
   tags, or `Artist - Title` from the filename when the file is untagged. Apple store artwork is
   requested at 3000 px rather than the 100 px thumbnail the API returns.
3. **Rank and filter.** Score candidates with weighted similarity (album 3, artist 2, title 1.6, year
   bonus) and then *discard* any that do not actually agree with the file: a different artist, a
   different album or a different song. Release qualifiers (live, deluxe, remastered) are ignored so
   those editions still match. Reject candidates with no artwork. Only preselect a candidate whose
   score is unambiguous.
   - Do not search at all without at least two of title/artist/album (or one distinctive album name):
     a one-word query matches hundreds of unrelated releases and looks random.
   - Never search with the artist alone.
   - Never invent a search term from a filename like `audio_2024_05_01` or `track 3`.
   - Offer the file's own embedded artwork first when it already has one.
4. **Ask when it fails.** If nothing matches, or the file has no tags at all, show editable song
   title / artist / album fields (pre-filled with what was read) and search again. Also accept an
   Apple Music link — the same approach as bendodson.com's Apple Music Artwork Finder — and take the
   artwork from that release, or a pasted image URL. Never dead-end on a file the catalogues do not
   know.
5. **Prepare the image.** Download, decode, centre-crop to a square, resize to 1000 px and
   re-encode (JPEG, falling back to PNG or WebP if the platform has no JPEG encoder).
6. **Write.** Use a native writer where one exists (see the table); otherwise stream-copy through
   the bundled FFmpeg.
7. **Verify.** Re-read the written bytes and confirm the artwork is present and the tags are
   intact before offering the download.

## Writers

| Container | Written as | Audio |
| --- | --- | --- |
| MP3 | ID3v2.3 tag with an `APIC` front-cover frame, prepended; old ID3v1 trailer dropped | copied |
| FLAC | existing blocks kept; Vorbis comment and `PICTURE` block rebuilt | copied |
| M4A/MP4/MOV/ALAC | `moov` rebuilt with `udta/meta/ilst`, `covr` atom; other atoms byte-identical | copied |
| WAV | `id3 ` chunk replacing any old one; `LIST/INFO` values migrated into the ID3 tag | copied |
| AIFF, DSF | `ID3 ` chunk / appended tag; DSF's offset field updated | copied |
| OGG, Opus | base64 `METADATA_BLOCK_PICTURE` comment on the audio stream | copied, or re-encoded when the codec does not fit the container |
| WMA, raw AAC | re-containerised to MKA / M4A so the art has somewhere to live | copied or converted as needed |

## Two modes

- **Match** (automatic, from the file's tags): strict. Needs two of title/artist/album, rejects
  anything that disagrees, shows nothing rather than guessing.
- **Browse** (the user typed a search): an artist lists the whole discography, a title lists the
  releases containing it. Results must be by that artist (`isRelevantCandidate`), but album and track
  names are unconstrained — that is the point. Nothing is preselected.

## Rules that keep it fail-proof

- Detect the container from bytes; extensions are frequently wrong.
- Prefer the file's own tags; use the filename only as a fallback.
- Keep every frame that is not being edited — only the picture and edited text frames change.
- Sniff the real image format before writing it (`imageMimeFromBytes`); mislabelled MIME types make
  readers reject art.
- Re-embedding replaces the artwork instead of stacking a second picture.
- Verify the written file before download and refuse to serve a broken result.
- If a service is unreachable, keep going with the others; if every service is down, say the
  services were unreachable rather than "no cover found", and still allow a pasted URL or Apple link.
- Always give the user a manual way out: editable search text, an Apple Music link, an image URL.
- Never send the audio file anywhere; only title/artist/album text leaves the device.

## Files

- `src/artwork/artwork.js` — container detection, readers, writers, search and ranking.
- `src/artwork/artwork-ui.js` — the artwork section: file intake, candidate grid, embed, verify, download.
- `src/artwork/artwork-engine.js` — lazily loaded FFmpeg wrapper used by the Ogg/Opus and re-container paths.
- `tests/artwork.mjs` — mocked-search end-to-end suite that validates every output with `ffprobe`.
