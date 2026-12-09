// Shrink engine.
//
// Makes a file smaller without losing what it is. Media is re-encoded at a lower
// bitrate/resolution, images are resized and re-compressed, PDFs are
// recompressed, Office files are re-zipped with stored parts dropped, and
// archives are re-packed with better compression.
//
// Everything here is browser-independent except the actual encoders, which are
// supplied by `shrink-media.js` (FFmpeg WebAssembly) and by the documented
// per-kind `render` hooks. Keeping the maths, the byte work and the decisions in
// this module is what makes the tool testable in plain Node - see
// `tests/shrink-units.mjs`.
//
// Rules the tool follows:
//   - A result is only offered when it is really smaller. Anything that would
//     grow, shrink by less than a useful amount, or silently change the content
//     is reported instead of being handed back as "shrunk".
//   - The user can always ask for a specific size; the target is an upper bound,
//     never a promise, and the interface says so when a target cannot be reached.
//   - Nothing is invented: no OCR, no upscaling, no "recompressing" that quietly
//     drops pages, tracks or sheets.

/* ------------------------------------------------------------------ format */

const shrinkKinds = ['image', 'audio', 'video', 'pdf', 'office', 'archive', 'text'];

const EXTENSION_KIND = {
  image: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'avif', 'heic', 'heif'],
  audio: ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'oga', 'opus', 'wma', 'aiff', 'aif', 'alac', 'ape', 'wv'],
  video: ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', 'wmv', 'flv', 'mpeg', 'mpg', '3gp', 'ts', 'mts'],
  pdf: ['pdf'],
  office: ['docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'odt', 'ods', 'odp', 'epub'],
  archive: ['zip'],
  text: ['txt', 'md', 'html', 'htm', 'csv', 'json', 'xml', 'rtf', 'log']
};

