// Combine: any number of images -> one animated GIF, APNG, WebP, MP4 or WebM.
//
// Every input is first normalised to a PNG frame of the same size (so mixed
// formats and mixed dimensions just work), then FFmpeg stitches the frames with
// the concat demuxer, which carries a per-frame duration.
//
// Rendering a frame needs a canvas, so it is injected: the browser passes
// `renderFrameInBrowser` (combine-render.js) and the Node tests pass a stub.

import { loadEngine, resetEngine, withTimeout, fileSystemName, writeBytes, readBytes, removeFiles, logTail, clearLog } from '../shared/engine.js';

export const FORMATS = {
  gif:  { ext: 'gif',  mime: 'image/gif',  label: 'GIF',  alpha: true,  video: false },
  apng: { ext: 'png',  mime: 'image/apng', label: 'APNG', alpha: true,  video: false },
  webp: { ext: 'webp', mime: 'image/webp', label: 'WebP', alpha: true,  video: false },
  mp4:  { ext: 'mp4',  mime: 'video/mp4',  label: 'MP4',  alpha: false, video: true },
  webm: { ext: 'webm', mime: 'video/webm', label: 'WebM', alpha: false, video: true }
};

export const LIMITS = {
  maxFrames: 600,               // the engine holds every frame in memory
  maxPixelBudget: 900 * 1000 * 1000, // width * height * frames
  minSide: 16,
  maxSide: 2048
};

export const DEFAULTS = {
  format: 'gif',
  width: 0,            // 0 = size of the first image (capped)
  height: 0,
  fit: 'contain',      // contain | cover | stretch
  background: '#000000', // '#rrggbb' or 'transparent'
  frameMs: 500,
  fps: 25,
  loop: true
};

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const even = n => Math.max(2, Math.round(n / 2) * 2);

/* ------------------------------------------------------------- planning */

