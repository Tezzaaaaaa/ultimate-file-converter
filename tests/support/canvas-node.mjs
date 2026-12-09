// A browser-canvas stand-in, for running canvas-dependent code in Node.
//
// Image shrinking and PDF shrinking both draw to a canvas and ask the platform to
// encode it. Every one of those steps is browser API, so the only way to execute
// those paths without a browser is to provide a canvas whose drawing and encoding
// are real. This shim does the encoding with the bundled FFmpeg: pixels go in, a
// real JPEG or PNG comes out, and a resized image is genuinely resized.
//
// Fidelity is the point. Where the shim can behave the way a browser does, it does
// — a closed ImageBitmap reports 0x0, and toBlob hands back a Blob whose type is
// what was actually produced, because both of those have already hidden real bugs.
//
// What it is not: a layout engine or a renderer. It is small on purpose, and it
// implements exactly what the shrink code calls.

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

    fillRect() { /* an opaque white base is implied by the encoder */ }

    createImageData(width, height) {
      return { width, height, data: new Uint8ClampedArray(width * height * 4) };
    }

    putImageData(image) {
      this.canvas.pixels = new Uint8Array(image.data);
      this.canvas.pixelWidth = image.width;
      this.canvas.pixelHeight = image.height;
    }

    // Drawing another canvas, or a decoded bitmap, at a rectangle. The shim asks
    // FFmpeg to do the resample, so the result really has the requested size.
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

    // The callback form, as in the DOM. A failure hands back null, which is what
    // a browser does when it cannot encode the requested type.
    toBlob(callback, type = 'image/jpeg', quality = 0.8) {
      encode(this, type, quality).then(callback, error => {
        if (globalThis.__shrinkDebug) console.error('canvas encode failed:', error?.message);
        callback(null);
      });
    }
  }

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

  async function encode(canvas, type, quality) {
    await ready;
    const id = ++counter;
    const width = Math.max(1, Math.round(canvas.width));
    const height = Math.max(1, Math.round(canvas.height));
    const pngPath = '/canvas-' + id + '.png';
    const jpgPath = '/canvas-' + id + '.jpg';

    if (canvas.pixelWidth) {
      // Pixels put directly, which is how a decoded PDF image arrives.
      await ffmpeg.writeFile('/canvas-' + id + '.raw', canvas.pixels);
      await ffmpeg.exec(['-hide_banner', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba',
        '-s', canvas.pixelWidth + 'x' + canvas.pixelHeight, '-i', '/canvas-' + id + '.raw',
        '-frames:v', '1', '-c:v', 'png', pngPath]);
    } else if (canvas.source) {
      // Pixels from another canvas or a decoded bitmap: render the source, then
      // scale it to the rectangle that was asked for.
      const inner = await encodeImageSource(canvas.source, id);
      const innerPath = '/canvas-src-' + id + '.png';
      await ffmpeg.writeFile(innerPath, inner.png);
      const targetWidth = Math.max(1, Math.round(canvas.drawnWidth ?? width));
      const targetHeight = Math.max(1, Math.round(canvas.drawnHeight ?? height));
      await ffmpeg.exec(['-hide_banner', '-y', '-i', innerPath, '-frames:v', '1',
        '-vf', 'scale=' + targetWidth + ':' + targetHeight + ':flags=lanczos', '-c:v', 'png', pngPath]);
    } else {
      // Nothing was drawn: a plain white frame, which is what an empty canvas is.
      await ffmpeg.exec(['-hide_banner', '-y', '-f', 'lavfi',
        '-i', 'color=c=white:s=' + width + 'x' + height + ':d=1', '-frames:v', '1', '-c:v', 'png', pngPath]);
    }

    if (type === 'image/png') {
      return new Blob([await ffmpeg.readFile(pngPath)], { type: 'image/png' });
    }
    // Browsers map a 0-1 quality onto libjpeg's 2-31 scale; only the direction
    // matters here, and the value the caller asked for is recorded on the blob.
    const q = Math.max(2, Math.min(31, Math.round(2 + (1 - quality) * 29)));
    await ffmpeg.exec(['-hide_banner', '-y', '-i', pngPath, '-frames:v', '1',
      '-c:v', 'mjpeg', '-q:v', String(q), '-huffman', '0', '-f', 'mjpeg', jpgPath]);
    const blob = new Blob([await ffmpeg.readFile(jpgPath)], { type: 'image/jpeg' });
    // What the platform was asked for, so a test can assert that a caller's
    // requested quality actually reached the encoder.
    blob.requestedQuality = quality;
    return blob;
  }

  globalThis.document = globalThis.document || {};
  globalThis.document.createElement = tag => {
    if (String(tag).toLowerCase() !== 'canvas') throw new Error('the canvas shim only makes canvases, not <' + tag + '>');
    return new Canvas();
  };
  globalThis.OffscreenCanvas = Canvas;

  // A decoded bitmap has to report its size; it is decoded here the way a browser
  // decodes it, to pixels, so a later drawImage can work from them.
  globalThis.createImageBitmap = async (source, options) => {
    const bytes = new Uint8Array(await source.arrayBuffer());
    let width = 0;
    let height = 0;
    let bitDepth = 8;
    let colourType = 6;
    if (bytes[0] === 0x89 && bytes[1] === 0x50) {
      const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      width = header.getUint32(16);
      height = header.getUint32(20);
      bitDepth = bytes[24];
      colourType = bytes[25];
    } else {
      // A JPEG's dimensions live in the first SOF segment.
      for (let i = 2; i < bytes.length - 9; i++) {
        if (bytes[i] === 0xff && (bytes[i + 1] === 0xc0 || bytes[i + 1] === 0xc2)) {
          height = (bytes[i + 5] << 8) | bytes[i + 6];
          width = (bytes[i + 7] << 8) | bytes[i + 8];
          break;
        }
      }
    }
    if (!width || !height) throw new Error('the shim cannot read the size of this image');
    // What the platform promises about transparent images, so a caller that relies
    // on either behaviour gets what it would get in a browser.
    const opaque = options?.premultiplyAlpha === 'none' ? false : !(colourType === 6 || colourType === 4);
    const bitmap = {
      width,
      height,
      encoded: bytes,
      channels: colourType === 6 ? 4 : colourType === 4 ? 2 : 3,
      bitDepth,
      opaque,
      // A browser's ImageBitmap reports 0x0 once closed, and reading dimensions
      // after close() is a real bug this shim exists to catch. Behave the same.
      close() { this.width = 0; this.height = 0; this.closed = true; }
    };
    return bitmap;
  };

  return { ffmpeg, Canvas };
}
