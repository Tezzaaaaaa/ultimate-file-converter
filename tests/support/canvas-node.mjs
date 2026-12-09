// A browser-canvas stand-in, for running canvas-dependent code in Node.
//
// The PDF shrinker decodes page images, brushes them onto a canvas, then asks
// the canvas to re-encode. Every one of those steps is browser API, so the only
// way to execute the pipeline without a browser is to provide a canvas whose
// drawing and encoding are real. This shim does the encoding with the bundled
// FFmpeg: pixels go in, a real JPEG or PNG comes out, and the resized image is
// genuinely resized.
//
// It is deliberately small: `createElement('canvas')`, `getContext('2d')` with
// fillRect/drawImage/createImageData/putImageData, and the callback form of
// toBlob. Only what the shrink code calls.

import { FFmpeg } from './ffmpeg-node.mjs';

export function installCanvasShim() {
  const ffmpeg = new FFmpeg();
  const ready = ffmpeg.load();
  let counter = 0;

  class Context2D {
    constructor(canvas) {
      this.canvas = canvas;
      this.fillStyle = '#ffffff';
      this.imageSmoothingEnabled = false;
      this.imageSmoothingQuality = 'low';
    }

    fillRect() { /* opaque white base is implied by the encoder */ }

    createImageData(width, height) {
      return { width, height, data: new Uint8ClampedArray(width * height * 4) };
    }

    putImageData(image) {
      this.canvas.pixels = new Uint8Array(image.data);
      this.canvas.pixelWidth = image.width;
      this.canvas.pixelHeight = image.height;
    }

    // Drawing another canvas, or a decoded bitmap, at a given rectangle. The
    // shim asks FFmpeg to do the resample, so the result really has the
    // requested dimensions. `dw`/`dh` are optional (a plain copy keeps the
    // source size).
    drawImage(source, dx = 0, dy = 0, dw = null, dh = null) {
      this.canvas.source = source;
      this.canvas.drawnWidth = dw ?? source.width;
      this.canvas.drawnHeight = dh ?? source.height;
    }
  }

  class Canvas {
    constructor(width = 1, height = 1) {
      this.width = width;
      this.height = height;
      this.context = new Context2D(this);
    }

    getContext() { return this.context; }

    toBlob(callback, type = 'image/jpeg', quality = 0.8) {
      encode(this, type, quality).then(callback, error => {
        if (globalThis.__shrinkDebug) console.error('canvas encode failed:', error?.message);
        callback(null);
      });
    }
  }

  async function encode(canvas, type, quality) {
    await ready;
    const id = ++counter;
    const width = Math.max(1, Math.round(canvas.width));
    const height = Math.max(1, Math.round(canvas.height));
    const pngPath = '/canvas-' + id + '.png';
    const jpgPath = '/canvas-' + id + '.jpg';
    const rawPath = '/canvas-' + id + '.raw';

    let sourcePath = null;
    if (canvas.pixelWidth) {
      // Pixels that were put directly (a decoded PDF image, for example).
      await ffmpeg.writeFile(rawPath, canvas.pixels);
      sourcePath = rawPath;
      await ffmpeg.exec(['-hide_banner', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba',
        '-s', canvas.pixelWidth + 'x' + canvas.pixelHeight, '-i', rawPath,
        '-frames:v', '1', '-c:v', 'png', pngPath]);
    } else if (canvas.source) {
      // Pixels from another canvas or a decoded bitmap: render the source first,
      // then scale it to the rectangle that was asked for.
      const inner = await encodeImageSource(canvas.source, id);
      const innerPath = '/canvas-src-' + id + '.png';
      await ffmpeg.writeFile(innerPath, inner.png);
      sourcePath = innerPath;
      const targetWidth = Math.max(1, Math.round(canvas.drawnWidth ?? width));
      const targetHeight = Math.max(1, Math.round(canvas.drawnHeight ?? height));
      await ffmpeg.exec(['-hide_banner', '-y', '-i', innerPath, '-frames:v', '1',
        '-vf', 'scale=' + targetWidth + ':' + targetHeight + ':flags=lanczos', '-c:v', 'png', pngPath]);
    } else {
      // Nothing was drawn: a plain white frame, which is what an empty canvas is.
      await ffmpeg.exec(['-hide_banner', '-y', '-f', 'lavfi', '-i', 'color=c=white:s=' + width + 'x' + height + ':d=1',
        '-frames:v', '1', '-c:v', 'png', pngPath]);
    }

    if (type === 'image/png') {
      const bytes = await ffmpeg.readFile(pngPath);
      return new Blob([bytes], { type: 'image/png' });
    }
    // Browsers map a 0–1 quality onto libjpeg's 2–31 scale; the mapping only has
    // to be monotonic for the test to mean anything.
    const q = Math.max(2, Math.min(31, Math.round(2 + (1 - quality) * 29)));
    await ffmpeg.exec(['-hide_banner', '-y', '-i', pngPath, '-frames:v', '1',
      '-c:v', 'mjpeg', '-q:v', String(q), '-huffman', '0', '-f', 'mjpeg', jpgPath]);
    const bytes = await ffmpeg.readFile(jpgPath);
    return new Blob([bytes], { type: 'image/jpeg' });
  }

  // A decoded bitmap from createImageBitmap carries its original encoded bytes
  // in this shim, so a later canvas can draw from them.
  async function encodeImageSource(source, id) {
    if (source && source.encoded) {
      const path = '/canvas-enc-' + id + '.bin';
      await ffmpeg.writeFile(path, source.encoded);
      const png = '/canvas-enc-' + id + '.png';
      await ffmpeg.exec(['-hide_banner', '-y', '-i', path, '-frames:v', '1', '-c:v', 'png', png]);
      return { png: await ffmpeg.readFile(png) };
    }
    if (source instanceof Canvas) {
      const blob = await encode(source, 'image/png', 1);
      return { png: new Uint8Array(await blob.arrayBuffer()) };
    }
    throw new Error('the canvas shim cannot draw this source');
  }

  globalThis.document = globalThis.document || {};
  globalThis.document.createElement = tag => {
    if (String(tag).toLowerCase() !== 'canvas') throw new Error('the canvas shim only makes canvases, not <' + tag + '>');
    return new Canvas();
  };
  globalThis.OffscreenCanvas = Canvas;

  // createImageBitmap only has to report the size of an encoded image; it is
  // used to learn the dimensions before drawing.
  globalThis.createImageBitmap = async (blob, options) => {
    const bytes = new Uint8Array(await blob.arrayBuffer ? await blob.arrayBuffer() : blob);
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let width = 0;
    let height = 0;
    if (bytes[0] === 0x89 && bytes[1] === 0x50) {
      width = header.getUint32(16);
      height = header.getUint32(20);
    } else {
      // A JPEG's dimensions live in the first SOF segment.
      for (let i = 2; i < bytes.length - 9; i++) {
        if (bytes[i] === 0xff && (bytes[i + 1] === 0xc0 || bytes[i + 1] === 0xc2)) {
          width = (bytes[i + 7] << 8) | bytes[i + 8];
          height = (bytes[i + 5] << 8) | bytes[i + 6];
          break;
        }
      }
    }
    if (!width || !height) throw new Error('the shim cannot read the size of this image');
    // createImageBitmap(blob, { resizeWidth }) is how the shrink code asks for a
    // smaller decode.
    const resizeWidth = options?.resizeWidth;
    const scale = resizeWidth ? resizeWidth / width : 1;
    const bitmap = {
      width: Math.round(width * scale),
      height: Math.round(height * scale),
      encoded: bytes,
      // A browser's ImageBitmap reports 0x0 once closed, and reading it after
      // close is a real bug that Node's usual stand-ins hide. Behave the same.
      close() { this.width = 0; this.height = 0; this.closed = true; }
    };
    return bitmap;
  };

  return { ffmpeg, Canvas };
}
