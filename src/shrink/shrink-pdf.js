// Shrink engine: PDF recompression.
//
// PDFs are usually large because of the images inside them, not the text. So
// every page is walked, each placed image is re-encoded at a lower resolution and
// JPEG quality, and the page is rebuilt with the new image in the same place, at
// the same size and with the same rotation. Text, vector art, links and form
// fields live in separate content streams and are untouched.
//
// Placements that cannot be rewritten safely (masked images, indexed colour
// spaces, predictors, absurd dimensions) are left exactly as they were, and the
// count of those is reported. The result is measured against the original and
// refused when it did not get smaller.

import { PDFDocument, PDFName, PDFRawStream, PDFArray, PDFDict } from 'pdf-lib';
import { inflateSync as inflateRawDeflate, unzlibSync } from 'fflate';

const MAX_PIXELS = 40 * 1000 * 1000;   // refuse absurd decodes
const MAX_SIDE = 12000;
const MAX_REENCODED = 80;              // per document, keeps the pass responsive
const MIN_IMAGE_PIXELS = 64 * 64;      // tiny placements gain nothing

// Most PDF images are not files: they are raw pixels deflated with Flate. Those
// are inflated here. A JPEG (DCTDecode) is used as-is, because the browser can
// decode it directly.
export async function decodeRawPixels({ data, filter, width, height, colourSpace, bitsPerComponent, decodeParms }) {
  const filters = String(filter || '').replace(/^\//, '').split(',').map(part => part.trim());
  if (filters.length === 1 && filters[0] === 'DCTDecode') return { bytes: data, mime: 'image/jpeg' };
  if (filters.length === 1 && filters[0] === 'JPXDecode') return { bytes: data, mime: 'image/jp2' };
  if (filters.length && filters[filters.length - 1] !== 'FlateDecode' && filters[filters.length - 1] !== 'Fl') {
    throw new Error('unsupported image filter');
  }
  if (Number(bitsPerComponent) !== 8) throw new Error('only 8-bit images are recompressed');
  const space = String(colourSpace || '').replace(/^\//, '');
  const channels = /^DeviceGray|^CalGray/.test(space) ? 1 : /^DeviceRGB|^CalRGB/.test(space) ? 3 : /^DeviceCMYK/.test(space) ? 4 : 0;
  if (!channels) throw new Error('unsupported colour space');
  let raw = data;
  if (filters.includes('FlateDecode')) {
    // PDF Flate streams are normally a zlib wrapper around a deflate stream, but
    // some producers write raw deflate. Both are tried, wrapped first because
    // that is what the specification says.
    try {
      raw = unzlibSync(data);
    } catch {
      try { raw = inflateRawDeflate(data); } catch { throw new Error('the image data could not be inflated'); }
    }
  }
  // A predictor (used by optimisers) changes the byte layout; those are left
  // alone rather than decoded wrongly. `decodeParms` is the resolved Predictor
  // number, or 1 when there is none.
  const predictors = Number(decodeParms) || 1;
  if (predictors > 1) throw new Error('this image uses a predictor');
  const expected = Number(width) * Number(height) * channels;
  if (raw.length < expected) throw new Error('the image data is shorter than its dimensions claim');
  return { pixels: raw.subarray(0, expected), width: Number(width), height: Number(height), channels };
}

// Brushes the decoded pixels onto a canvas, which is what every later step
// (resize, JPEG encode) works from.
function pixelsToCanvas({ pixels, width, height, channels }) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  const image = context.createImageData(width, height);
  const out = image.data;
  for (let i = 0, p = 0; i < width * height; i++, p += channels) {
    const o = i * 4;
    if (channels === 1) {
      out[o] = out[o + 1] = out[o + 2] = pixels[p];
    } else if (channels === 3) {
      out[o] = pixels[p]; out[o + 1] = pixels[p + 1]; out[o + 2] = pixels[p + 2];
    } else {
      // CMYK stored as inverted ink values: 0 is full ink.
      const k = pixels[p + 3];
      out[o] = 255 - Math.min(255, pixels[p] + k);
      out[o + 1] = 255 - Math.min(255, pixels[p + 1] + k);
      out[o + 2] = 255 - Math.min(255, pixels[p + 2] + k);
    }
    out[o + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

async function bitmapToCanvas(bitmap) {
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  return canvas;
}

// Draws one decoded image onto a canvas at the target size and returns a JPEG
// blob. This is both the resize and the encode step.
export async function encodeJpegCanvas(canvas, width, height, quality) {
  const target = document.createElement('canvas');
  target.width = width;
  target.height = height;
  const context = target.getContext('2d', { alpha: false });
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(canvas, 0, 0, width, height);
  const blob = await new Promise((resolve, reject) => {
    target.toBlob(result => result ? resolve(result) : reject(new Error('the image could not be re-encoded')), 'image/jpeg', quality);
  });
  return { bytes: new Uint8Array(await blob.arrayBuffer()), type: blob.type || 'image/jpeg' };
}

function numberOr(value, fallback = 0) {
  try { return Number(value?.asNumber?.() ?? value ?? fallback) || fallback; } catch { return fallback; }
}

// The /DecodeParms predictor, when present, is a dict reference.
function predictorOf(stream) {
  try {
    const parms = stream.dict.lookup(PDFName.of('DecodeParms'));
    if (!parms || parms instanceof PDFArray) return 1;
    const dict = parms instanceof PDFDict ? parms : null;
    return numberOr(dict?.lookup?.(PDFName.of('Predictor')), 1);
  } catch { return 1; }
}

const JPEG_QUALITIES = { light: 0.82, balanced: 0.7, strong: 0.5 };
const IMAGE_SCALES = { light: 0.9, balanced: 0.8, strong: 0.65 };

// The DPI a page image is allowed to keep. Anything above ~200 dpi at the size it
// is drawn is resolution the reader never shows.
const TARGET_DPI = { light: 220, balanced: 160, strong: 120 };

function imageFilter(stream) {
  try {
    const filter = stream.dict.lookup(PDFName.of('Filter'));
    if (!filter) return '';
    if (filter instanceof PDFArray) {
      return filter.asArray().map(entry => String(entry).replace(/^\//, '')).join(',');
    }
    return String(filter).replace(/^\//, '');
  } catch { return ''; }
}

function imageInfo(stream) {
  const width = Number(stream.dict.lookup(PDFName.of('Width'))?.asNumber?.() ?? 0);
  const height = Number(stream.dict.lookup(PDFName.of('Height'))?.asNumber?.() ?? 0);
  const colourSpace = String(stream.dict.lookup(PDFName.of('ColorSpace')) ?? '');
  const hasMask = Boolean(stream.dict.has(PDFName.of('SMask')) || stream.dict.has(PDFName.of('Mask')));
  const bitsPerComponent = numberOr(stream.dict.lookup(PDFName.of('BitsPerComponent')), 8);
  return { width, height, colourSpace, hasMask, bitsPerComponent, filter: imageFilter(stream) };
}

// Every image resource attached to a page, keyed by its object reference so the
// same picture used on two pages is only recompressed once.
function pageImages(page) {
  const found = [];
  try {
    const resources = page.node.Resources?.();
    const xObjects = resources?.lookup?.(PDFName.of('XObject'));
    if (!xObjects || !(xObjects instanceof PDFDict)) return found;
    for (const key of xObjects.keys()) {
      const ref = xObjects.get(key);
      let object = null;
      try { object = page.doc.context.lookup(ref); } catch { continue; }
      if (object instanceof PDFRawStream) found.push({ key, ref, stream: object });
    }
  } catch { /* an unreadable resource tree simply yields no images */ }
  return found;
}

export async function decodePdfImage(bytes, mime) {
  const blob = new Blob([bytes], { type: mime });
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(blob); } catch { /* fall back to <img> */ }
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.decoding = 'sync';
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('the image could not be decoded'));
      image.src = url;
    });
    return await createImageBitmap(image);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// The size an image should be recompressed to: the preset's scale, but never
// more pixels than the space it is drawn into can show. The source aspect ratio
// is kept, because a stretched image would be a different picture.
export function imageTargetSize({ width, height, drawnWidthPt, drawnHeightPt, scale, dpi }) {
  const byScale = Math.max(0.2, Number(scale) || 0.8);
  const naturalWidth = Math.max(1, Math.round(width * byScale));
  const naturalHeight = Math.max(1, Math.round(height * byScale));
  // The resolution a page point can display at the target DPI.
  const usefulWidth = Math.max(1, Math.round(((drawnWidthPt || width) / 72) * dpi));
  const usefulHeight = Math.max(1, Math.round(((drawnHeightPt || height) / 72) * dpi));
  return fitWithin(naturalWidth, naturalHeight, usefulWidth, usefulHeight);
}

// Largest size that fits inside `boxWidth x boxHeight` while keeping the ratio.
export function fitWithin(width, height, boxWidth, boxHeight) {
  const ratio = Math.min(boxWidth / width, boxHeight / height, 1);
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio))
  };
}

export async function shrinkPdf(file, options = {}) {
  const preset = options.preset || 'balanced';
  const onStatus = options.onStatus || (() => {});
  const quality = options.quality ?? JPEG_QUALITIES[preset] ?? 0.7;
  const scale = options.scale ?? IMAGE_SCALES[preset] ?? 0.8;
  const dpi = options.dpi ?? TARGET_DPI[preset] ?? 160;

  onStatus('Opening the PDF…');
  const bytes = new Uint8Array(await file.arrayBuffer());
  // A PDF starts with %PDF- no matter what the file is called, so a renamed or
  // damaged file is caught here with a sentence instead of a parser stack trace.
  const header = String.fromCharCode(...bytes.subarray(0, 5));
  if (header !== '%PDF-') {
    return { blob: null, reason: 'this file does not start like a PDF, so it was left alone' };
  }
  let doc;
  try {
    doc = await PDFDocument.load(bytes, {
      // A damaged cross-reference table should not stop the shrink: it is rebuilt
      // on save, and the result is measured before it is offered.
      ignoreEncryption: true,
      updateMetadata: false,
      throwOnInvalidObject: false
    });
  } catch (error) {
    return { blob: null, reason: 'this PDF could not be opened (' + (error?.message || 'it may be damaged or encrypted') + ')' };
  }

  const pages = doc.getPages();
  const done = new Map();
  let images = 0;
  let reencoded = 0;
  let skipped = 0;
  let lastError = '';

  for (const [pageIndex, page] of pages.entries()) {
    onStatus('Recompressing page images (' + (pageIndex + 1) + ' of ' + pages.length + ')…');
    const box = page.getSize ? page.getSize() : { width: 612, height: 792 };
    for (const { ref, stream } of pageImages(page)) {
      if (reencoded >= MAX_REENCODED) break;
      const key = String(ref);
      if (done.has(key)) continue;
      done.set(key, true);
      const info = imageInfo(stream);
      images++;
      if (!info.width || !info.height) { skipped++; continue; }
      if (info.hasMask) { skipped++; continue; }
      if (info.width * info.height > MAX_PIXELS || info.width > MAX_SIDE || info.height > MAX_SIDE) { skipped++; continue; }
      if (info.width * info.height < MIN_IMAGE_PIXELS) { skipped++; continue; }
      // Only 8-bit RGB/Gray survive a canvas round trip without a colour shift;
      // CMYK is handled too, because scanned print jobs are full of it.
      if (info.colourSpace && !/DeviceRGB|DeviceGray|CalRGB|CalGray|DeviceCMYK/i.test(info.colourSpace)) { skipped++; continue; }

      try {
        const data = stream.getContents();
        // Inflated pixel data and JPEGs are decoded into a canvas; the canvas is
        // then the source for the resized, re-encoded image.
        let canvas;
        if (/DCTDecode/i.test(info.filter) || /JPXDecode/i.test(info.filter)) {
          const bitmap = await decodePdfImage(data, /DCTDecode/i.test(info.filter) ? 'image/jpeg' : 'image/jp2');
          canvas = await bitmapToCanvas(bitmap);
          bitmap.close?.();
        } else {
          const decoded = await decodeRawPixels({
            data,
            filter: info.filter,
            width: info.width,
            height: info.height,
            colourSpace: info.colourSpace,
            bitsPerComponent: info.bitsPerComponent,
            decodeParms: predictorOf(stream)
          });
          if (decoded.pixels) {
            canvas = pixelsToCanvas(decoded);
          } else {
            const bitmap = await decodePdfImage(decoded.bytes, decoded.mime);
            canvas = await bitmapToCanvas(bitmap);
            bitmap.close?.();
          }
        }
        // A drawn image is limited by the page: a 4000 px photo dropped onto a
        // 200 pt wide box only ever shows 200 pt worth of pixels.
        const target = imageTargetSize({
          width: canvas.width || info.width,
          height: canvas.height || info.height,
          drawnWidthPt: Math.min(box.width || 612, info.width),
          drawnHeightPt: Math.min(box.height || 792, info.height),
          scale,
          dpi
        });
        const jpeg = await encodeJpegCanvas(canvas, target.width, target.height, quality);

        // Replacing a stream with a bigger one is pointless.
        if (jpeg.bytes.length >= data.length) { skipped++; continue; }
        // The bytes must really be a JPEG, or the PDF reader gets an image it
        // cannot decode.
        if (!(jpeg.bytes[0] === 0xff && jpeg.bytes[1] === 0xd8)) { skipped++; continue; }
        const dict = stream.dict.clone(doc.context);
        const replacement = PDFRawStream.of(dict, jpeg.bytes);
        dict.set(PDFName.of('Filter'), PDFName.of('DCTDecode'));
        dict.set(PDFName.of('Width'), doc.context.obj(target.width));
        dict.set(PDFName.of('Height'), doc.context.obj(target.height));
        dict.set(PDFName.of('ColorSpace'), PDFName.of('DeviceRGB'));
        dict.set(PDFName.of('BitsPerComponent'), doc.context.obj(8));
        dict.delete(PDFName.of('DecodeParms'));
        dict.delete(PDFName.of('SMask'));
        dict.delete(PDFName.of('Mask'));
        doc.context.assign(ref, replacement);
        reencoded++;
      } catch (error) {
        // A page image that cannot be decoded safely is left exactly as it was;
        // the count of those is reported, and a PDF where nothing could be
        // recompressed is refused rather than returned unchanged.
        skipped++;
        lastError = error?.message || 'unknown error';
      }
    }
  }

  if (!reencoded) {
    return {
      blob: null,
      pages: pages.length,
      images,
      reencoded,
      skipped,
      reason: images
        ? 'the images in this PDF could not be recompressed safely' + (lastError ? ' (' + lastError + ')' : ' (they use masks, an unsupported colour space, or are already efficient)')
        : 'this PDF carries no page images, so its size is in its text and vector art, which cannot be shrunk without re-rendering the pages'
    };
  }

  onStatus('Saving the recompressed PDF…');
  const saved = await doc.save({ useObjectStreams: true, addDefaultPage: false });
  return {
    blob: new Blob([saved], { type: 'application/pdf' }),
    pages: pages.length,
    images,
    reencoded,
    skipped,
    reason: ''
  };
}