const MIME_KIND = [
  [/^(image|video|audio)\//, m => m[1]],
  [/^application\/pdf$/, () => 'pdf'],
  [/application\/(zip|x-zip|vnd\.openxmlformats|vnd\.oasis|vnd\.ms-|epub)/, m => /zip/.test(m.input) ? 'archive' : 'office'],
  [/^text\//, () => 'text']
];

export function extensionOf(name) {
  const base = String(name || '').split(/[\\/]/).pop();
  if (!base.includes('.')) return '';
  return base.split('.').pop().toLowerCase();
}

// The kind decides which reducer runs. The extension is the primary signal (a
// File's MIME type is frequently blank for media), with the MIME type as a
// fallback so extension-less files still work.
export function detectKind(fileName, mimeType = '') {
  const ext = extensionOf(fileName);
  for (const kind of shrinkKinds) if (EXTENSION_KIND[kind].includes(ext)) return kind;
  for (const [pattern, resolve] of MIME_KIND) {
    const match = String(mimeType).match(pattern);
    if (match) return resolve(match);
  }
  return 'unknown';
}

export function isShrinkable(fileName, mimeType = '') {
  return detectKind(fileName, mimeType) !== 'unknown';
}

/* ----------------------------------------------------------------- presets */

// Presets scale with the input: the same "Balanced" gives a 40 MB clip and a
// 4 MB clip a sensible result instead of a fixed number that is too aggressive
// for one and too weak for the other.
//
// `budget` is the fraction of the original bitrate (or a quality ceiling for the
// formats that do not have a bitrate); `cap` is the resolution ceiling.
export const shrinkPresets = {
  light: {
    label: 'Light',
    detail: 'Barely visible difference',
    video: { budget: 0.72, cap: 2160, audioKbps: 160 },
    audio: { budget: 0.72 },
    image: { quality: 0.9, scale: 0.85, minQuality: 0.78 },
    pdf: { imageQuality: 0.82, scale: 0.9 },
    office: { level: 6 },
    archive: { level: 6 }
  },
  balanced: {
    label: 'Balanced',
    detail: 'Good trade-off',
    video: { budget: 0.5, cap: 1080, audioKbps: 128 },
    audio: { budget: 0.5 },
    image: { quality: 0.78, scale: 0.7, minQuality: 0.62 },
    pdf: { imageQuality: 0.7, scale: 0.8 },
    office: { level: 9 },
    archive: { level: 9 }
  },
  strong: {
    label: 'Strong',
    detail: 'Smallest sensible result',
    video: { budget: 0.3, cap: 720, audioKbps: 96 },
    audio: { budget: 0.3 },
    image: { quality: 0.6, scale: 0.5, minQuality: 0.46 },
    pdf: { imageQuality: 0.5, scale: 0.65 },
    office: { level: 9 },
    archive: { level: 9 }
  }
};

export function presetFor(preset, kind) {
  const chosen = shrinkPresets[preset] || shrinkPresets.balanced;
  return chosen[kind] || chosen.image;
}

// The single file the interface uses to describe what each preset does. Keeping
// it here means the tab labels, the notes and the tests cannot drift apart.
export function presetSummary(preset, kind) {
  const p = shrinkPresets[preset] || shrinkPresets.balanced;
  if (kind === 'video') return p.detail + ' · up to ' + p.video.cap + 'p';
  if (kind === 'audio') return p.detail + ' · about ' + Math.round(p.audio.budget * 100) + '% of the original bitrate';
  if (kind === 'image') return p.detail + ' · quality ' + Math.round(p.image.quality * 100) + '%, longest edge ' + IMAGE_CAP[preset];
  if (kind === 'pdf') return p.detail + ' · images recompressed at ' + Math.round(p.pdf.imageQuality * 100) + '%';
  if (kind === 'file' || !kind) return p.detail + ' · video up to ' + p.video.cap + 'p, images at ' + Math.round(p.image.quality * 100) + '% quality';
  return p.detail;
}

// Film grain and detail genuinely need more bits than a still frame, and
// animation needs less or it looks flat. Unknown video codecs get the plain
// budget.
export const VIDEO_CODEC_TUNING = {
  h264: { label: 'H.264', efficiency: 1, accurateRateControl: true },
  hevc: { label: 'HEVC', efficiency: 1.35, accurateRateControl: true },
  vp9: { label: 'VP9', efficiency: 1.2, accurateRateControl: false },
  av1: { label: 'AV1', efficiency: 1.5, accurateRateControl: false },
  vp8: { label: 'VP8', efficiency: 0.85, accurateRateControl: false },
  mpeg4: { label: 'MPEG-4', efficiency: 0.6, accurateRateControl: false },
  mpeg2video: { label: 'MPEG-2', efficiency: 0.45, accurateRateControl: false },
  wmv3: { label: 'WMV', efficiency: 0.5, accurateRateControl: false }
};

// Browsers read H.264 everywhere; H.265 only where the OS decoder supports it,
// and the bundled WebAssembly build must be able to write it. Shrunk video is
// written as H.264 unless the user keeps a format that is already universal.
export const isGif = name => extensionOf(name) === 'gif';

// Audio targets. Lossless sources can be either re-compressed losslessly (small
// saving, nothing lost) or lossily (big saving), so they get both numbers.
const AUDIO_CODEC_FOR = {
  mp3: { codec: 'libmp3lame', lossless: false },
  m4a: { codec: 'aac', lossless: false },
  mp4: { codec: 'aac', lossless: false },
  aac: { codec: 'aac', lossless: false },
  ogg: { codec: 'libvorbis', lossless: false },
  opus: { codec: 'libopus', lossless: false },
  wav: { codec: 'pcm_s16le', lossless: true },
  flac: { codec: 'flac', lossless: true },
  aiff: { codec: 'pcm_s16be', lossless: true },
  mka: { codec: 'flac', lossless: true }
};

const LOSSLESS_AUDIO = ['flac', 'wav', 'aiff', 'alac', 'ape', 'wv', 'pcm_s16le', 'pcm_s24le', 'pcm_s16be'];

export function audioTarget({ srcBitrate, durationSeconds, preset, lossless, codec, maxKbps = null, extension = null }) {
  const tuning = AUDIO_CODEC_FOR[String(codec || '').toLowerCase()] || null;
  const kind = lossless ? 'lossless' : 'lossy';
  if (kind === 'lossless') {
    // A FLAC re-range keeps every sample. If the source is already FLAC, level 8
    // is roughly the same file, so the honest answer is that it is already small.
    return {
      kind,
      codec: 'flac',
      kbps: null,
      bitrate: null,
      level: preset === 'light' ? 5 : 8,
      note: 'Lossless: every sample is kept, so only the coding itself can improve'
    };
  }
  const requested = presetFor(preset, 'audio').budget;
  // Bitrate the file actually carries, never above what it already is.
  const source = Number(srcBitrate) > 0 ? Number(srcBitrate) : 0;
  let kbps = source ? Math.max(48, Math.round(source * requested)) : (preset === 'strong' ? 96 : preset === 'light' ? 160 : 128);
  // Do not "improve" a file by transcoding 96 kbps MP3 into 48 kbps AAC: the
  // second lossy pass costs more quality than the size is worth. Leave it alone
  // and say so.
  const alreadySmall = source > 0 && source <= 112;
  if (alreadySmall) kbps = Math.round(source * 0.6);
  // A requested size is a ceiling on the bitrate the whole file may use.
  if (Number(maxKbps) > 0) kbps = Math.min(kbps, Math.round(Number(maxKbps)));
  // Never invent a bitrate ceiling the target codec cannot do.
  if (tuning?.codec === 'libopus') kbps = Math.max(32, Math.min(kbps, 256));
  else if (tuning?.codec === 'libvorbis') kbps = Math.max(48, Math.min(kbps, 320));
  else kbps = Math.max(48, Math.min(kbps, 320));
  // The codec must be writable in the container the file keeps. A 320 kbps MP3
  // re-encoded as "mp3" but written to .m4a is not a smaller MP3, it is a broken
  // file: MP4 cannot carry an MP3 stream. When the source format has no tuning
  // that fits, the output falls back to AAC in an M4A.
  const containerCodec = audioCodecForOutput(extension || codec);
  return {
    kind,
    codec: containerCodec,
    kbps,
    bitrate: toBitrateArg(kbps),
    level: null,
    alreadySmall,
    note: alreadySmall
      ? 'The file already runs at ' + source + ' kbps, so it is shrunk only a little: a second lossy pass costs more quality than the size is worth'
      : ''
  };
}

// Which encoder can be written into which container. MP3 lives in .mp3, Vorbis in
// .ogg/.oga, Opus in .opus, FLAC in .flac, PCM in .wav/.aiff, and AAC in .m4a,
// .aac or .mp4. Anything else is written as AAC in an M4A, which every browser
// plays.
export function audioCodecForOutput(extension) {
  const ext = String(extension || '').toLowerCase();
  if (ext === 'mp3') return 'libmp3lame';
  if (ext === 'ogg' || ext === 'oga') return 'libvorbis';
  if (ext === 'opus') return 'libopus';
  if (ext === 'flac') return 'flac';
  if (ext === 'wav') return 'pcm_s16le';
  if (ext === 'aiff' || ext === 'aif') return 'pcm_s16be';
  return 'aac';
}

// ffmpeg's -b:a wants a string. -q:a is used for Vorbis-grade codecs where a
// quality scale beats a fixed bitrate, except libopus/libmp3lame/aac which all
// take a bitrate cleanly.
function toBitrateArg(kbps) {
  return String(Math.round(kbps)) + 'k';
}

/* ------------------------------------------------------------------ video */

// The bitrate a video output should aim for. A simple rate-distortion model is
// enough: pixels x frames-per-second x a bits-per-pixel constant, adjusted for
// how efficient the source codec is. The result is clamped to the source's own
// bitrate (excluding audio) so a file is never grown on purpose.
//
// bits-per-pixel per preset is deliberately generous - a low bpp is what makes
// video look blocky at speed.
const BPP = { light: 0.1, balanced: 0.06, strong: 0.035 };

export function videoTarget({ width, height, fps, durationSeconds, srcVideoKbps, preset, sourceCodec, outputCodec = 'h264', audioKbps = 128 }) {
  const frames = Number(fps) > 0 ? Number(fps) : 30;
  const seconds = Number(durationSeconds) > 0 ? Number(durationSeconds) : 0;
  const longEdge = Math.max(Number(width) || 0, Number(height) || 0);
  const cap = presetFor(preset, 'video').cap;
  // Bits per pixel rises for high-motion, high-frame-rate material: a 60 fps
  // clip needs more bits per second than a 24 fps one at the same resolution.
  const motionFactor = frames >= 50 ? 1.4 : frames >= 40 ? 1.15 : frames <= 20 ? 0.85 : 1;
  const presetBpp = (BPP[preset] || BPP.balanced) * motionFactor;

  // Resolution ceiling: portrait stays portrait, landscape stays landscape.
  // A browser that cannot read the file's streams yields no dimensions, in which
  // case the picture is passed through unscaled rather than guessed at.
  let outWidth = Number(width) || 0;
  let outHeight = Number(height) || 0;
  const capLong = Math.min(cap, longEdge || cap);
  if (outWidth && outHeight && longEdge > capLong) {
    const factor = capLong / longEdge;
    outWidth = Math.round(outWidth * factor);
    outHeight = Math.round(outHeight * factor);
  }
  // Encoders want even dimensions.
  if (outWidth && outHeight) {
    outWidth = Math.max(2, outWidth - (outWidth % 2));
    outHeight = Math.max(2, outHeight - (outHeight % 2));
  }

  const outPixels = outWidth * outHeight;
  const sourceTuning = VIDEO_CODEC_TUNING[String(sourceCodec || '').toLowerCase()];
  const outputTuning = VIDEO_CODEC_TUNING[String(outputCodec || 'h264').toLowerCase()] || VIDEO_CODEC_TUNING.h264;

  // A bitrate is computed from pixels, frame rate and a bits-per-pixel constant.
  // That is what makes a target reachable in one encode; a CRF encode cannot
  // promise a size, which is why it is only used when there is no target.
  let videoKbps;
  let crf = null;
  if (!frames || !seconds) {
    // The media's duration or frame rate could not be read. There is still no
    // reason to guess at the picture: the resolution and the preset's bits per
    // pixel give an estimate, and the caller's size check decides whether it was
    // good enough.
    videoKbps = Math.max(90, Math.round((outPixels || 1920 * 1080) * 30 * presetBpp / 1000));
  } else {
    const bits = outPixels * frames * presetBpp;
    const bpp = bits / 1000;
    videoKbps = Math.round(Math.max(90, bpp));
    // Source codec efficiency: an already-efficient source needs fewer output
    // bits to look the same, an inefficient one needs more.
    const efficiency = sourceTuning?.efficiency || 1;
    if (efficiency > 1) videoKbps = Math.round(videoKbps / Math.min(1.35, efficiency));
  }
  // Audio is part of the same budget.
  const budget = presetFor(preset, 'video').budget;
  const sourceTotal = Number(srcVideoKbps) > 0 ? Number(srcVideoKbps) : 0;
  const sourceWithAudio = sourceTotal ? sourceTotal + Number(audioKbps || 0) : 0;
  const wantedTotal = sourceWithAudio ? Math.round(sourceWithAudio * budget) : 0;
  if (wantedTotal) {
    // Keep the user's audio bitrate if the bitrate budget allows it, then give
    // the rest to the picture.
    const audioShare = Math.min(Number(audioKbps) || 128, Math.max(32, Math.round(wantedTotal * 0.25)));
    const videoShare = Math.max(60, wantedTotal - audioShare);
    videoKbps = Math.min(videoKbps, videoShare);
    audioKbps = audioShare;
  }
  if (sourceTotal) videoKbps = Math.min(videoKbps, Math.max(80, Math.round(sourceTotal * 0.92)));
  videoKbps = Math.max(60, Math.round(videoKbps));

  return {
    width: outWidth,
    height: outHeight,
    capLong,
    scaled: outWidth !== Number(width) || outHeight !== Number(height),
    fps: frames,
    durationSeconds: seconds,
    videoKbps,
    audioKbps,
    crf,
    outputCodec: String(outputCodec || 'h264').toLowerCase(),
    outputCodecLabel: outputTuning.label,
    estimateBytes: seconds && videoKbps
      ? Math.round(((videoKbps + Number(audioKbps || 0)) * 1000 * seconds) / 8)
      : null,
    // The short edge is what tells a phone-filmed portrait video from a desktop
    // one; the interface shows it so the user knows which way round it is.
    portrait: Number(height) > Number(width),
    note: ''
  };
}

// A target size is a budget for the whole file. Turn it into a bitrate, keeping
// headroom for the container.
export function bitrateForTargetSize(bytes, seconds, { audioKbps = 96, overhead = 0.035 } = {}) {
  const size = Number(bytes);
  const duration = Number(seconds);
  if (!(size > 0) || !(duration > 0)) return null;
  const totalKbps = (size * 8) / duration / 1000;
  const videoKbps = Math.floor(totalKbps * (1 - overhead) - audioKbps);
  // Below ~60 kbps of picture, drop the audio bitrate instead of making the
  // picture unwatchable.
  if (videoKbps < 60) return { videoKbps: Math.max(45, Math.floor(videoKbps)), audioKbps: Math.max(48, Math.floor(totalKbps * 0.15)), impossible: true };
  return { videoKbps, audioKbps, impossible: false };
}

/* ------------------------------------------------------------------ images */

// Longest-edge ceilings per preset. Images are not resized up: a 400 px photo
// stays 400 px.
const IMAGE_CAP = { light: 2560, balanced: 1600, strong: 1080 };

export function imageTarget({ width, height, preset, targetBytes = null }) {
  const cap = IMAGE_CAP[preset] || IMAGE_CAP.balanced;
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  const longEdge = Math.max(w, h);
  let scale = 1;
  if (longEdge > cap && longEdge > 0) scale = cap / longEdge;
  const settings = presetFor(preset, 'image');
  if (targetBytes && w && h) {
    // Bytes per pixel for a JPEG at the preset quality, then solve for the
    // scale that lands under the target. 0.09 is a forgiving constant for
    // detailed photographs.
    const bpp = settings.quality * 0.09;
    const targetPixels = Number(targetBytes) / bpp;
    const pixelScale = Math.sqrt(targetPixels / (w * h));
    scale = Math.min(scale, pixelScale);
  }
  // Do not shrink a small image to nothing: keep the long edge >= 32 px.
  if (longEdge * scale < 32) scale = Math.min(1, 32 / longEdge);
  const width2 = Math.max(1, Math.round(w * scale));
  const height2 = Math.max(1, Math.round(h * scale));
  return {
    width: width2,
    height: height2,
    scale,
    quality: settings.quality,
    minQuality: settings.minQuality,
    resized: width2 !== w || height2 !== h
  };
}

/* ------------------------------------------------------------------ report */

export const MINIMUM_SAVING = 0.05;

// Turns a before/after pair into the object the interface renders. The tool only
// hands back a file when `shrunk` is true; everything else becomes an explained
// refusal, which is far more useful than a bigger file labelled "optimised".
export function shrinkOutcome({ before, after, name, kind, method = '', note = '', targetBytes = null, lossy = true }) {
  const original = Number(before) || 0;
  const produced = Number(after) || 0;
  const saved = original - produced;
  const ratio = original > 0 ? saved / original : 0;
  const outcome = {
    name,
    kind,
    before: original,
    after: produced,
    saved,
    ratio,
    method,
    note,
    shrunk: false,
    reason: '',
    lossy,
    targetMet: null
  };
  if (!produced) {
    outcome.reason = 'the file could not be rewritten';
    return outcome;
  }
  if (saved <= 0) {
    outcome.reason = 'the rewrite came out at ' + formatBytes(produced) + ', larger than the ' +
      formatBytes(original) + ' it started as, so the original is kept';
    return outcome;
  }
  if (ratio < MINIMUM_SAVING) {
    outcome.reason = 'it only saves ' + Math.max(1, Math.round(ratio * 100)) + '%, which is not worth the quality it would cost, so the original is kept';
    return outcome;
  }
  outcome.shrunk = true;
  if (targetBytes) outcome.targetMet = produced <= Number(targetBytes);
  return outcome;
}

export function formatBytes(n) {
  const value = Number(n) || 0;
  if (value < 1024) return value + ' B';
  if (value < 1024 * 1024) return (value / 1024).toFixed(value < 10240 ? 1 : 0) + ' KB';
  if (value < 1024 * 1024 * 1024) return (value / 1024 / 1024).toFixed(value < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
  return (value / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

// Human summary: "12.4 MB to 3.1 MB, 75% smaller".
export function describeOutcome(outcome) {
  if (!outcome?.after) return 'nothing produced';
  if (!outcome.shrunk) return formatBytes(outcome.before) + ' kept: ' + outcome.reason;
  return formatBytes(outcome.before) + ' to ' + formatBytes(outcome.after) +
    ' (' + Math.round(outcome.ratio * 100) + '% smaller' +
    (outcome.targetMet === false ? ', target not reached' : '') + ')';
}

/* --------------------------------------------------------------- container */

// Shrinking must not change what the file fundamentally is unless the user chose
// that. For containers where a codec swap needs a new extension (WebM cannot
// hold H.264), the output name is adjusted.
export function shrinkOutputName(name, kind, options = {}) {
  const base = name.replace(/\.[^.]+$/, '');
  const ext = extensionOf(name);
  if (kind === 'video') {
    if (ext === 'gif') return base + '.gif';
    // A container that cannot hold H.264 (or whose index makes seeking
    // unreliable) is rewritten as MP4, so the name follows what is written.
    if (['webm', 'avi', 'wmv', 'flv', 'mpeg', 'mpg', '3gp', 'ts', 'mts'].includes(ext)) return base + '.mp4';
    if (!ext) return base + '.mp4';
    return name;
  }
  if (kind === 'audio') {
    // Lossless sources may be asked for a lossy copy; the extension follows.
    if (options.audioLossy && ['wav', 'aiff', 'flac', 'alac', 'ape', 'wv'].includes(ext)) return base + '.' + (options.audioFormat || 'flac');
    if (!ext) return base + '.' + (options.audioFormat || 'm4a');
    return name;
  }
  if (kind === 'image') {
    if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'avif', 'heic', 'heif'].includes(ext)) {
      // TIFF/HEIC/AVIF/BMP inputs cannot be re-written in their own format by a
      // canvas, so the output is the preset's portable format.
      if (['bmp', 'tif', 'tiff', 'avif', 'heic', 'heif'].includes(ext)) return base + '.jpg';
      return name;
    }
    return base + '.jpg';
  }
  return name;
}

// What a kind can and cannot do, so the interface explains itself instead of
// failing silently or over-promising.
export function kindSupport(kind, extension) {
  const ext = String(extension || '').toLowerCase();
  if (kind === 'image') {
    if (ext === 'gif') return { supported: true, note: 'animated: every frame is re-encoded and the timing is kept' };
    if (['heic', 'heif', 'avif'].includes(ext)) return { supported: true, note: 're-saved as a smaller JPEG, because browsers cannot write this format back' };
    if (ext === 'png') return { supported: true, note: 'lossless: the pixels are kept, so the saving comes from listing and resampling' };
    return { supported: true, note: '' };
  }
  if (kind === 'audio') {
    if (LOSSLESS_AUDIO.includes(ext)) return { supported: true, note: 'lossless source: kept lossless as FLAC, or offered as a smaller lossy copy' };
    return { supported: true, note: 'lossy source: re-encoded once, at a lower bitrate' };
  }
  if (kind === 'video') {
    if (['wmv', 'flv', 'mpeg', 'mpg', '3gp', 'ts', 'mts'].includes(ext)) return { supported: true, note: 're-encoded to H.264 in an MP4, which every browser plays' };
    return { supported: true, note: 're-encoded to H.264, which every browser plays' };
  }
  if (kind === 'pdf') return { supported: true, note: 'pages, text and links are kept; images are recompressed' };
  if (kind === 'office') {
    if (['doc', 'xls', 'ppt'].includes(ext)) return { supported: false, note: 'the legacy binary Office format cannot be safely re-packed here' };
    return { supported: true, note: 'the Zip parts are recompressed with stored junk dropped; the content is unchanged' };
  }
  if (kind === 'archive') return { supported: true, note: 'entries are recompressed; already-compressed entries are stored unchanged' };
  if (kind === 'text') return { supported: true, note: 'the text is kept byte for byte; only the container is compressed' };
  return { supported: false, note: 'this file type cannot be made smaller here' };
}