// Resolves the options and the output size. `firstSize` is the first image's
// natural size, used when width/height are left at 0 ("auto"). Pure.
export function planOutput(firstSize, input = {}) {
  const o = { ...DEFAULTS, ...input };
  const spec = FORMATS[o.format];
  if (!spec) throw new Error('Unknown output format: ' + o.format);
  if (!['contain', 'cover', 'stretch'].includes(o.fit)) throw new Error('Unknown fit: ' + o.fit);

  let width = Number(o.width) || 0;
  let height = Number(o.height) || 0;
  const aspect = firstSize.width / firstSize.height;
  if (!width && !height) {
    width = firstSize.width;
    height = firstSize.height;
    // Auto size is capped so a 48 MP photo does not become a 48 MP GIF.
    const cap = o.format === 'gif' ? 720 : 1280;
    const scale = Math.min(1, cap / Math.max(width, height));
    width *= scale;
    height *= scale;
  } else if (!height) {
    height = width / aspect;
  } else if (!width) {
    width = height * aspect;
  }
  width = clamp(Math.round(width), LIMITS.minSide, LIMITS.maxSide);
  height = clamp(Math.round(height), LIMITS.minSide, LIMITS.maxSide);
  if (spec.video) { width = even(width); height = even(height); } // H.264 / VP8 need even sides

  const transparent = o.background === 'transparent' && spec.alpha;
  const background = transparent ? 'transparent' : (/^#[0-9a-f]{6}$/i.test(o.background) ? o.background : '#000000');
  return {
    format: o.format, spec, width, height, fit: o.fit, background, transparent,
    frameMs: clamp(Math.round(Number(o.frameMs) || DEFAULTS.frameMs), 20, 60000),
    fps: clamp(Math.round(Number(o.fps) || DEFAULTS.fps), 1, 60),
    loop: o.loop !== false
  };
}

// Per-frame durations in ms. `durations` may be shorter than `count` (missing
// entries use `frameMs`). Pure.
export function frameDurations(count, frameMs, durations = []) {
  return Array.from({ length: count }, (_, i) => clamp(Math.round(Number(durations[i]) || frameMs), 20, 600000));
}

export function checkBudget(count, width, height) {
  if (count < 1) throw new Error('Add at least one image.');
  if (count > LIMITS.maxFrames) throw new Error('Too many images: the limit is ' + LIMITS.maxFrames + ' per animation.');
  if (count * width * height > LIMITS.maxPixelBudget) {
    throw new Error('This is too large to build in the browser (' + count + ' frames at ' + width + '×' + height + '). Lower the size or use fewer images.');
  }
}

// FFmpeg concat-demuxer list. The demuxer ignores the last entry's duration, so
// the last file is listed twice. Pure.
export function buildConcatList(frameNames, durationsMs) {
  const lines = [];
  frameNames.forEach((name, i) => {
    lines.push("file '" + name + "'", 'duration ' + (durationsMs[i] / 1000).toFixed(3));
  });
  lines.push("file '" + frameNames[frameNames.length - 1] + "'");
  return lines.join('\n') + '\n';
}

// FFmpeg arguments for one output. Pure, so it is unit-tested without an engine.
export function buildArgs(plan, list, output, count) {
  // The list repeats the last file (a concat-demuxer quirk), which would add a
  // duplicate frame: cap the output, then fix the last delay with setLastDelay().
  const input = ['-f', 'concat', '-safe', '0', '-i', list, ...(count ? ['-frames:v', String(count)] : [])];
  switch (plan.format) {
    case 'gif':
      return [...input,
        '-vf', 'split[a][b];[a]palettegen=stats_mode=single[p];[b][p]paletteuse=new=1',
        '-vsync', 'vfr', '-loop', plan.loop ? '0' : '-1', output];
    case 'apng':
      return [...input, '-vsync', 'vfr', '-plays', plan.loop ? '0' : '1', '-f', 'apng', output];
    case 'webp':
      return [...input, '-vsync', 'vfr', '-c:v', 'libwebp_anim', '-lossless', '0', '-quality', '80',
        '-loop', plan.loop ? '0' : '1', output];
    case 'mp4':
      return [...input, '-vf', 'fps=' + plan.fps + ',format=yuv420p', '-c:v', 'libx264', '-preset', 'veryfast',
        '-crf', '23', '-movflags', '+faststart', '-an', output];
    case 'webm':
      // VP8: VP9 can hang in the single-thread WebAssembly build.
      return [...input, '-vf', 'fps=' + plan.fps + ',format=yuv420p', '-c:v', 'libvpx', '-crf', '10',
        '-b:v', '2M', '-auto-alt-ref', '0', '-an', output];
    default:
      throw new Error('Unknown output format: ' + plan.format);
  }
}


/* -------------------------------------------------- last-frame delay fix */

// FFmpeg cannot be told how long the final frame lasts through the concat
// demuxer, so the delay is written into the finished file. Pure on bytes.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
const crc32 = (bytes, from, to) => {
  let c = 0xffffffff;
  for (let i = from; i < to; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

export function setLastDelay(input, format, ms) {
  const bytes = new Uint8Array(input);
  const view = new DataView(bytes.buffer);
  if (format === 'gif') {
    // Graphic Control Extension: 21 F9 04 <flags> <delay lo hi> ...
    let at = -1;
    for (let i = 13; i < bytes.length - 7; i++) if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9 && bytes[i + 2] === 4) at = i;
    if (at >= 0) view.setUint16(at + 4, clamp(Math.round(ms / 10), 2, 65535), true);
  } else if (format === 'apng') {
    let last = -1;
    for (let i = 8; i + 12 <= bytes.length;) {
      const len = view.getUint32(i);
      if (String.fromCharCode(...bytes.subarray(i + 4, i + 8)) === 'fcTL') last = i;
      i += 12 + len;
    }
    if (last >= 0) {
      view.setUint16(last + 8 + 20, clamp(ms, 1, 65535), false); // delay_num
      view.setUint16(last + 8 + 22, 1000, false);                // delay_den
      view.setUint32(last + 8 + 26, crc32(bytes, last + 4, last + 8 + 26), false);
    }
  } else if (format === 'webp') {
    let last = -1;
    for (let i = 12; i + 8 <= bytes.length;) {
      const len = view.getUint32(i + 4, true);
      if (String.fromCharCode(...bytes.subarray(i, i + 4)) === 'ANMF') last = i;
      i += 8 + len + (len & 1);
    }
    if (last >= 0) {
      const v = clamp(ms, 1, 0xffffff);
      bytes[last + 8 + 12] = v & 255; bytes[last + 8 + 13] = (v >> 8) & 255; bytes[last + 8 + 14] = (v >> 16) & 255;
    }
  }
  return bytes;
}

export function outputName(firstName, format) {
  const base = String(firstName || 'animation').replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N} ._-]/gu, '').trim() || 'animation';
  return base + '-combined.' + FORMATS[format].ext;
}

