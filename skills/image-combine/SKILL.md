# Skill: combine images into an animation

Turn any number of images — in any mix of formats and sizes — into one animated GIF, APNG, WebP,
MP4 or WebM, in order, with a chosen time per image.

This skill runs entirely in the browser as part of the Convert app. The reference implementation is
`src/combine/combine.js` (planning, FFmpeg arguments, the build job), `src/combine/combine-render.js`
(decode and draw each image onto a same-size canvas frame) and `src/combine/combine-ui.js` (the
interface). The FFmpeg engine is shared with Shrink and Artwork through `src/shared/engine.js`.

## How it works

1. Every input is decoded (`createImageBitmap`, with the bundled FFmpeg as the fallback for HEIC,
   AVIF, TIFF and JPEG 2000) and drawn onto a canvas of the output size, so mixed formats and
   dimensions never matter. Fit is **contain**, **cover** or **stretch**; the background is a colour
   or, for GIF, APNG and WebP, transparent.
2. Each canvas is written as a PNG frame into FFmpeg's file system.
3. FFmpeg's concat demuxer stitches the frames with a per-frame duration:
   - GIF: a per-frame palette (`palettegen stats_mode=single` + `paletteuse new=1`).
   - APNG / animated WebP: variable frame rate, so every frame keeps its own delay.
   - MP4 (H.264) / WebM (VP8): constant frame rate, even dimensions, no alpha.
4. The final frame's delay cannot be set through the demuxer, so `setLastDelay()` writes it into the
   finished file (GIF, APNG and WebP).

## Inputs

- Images in order (the interface can sort by name, reverse, move and remove).
- `format`: `gif` | `apng` | `webp` | `mp4` | `webm`.
- `frameMs` (default 500), per-item `ms` override, `fps` for video (default 25).
- `width` / `height` (0 = auto: first image's size, capped at 720 px for GIF and 1280 px otherwise).
- `fit`, `background` (`#rrggbb` or `transparent`), `loop`.

## Limits

600 frames, 900 million pixels in total (frames × width × height), sides 16–2048 px. Beyond that the
job is refused with a message rather than crashing the tab.

## Tests

| command | what it proves |
| --- | --- |
| `npm run test:combine` | planning rules, then every format built with the real bundled FFmpeg; frame count and per-frame delays read back from GIF, APNG and WebP |
| `npm run test:combine-e2e` | the built page in Chromium: eight images in eight formats and sizes, sorted, reordered, built in all five outputs and downloaded |

## Using it from code

```js
import { combineImages } from './src/combine/combine.js';
import { measureImage, renderFrameInBrowser } from './src/combine/combine-render.js';

const out = await combineImages(
  files.map(file => ({ file })),                // add { ms: 1500 } to hold one image longer
  { format: 'gif', frameMs: 400, width: 480, fit: 'cover' },
  { renderFrame: renderFrameInBrowser, measure: measureImage }
);
// out.bytes (Uint8Array), out.mime, out.name, out.width, out.height, out.frames, out.durationMs
```

Outside a browser, supply your own `renderFrame(file, plan)` that returns PNG bytes at
`plan.width × plan.height` (see `tests/combine.mjs`).
