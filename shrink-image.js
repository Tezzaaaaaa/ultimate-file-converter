// Shrink engine: images and text.
//
// Image shrinking runs on a canvas: the browser decodes, the canvas resamples,
// and the platform encoder writes the result. That costs nothing to load and is
// faster than starting a WebAssembly media engine for a 40 KB photo.
//
// The loop is important: a single pass at the preset quality can miss both the
// "smaller than the original" requirement and a target size, so the encoder
// re-runs with a lower quality (and, if needed, a smaller scale) until the result
// fits or the floor is reached.

import { compressText, compressTextZip } from './shrink-text.js';

// Formats the app accepts but a canvas often cannot decode (HEIC, AVIF, TIFF).
// Those are converted to PNG by the bundled FFmpeg first, which has the decoders.
const NEEDS_FFMPEG = ['heic', 'heif', 'avif', 'tif', 'tiff', 'jp2', 'j2k'];

export async function decodeForShrink(file) {
  try {
    return await decodeImage(file);
  } catch (error) {
    const extension = String(file.name || '').split('.').pop().toLowerCase();
    if (!NEEDS_FFMPEG.includes(extension)) throw error;
    const engine = await import('./shrink-media.js');
    const ffmpeg = await engine.loadShrinkEngine();
    const input = engine.fileSystemName(file.name, 'image-in');
    const output = input.replace(/[^/]+$/, 'image-out.png');
    await engine.writeBytes(ffmpeg, input, new Uint8Array(await file.arrayBuffer()));
    try {
      await engine.exec(ffmpeg, engine.imageArgs({ ext: 'png', input, output }), 5 * 60 * 1000);
      const bytes = await engine.readBytes(ffmpeg, output);
      return await decodeImage(new Blob([bytes], { type: 'image/png' }));
    } finally {
      await engine.removeFiles(ffmpeg, [input, output]);
    }
  }
}

const MAX_PIXELS = 120 * 1000 * 1000;

export async function decodeImage(file) {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file); } catch { /* SVG and odd formats fall back */ }
  }
  // A HEIC or TIFF has no decoder in most browsers. The bundled FFmpeg can read
  // HEVC and TIFF, so those are normalised to PNG and decoded from there rather
  // than being reported as an unsupported image.
  if (typeof Image === 'undefined') throw new Error('this image could not be decoded in this environment');
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.decoding = 'sync';
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('this image could not be decoded by the browser'));
      image.src = url;
    });
    return await createImageBitmap(image);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function drawScaled(bitmap, width, height, flattenWhite) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (flattenWhite) {
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
  }
  // High-quality downscaling matters more than speed here: a browser's default
  // bilinear resize on a 6000 px photo is what makes shrunk images look soft.
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, width, height);
  return canvas;
}

// The last reason an encode failed, so a null result can be explained. A browser
// that cannot write a format hands back null with no detail at all; without this
// the interface can only say the image could not be decoded, which may be false.
let lastEncodeError = '';

function toBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(result => {
      if (result) { resolve(result); return; }
      lastEncodeError = 'the browser could not encode ' + type.split('/').pop() + ' at ' + Math.round((quality ?? 1) * 100) + '% quality';
      reject(new Error(lastEncodeError));
    }, type, quality);
  });
}

// Whether the browser can actually write a format. Chome writes WebP; Safari
// falls back to PNG silently, which would grow a photo, so the produced MIME
// type is compared with the requested one.
export async function encoderSupports(type) {
  if (typeof document === 'undefined' || !document.createElement) return true;
  const canvas = document.createElement('canvas');
  canvas.width = 2;
  canvas.height = 2;
  try {
    const blob = await toBlob(canvas, type, 0.8);
    return blob.type === type;
  } catch { return false; }
}