/* --------------------------------------------------------------- the job */

/**
 * @param {Array<{file: Blob & {name?: string}, ms?: number}>} items  in order
 * @param {object} options          see DEFAULTS
 * @param {object} deps
 * @param {(file, plan) => Promise<Uint8Array>} deps.renderFrame  PNG bytes at plan size
 * @param {(file) => Promise<{width:number,height:number}>} deps.measure  natural size of the first image
 * @param {(p:{stage:string, done:number, total:number}) => void} [deps.onProgress]
 * @param {object} [deps.ffmpeg]   an engine, instead of the shared one
 */
export async function combineImages(items, options = {}, deps = {}) {
  const { renderFrame, measure, onProgress = () => {}, ffmpeg: given } = deps;
  if (!renderFrame || !measure) throw new Error('combineImages needs renderFrame and measure.');
  if (!items.length) throw new Error('Add at least one image.');

  const plan = planOutput(await measure(items[0].file), options);
  checkBudget(items.length, plan.width, plan.height);
  const durations = frameDurations(items.length, plan.frameMs, items.map(item => item.ms));

  const ffmpeg = given || await loadEngine();
  const stamp = fileSystemName('combine', 'combine');
  const names = items.map((_, i) => stamp + '-f' + String(i).padStart(5, '0') + '.png');
  const list = stamp + '-list.txt';
  const output = stamp + '-out.' + plan.spec.ext;
  const written = [];

  try {
    for (let i = 0; i < items.length; i++) {
      onProgress({ stage: 'Preparing images', done: i, total: items.length });
      const png = await renderFrame(items[i].file, plan);
      await writeBytes(ffmpeg, names[i], png);
      written.push(names[i]);
    }
    await writeBytes(ffmpeg, list, new TextEncoder().encode(buildConcatList(names, durations)));
    written.push(list);

    onProgress({ stage: 'Encoding ' + plan.spec.label, done: items.length, total: items.length });
    clearLog();
    let code;
    try {
      code = await withTimeout(ffmpeg.exec(buildArgs(plan, list, output, items.length)), 20 * 60 * 1000, 'the conversion engine timed out');
    } catch (error) {
      if (!given) resetEngine();
      throw new Error((error?.message || 'the conversion engine stopped') + (logTail.length ? ' (' + logTail[logTail.length - 1] + ')' : ''));
    }
    written.push(output);
    if (code !== 0) throw new Error('The ' + plan.spec.label + ' could not be built' + (logTail.length ? ' (' + logTail[logTail.length - 1] + ')' : '') + '.');
    const bytes = setLastDelay(await readBytes(ffmpeg, output), plan.format, durations[durations.length - 1]);
    if (!bytes.length) throw new Error('The ' + plan.spec.label + ' came out empty.');
    onProgress({ stage: 'Done', done: items.length, total: items.length });
    return {
      bytes, mime: plan.spec.mime, name: outputName(items[0].file.name, plan.format),
      width: plan.width, height: plan.height, frames: items.length,
      durationMs: durations.reduce((a, b) => a + b, 0), format: plan.format
    };
  } finally {
    await removeFiles(ffmpeg, written);
  }
}