// The main image pass. `target` comes from shrink.js, `options.targetBytes` from
// the interface when the user asked for a specific size.
//
// Two strategies, because the formats behave differently:
//  * lossy (JPEG/WebP): the quality is walked down, then the scale, until the
//    result is small enough. A fresh canvas per attempt means no generation loss.
//  * lossless (PNG): quality has no meaning, so only the scale changes; if the
//    smallest sensible PNG is still bigger than the source, the source is kept and
//    the caller says so, instead of silently converting a screenshot to JPEG.
export async function shrinkImage(file, target, options = {}) {
  const onStatus = options.onStatus || (() => {});
  onStatus('Decoding the image…');
  let bitmap;
  try {
    bitmap = await decodeImage(file);
  } catch (error) {
    return { blob: null, reason: error?.message || 'this image could not be decoded' };
  }
  const width = bitmap.width || target.width;
  const height = bitmap.height || target.height;
  if (!width || !height) {
    // A bitmap that reports no size is closed, or was never decoded properly.
    // Re-encoding it would draw nothing and produce a valid, empty image.
    bitmap.close?.();
    return { blob: null, reason: 'the browser decoded this image without reporting its size, so it cannot be re-encoded safely' };
  }
  if (width * height > MAX_PIXELS) {
    bitmap.close?.();
    return { blob: null, reason: 'this image is too large to re-encode safely in a browser tab' };
  }

  const requested = options.mime || 'image/jpeg';
  let mime = requested;
  if (requested === 'image/jpeg' && !(await encoderSupports('image/jpeg'))) mime = 'image/webp';
  if (requested === 'image/webp' && !(await encoderSupports('image/webp'))) mime = 'image/jpeg';
  const lossless = mime === 'image/png';
  const flattenWhite = mime === 'image/jpeg';

  let quality = Number(target.quality) || 0.78;
  // The preset's floor is where quality stops for a *preset-shaped* result. When
  // the user names a size, the size wins: a 45 KB photograph cannot be made at
  // 90% quality, and pretending otherwise is what produced a 78 KB "45 KB" file.
  // A real floor remains, because below it the picture is not worth having.
  const presetFloor = Number(target.minQuality) || 0.55;
  let floor = presetFloor;
  // The floor is deliberately not lowered up front. Lowering it for every targeted
  // run made an ordinary 206 KB PNG take six lower-quality passes before the JPEG
  // fallback got its chance, and one of them won with a 17%-smaller PNG that the
  // caller had stopped expecting. The floor is lowered only once the scale has
  // nowhere left to go, further down.
  let scale = Number(target.scale) || 1;
  // A floor on the *short edge in pixels*, not on a fraction of the original. A
  // phone photo is 4000 px wide, and keeping a third of that is still 1300 px;
  // stopping there left a 45 KB target unreachable on a 1400 px image in a real
  // browser (it landed at 78 KB). Below this size a picture stops being usable,
  // which is the honest place to stop trying.
  const MIN_SHORT_EDGE = 240;
  const minScale = Math.min(1, MIN_SHORT_EDGE / Math.max(1, Math.min(width, height)));
  let best = null;
  let width2 = Math.max(1, Math.round(width * scale));
  let height2 = Math.max(1, Math.round(height * scale));

  // Eight passes: quality down to the floor, then resolution down to the
  // minimum, and one direct halving if a target is still missed.
  for (let attempt = 0; attempt < 10; attempt++) {
    onStatus('Re-encoding at ' + width2 + ' x ' + height2 +
      (lossless ? ' (lossless)' : ', quality ' + Math.round(quality * 100) + '%') + '…');
    const canvas = drawScaled(bitmap, width2, height2, flattenWhite);
    let blob = null;
    try {
      blob = await toBlob(canvas, mime, lossless ? undefined : quality);
    } catch (error) {
      // One refused encode is recoverable: a browser that will not write at this
      // size may well write the next one. The reason is kept for the report if
      // nothing succeeds, because "could not be decoded" would be a lie.
      lastEncodeError = error?.message || lastEncodeError;
    }
    if (blob && (!best || blob.size < best.blob.size)) best = { blob, quality, width: width2, height: height2, mime };
    if (!blob) {
      // No point walking quality downwards into the same refusal.
      if (scale > minScale + 0.01) {
        scale = Math.max(minScale, scale * 0.75);
        width2 = Math.max(1, Math.round(width * scale));
        height2 = Math.max(1, Math.round(height * scale));
        continue;
      }
      break;
    }
    const enough = !options.targetBytes || blob.size <= Number(options.targetBytes);
    if (downEnough(blob.size, file.size, options.targetBytes) && enough) break;
    // A lossy encode uses the quality range first; only then does it give up
    // resolution. A lossless one has nothing but resolution to give.
    if (!lossless && quality > floor + 0.02) quality = Math.max(floor, quality - 0.12);
    else if (scale > minScale + 0.01) {
      scale = Math.max(minScale, scale * 0.75);
      width2 = Math.max(1, Math.round(width * scale));
      height2 = Math.max(1, Math.round(height * scale));
    } else if (options.targetBytes && floor > 0.3) {
      // Out of resolution but not out of quality: the target is worth more than
      // the preset's floor, so let quality drop further and keep walking. This is
      // what a 45 KB request on a photo actually needs.
      floor = Math.max(0.3, floor - 0.15);
      quality = Math.max(floor, quality - 0.08);
    } else if (options.targetBytes && attempt < 9) {
      // At both floors with a target still missed, halve the pixels: the user asked
      // for a size, and a smaller picture is a better answer than an apology. The
      // 240 px short edge is the only hard stop.
      scale = scale * 0.5;
      width2 = Math.max(1, Math.round(width * scale));
      height2 = Math.max(1, Math.round(height * scale));
      if (Math.min(width2, height2) < MIN_SHORT_EDGE * 0.5) break;
    } else break;
  }
  bitmap.close?.();

  // The null check comes first: reaching for best.blob before it threw a
  // TypeError straight out of the shrinker whenever every encode failed, which is
  // the one case where a sentence matters most.
  if (!best) {
    bitmap.close?.();
    return { blob: null, reason: lastEncodeError || 'every attempt to re-encode this image failed' };
  }
  const actualMime = best.blob.type || mime;
  if (best.blob.size >= file.size * (1 - 0.01)) {
    return {
      blob: null,
      reason: lossless
        ? 'this PNG is already efficiently compressed, and shrinking it further would mean losing resolution it needs'
        : 're-encoding made no meaningful difference (the image is already efficiently compressed)'
    };
  }
  return {
    blob: best.blob,
    mime: actualMime,
    width: best.width,
    height: best.height,
    quality: best.quality,
    extension: actualMime === 'image/png' ? 'png' : actualMime === 'image/webp' ? 'webp' : 'jpg',
    reason: ''
  };
}

// Whether the walk can stop and keep what it has.
//
// With a target, meeting the target is the only success: "2% smaller than the
// original" is not what was asked for. Getting this wrong is what made the
// browser suite fail three times with the same 78,928 bytes — the first JPEG
// attempt was 63% smaller than the source, so the loop stopped after one pass
// and never walked down to the 45 KB it had been given.
export function downEnough(size, before, targetBytes) {
  if (targetBytes) return size <= Number(targetBytes);
  return size <= before * 0.98;
}

// ---- text ------------------------------------------------------------------

// Text is never rewritten. The only honest, loss-free way to make a text file
// smaller is to compress the same bytes, which is what the download becomes.
export async function shrinkText(file, options = {}) {
  const onStatus = options.onStatus || (() => {});
  onStatus('Compressing the text…');
  const result = await compressText(file);
  // A browser that refuses to produce a gzip blob still has a zip writer.
  if (!result.blob || !result.blob.size) return compressTextZip(file);
  return result;
}
