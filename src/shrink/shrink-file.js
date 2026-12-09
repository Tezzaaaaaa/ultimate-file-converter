// Shrink engine: choosing and running the right reducer.
//
// One place decides what happens to a file, so the interface never has to know
// whether a format is handled by a canvas, by pdf-lib, by JSZip or by FFmpeg.
// Every path returns the same shape:
//
//   { blob, name, mime, method, note, reason, lossy, details }
//
// `blob` is null when the file was left alone, and `reason` then says why in a
// sentence the interface can show verbatim.

import {
  detectKind, extensionOf, presetFor, imageTarget, videoTarget, audioTarget, kindSupport,
  shrinkOutputName, isGif, VIDEO_CODEC_TUNING, formatBytes, shrinkOutcome, MINIMUM_SAVING
} from './shrink.js';

const MAX_BYTES = 4 * 1024 * 1024 * 1024;

// Swaps a name's extension for the one the output actually uses.
function replaceExtension(name, extension) {
  if (!extension) return name;
  return String(name).replace(/\.[^.]+$/, '') + '.' + extension;
}

function report(onStatus, message) {
  try { onStatus?.(message); } catch { /* a display error must not stop the work */ }
}

/* ------------------------------------------------------------------ images */

// Whether a PNG should be retried as a JPEG.
//
// A PNG is kept lossless by default, because a screenshot or line art would be
// ruined by JPEG. A photograph saved as PNG is different: at the same
// dimensions a JPEG is several times smaller, so keeping it lossless is
// preserving a format nobody chose on purpose.
//
// The condition matters, and getting it wrong is easy:
//  * the lossless pass did not do much (the PNG is still over 60% of the source):
//    try JPEG. A photograph saved as PNG lands here; so does any image that a
//    lossless re-encode cannot help. The 60% line is deliberately generous: a
//    screenshot or line drawing that a lossless pass cuts to well under half its
//    size is never touched, while a photo that only reaches 81% is offered the
//    format it should have been saved in;
//  * the lossless pass missed a target the user asked for: always try JPEG,
//    because "a bit smaller" is not what they asked for;
//  * otherwise keep the PNG. A screenshot that shrank 40% losslessly must not be
//    flattened to a lossy format for nothing.
//
// Extracted from shrinkImageFile so this decision can be tested without a
// canvas; `run` is the image reducer, called with `{ mime }`.
export async function planPngFallback({ file, targetBytes = null, keepLossless = true, run }) {
  let result = await run({ mime: keepLossless ? 'image/png' : 'image/jpeg' });
  if (!keepLossless) return { result, fellBack: false };
  const missedTarget = Boolean(targetBytes) && (!result.blob || result.blob.size > Number(targetBytes));
  const gainedLittle = !result.blob || result.blob.size > file.size * 0.6;
  if (!gainedLittle && !missedTarget) return { result, fellBack: false };
  console.debug('[shrink] PNG fallback: trying JPEG (' + (result.blob ? result.blob.size : 'no blob') + ' bytes, ' + Math.round(((result.blob?.size ?? 0) / file.size) * 100) + '% of source)');
  const lossy = await run({ mime: 'image/jpeg' });
  console.debug('[shrink] PNG fallback: JPEG gives ' + (lossy.blob ? lossy.blob.size + ' bytes (' + lossy.mime + ')' : 'nothing: ' + lossy.reason));
  if (lossy.blob && (!result.blob || lossy.blob.size < result.blob.size)) {
    return { result: lossy, fellBack: true };
  }
  return { result, fellBack: false };
}

async function shrinkImageFile(file, context) {
  const { preset, targetBytes, onStatus } = context;
  const { shrinkImage, decodeForShrink } = await import('./shrink-image.js');
  report(onStatus, 'Reading the image…');
  // HEIC, AVIF and TIFF may need the FFmpeg decoder; everything else is decoded
  // by the browser directly.
  const bitmap = await decodeForShrink(file);
  // Read the dimensions before closing the bitmap: a closed ImageBitmap reports
  // 0x0, which is how the row came to say "1400 x 1000 (was 0 x 0)" in the
  // browser while the Node harness (where close is a no-op that keeps its
  // fields) never showed it.
  const sourceWidth = bitmap.width;
  const sourceHeight = bitmap.height;
  const target = imageTarget({ width: sourceWidth, height: sourceHeight, preset, targetBytes });
  bitmap.close?.();
  const extension = extensionOf(file.name);
  // PNG stays PNG (lossless) so screenshots and transparent art keep their
  // sharp edges; everything else becomes a JPEG, which is what makes a
  // photograph genuinely smaller. A browser without a JPEG writer gets WebP.
  const keepPng = extension === 'png' || extension === 'gif';
  // A PNG the lossless pass barely improved is a photograph in the wrong format.
  // The JPEG pass is tried, and when it is smaller it is used even though it is
  // not below the 85% line: 17% smaller as a JPEG is a better answer than 17%
  // smaller as a PNG, and the row then says plainly what happened.
  const { result, fellBack } = await planPngFallback({
    file,
    targetBytes,
    keepLossless: keepPng,
    run: options => shrinkImage(file, target, { ...options, targetBytes, onStatus })
  });
  if (fellBack) context.imageFallback = 'This photograph was saved as PNG; a JPEG at the same size is far smaller.';
  else if (keepPng && result.mime === 'image/png' && result.blob && result.blob.size > file.size * 0.85) {
    // Still a barely-improved PNG, which means the JPEG pass was tried and was not
    // smaller. Saying so is the honest result, and it is also the last thing the
    // red flag "the row says lossless PNG and the download is named .jpg" needs.
    context.imageFallback = 'A JPEG copy was tried too and came out larger, so the PNG was kept.';
  }
  if (!result.blob) return { blob: null, reason: result.reason };
  return {
    blob: result.blob,
    // The name follows what was written, not what was read: a PNG photograph
    // offered as a JPEG must not download as "photo.png", and must certainly not
    // download as "photo.jpg" while still holding PNG bytes.
    name: replaceExtension(context.name, result.extension),
    mime: result.mime,
    method: result.mime === 'image/png'
      ? 'canvas, lossless PNG'
      : 'canvas, ' + (result.mime === 'image/webp' ? 'WebP' : 'JPEG') + ' quality ' + Math.round(result.quality * 100) + '%',
    note: result.width + ' x ' + result.height +
      (result.width !== sourceWidth || result.height !== sourceHeight ? ' (was ' + sourceWidth + ' x ' + sourceHeight + ')' : '') +
      (context.imageFallback ? '. ' + context.imageFallback : ''),
    lossy: result.mime !== 'image/png',
    details: result
  };
}

// Animated GIFs get an FFmpeg pass: a canvas would keep only the first frame,
// which would silently destroy the animation.
async function shrinkGif(file, context) {
  const { preset, onStatus } = context;
  const engine = await import('./shrink-media.js');
  const ffmpeg = await engine.loadShrinkEngine(onStatus);
  const input = engine.fileSystemName(file.name, 'gif-in');
  const output = input.replace(/[^/]+$/, 'gif-out.gif');
  await engine.writeBytes(ffmpeg, input, new Uint8Array(await file.arrayBuffer()));
  try {
    const probe = await engine.probeMedia(ffmpeg, input);
    const width = probe.width || 640;
    const height = probe.height || Math.round(width * 0.75);
    // A GIF is already palettised, so rebuilding it at the same resolution adds a
    // palette without removing anything: the re-encode can come out larger than
    // the original. The preset's own scale supplies the margin, because a GIF's
    // size comes from its frame count and dimensions rather than from a quality
    // setting.
    const plan = imageTarget({ width, height, preset });
    const factor = presetFor(preset, 'image').scale;
    const target = {
      ...plan,
      width: Math.max(1, Math.round(plan.width * factor)),
      height: Math.max(1, Math.round(plan.height * factor))
    };
    report(onStatus, 'Re-encoding every frame at ' + target.width + ' x ' + target.height + '…');
    await engine.exec(ffmpeg, engine.gifArgs({ target, fps: probe.fps || 10, input, output }), 10 * 60 * 1000);
    const bytes = await engine.readBytes(ffmpeg, output);
    if (!bytes.length) return { blob: null, reason: 'the animated GIF could not be re-encoded' };
    return {
      blob: new Blob([bytes], { type: 'image/gif' }),
      name: context.name,
      mime: 'image/gif',
      method: 'FFmpeg, every frame kept',
      note: 'width ' + target.width + ' px',
      lossy: true
    };
  } finally {
    await engine.removeFiles(ffmpeg, [input, output]);
  }
}

/* ------------------------------------------------------------------- audio */

async function shrinkAudioFile(file, context) {
  const { preset, targetBytes, onStatus } = context;
  const engine = await import('./shrink-media.js');
  const ffmpeg = await engine.loadShrinkEngine(onStatus);
  const extension = extensionOf(file.name);
  const input = engine.fileSystemName(file.name, 'audio-in');

  report(onStatus, 'Reading the audio stream…');
  await engine.writeBytes(ffmpeg, input, new Uint8Array(await file.arrayBuffer()));
  let output = '';
  try {
    const probe = await engine.probeMedia(ffmpeg, input);
    // The bitrate a lossy file actually carries is the number the target is
    // derived from; for a lossless source there is none, so the preset's
    // bitrate target is used for an optional lossy copy.
    const srcKbps = probe.totalKbps || probe.videoKbps || 0;
    const lossless = /flac|wav|aiff|alac|ape|wv|pcm/.test(probe.audioCodec) || /flac|wav|aiff|alac|ape|wv/.test(extension);
    // Keeping a lossless source lossless is the default: it can only shrink by
    // re-encoding more efficiently, and nothing is lost. A specific size target
    // is the one case that needs a lossy copy, because FLAC cannot be made
    // arbitrary small.
    const wantLossy = context.audioLossy === true || (Boolean(targetBytes) && lossless);
    // A size target becomes a bitrate ceiling: bytes x 8 / seconds. Container
    // overhead is left in so the finished file lands under the target.
    const ceiling = targetBytes && probe.durationSeconds
      ? ((Number(targetBytes) * 8) / probe.durationSeconds / 1000) * 0.96
      : null;
    // The output format is decided first, because the encoder must fit the
    // container: MP3 cannot be written into an M4A, so the target is computed for
    // the container the file will keep.
    const outExtension = engine.audioOutputExtension(extension, { kind: lossless && !wantLossy ? 'lossless' : 'lossy' });
    const target = audioTarget({
      srcBitrate: srcKbps,
      durationSeconds: probe.durationSeconds,
      preset,
      lossless: lossless && !wantLossy,
      codec: probe.audioCodec || extension,
      extension: outExtension,
      maxKbps: ceiling
    });
    // A file that already runs lean is not worth a second lossy pass, and saying
    // so is more honest than shaving a few kbps: it costs it a generation of
    // quality for a few percent. The target case is exempt, because there the
    // user asked for a size and the target decides.
    if (!targetBytes && target.alreadySmall && target.kind !== 'lossless') {
      return {
        blob: null,
        reason: 'it already runs at about ' + Math.round(srcKbps) + ' kbps, so a second lossy encode would cost more quality than size'
      };
    }
    output = input.replace(/[^/]+$/, 'audio-out.' + outExtension);
    report(onStatus, target.kind === 'lossless'
      ? 'Re-compressing losslessly (FLAC level ' + target.level + ')…'
      : 'Re-encoding at ' + target.kbps + ' kbps…');
    await engine.exec(ffmpeg, engine.audioArgs({ target, extension: outExtension, input, output }), 20 * 60 * 1000,
      fraction => report(onStatus, 'Re-encoding — ' + Math.round(fraction * 100) + '%'));
    const bytes = await engine.readBytes(ffmpeg, output);
    if (!bytes.length) return { blob: null, reason: 'the audio re-encode produced an empty file' };
    const name = outExtension === extension
      ? context.name
      : context.name.replace(/\.[^.]+$/, '') + '.' + outExtension;
    return {
      blob: new Blob([bytes], { type: mimeForAudio(outExtension) }),
      name,
      mime: mimeForAudio(outExtension),
      method: target.kind === 'lossless' ? 'FFmpeg, FLAC (lossless)' : 'FFmpeg, ' + target.codec.replace('lib', '') + ' ' + target.kbps + ' kbps',
      note: target.note || (srcKbps ? 'source bitrate about ' + Math.round(srcKbps) + ' kbps' : ''),
      lossy: target.kind !== 'lossless',
      details: { target, probe }
    };
  } finally {
    await engine.removeFiles(ffmpeg, [input, output]);
  }
}

function mimeForAudio(extension) {
  return {
    mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac',
    ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/opus', mka: 'audio/x-matroska',
    aiff: 'audio/aiff', alac: 'audio/mp4'
  }[extension] || 'application/octet-stream';
}

/* ------------------------------------------------------------------- video */

async function shrinkVideoFile(file, context) {
  const { preset, targetBytes, onStatus } = context;
  const engine = await import('./shrink-media.js');
  const ffmpeg = await engine.loadShrinkEngine(onStatus);
  const extension = extensionOf(file.name);
  const container = engine.videoContainerFor(extension);
  const input = engine.fileSystemName(file.name, 'video-in');

  report(onStatus, 'Reading the video streams…');
  await engine.writeBytes(ffmpeg, input, new Uint8Array(await file.arrayBuffer()));
  let output = '';
  try {
    const probe = await engine.probeMedia(ffmpeg, input);
    if (!probe.hasVideo) {
      return { blob: null, reason: 'no video stream was found in this file' };
    }
    const srcVideoKbps = probe.videoKbps || Math.max(0, (probe.totalKbps || 0) - 128);
    const target = videoTarget({
      width: probe.width,
      height: probe.height,
      fps: probe.fps,
      durationSeconds: probe.durationSeconds,
      srcVideoKbps,
      preset,
      sourceCodec: probe.videoCodec,
      outputCodec: 'h264'
    });
    // A specific size is a firm budget, so it replaces the preset's bitrate guess
    // while keeping the resolution decision.
    let audioKbps = target.audioKbps;
    if (targetBytes && probe.durationSeconds) {
      const { bitrateForTargetSize } = await import('./shrink.js');
      const budget = bitrateForTargetSize(Number(targetBytes), probe.durationSeconds, {
        audioKbps: probe.hasAudio ? Math.min(target.audioKbps, 128) : 0
      });
      if (budget) {
        target.videoKbps = budget.videoKbps;
        audioKbps = budget.audioKbps;
        if (budget.impossible) target.note = 'the requested size leaves very little room for the picture, so it may look rough';
      }
    }
    // A second attempt after a missed target shrinks the bitrate by however much
    // the first pass overshot.
    if (context.isRetry && context.previousMissed) {
      target.videoKbps = Math.max(45, Math.round(target.videoKbps * context.previousMissed));
    }
    // A file that already runs very lean is not worth a second lossy encode: the
    // quality would drop for a few percent. Say so instead of doing it.
    const sourceTotal = probe.totalKbps || 0;
    if (!targetBytes && sourceTotal > 0 && sourceTotal < 240 && probe.durationSeconds > 0) {
      return { blob: null, reason: 'this video already runs at about ' + Math.round(sourceTotal) + ' kbps, so a second lossy encode would cost more quality than size' };
    }
    output = input.replace(/[^/]+$/, 'video-out.' + container);
    const encodeLabel = 'Encoding ' + target.width + 'x' + target.height + ' at about ' + target.videoKbps + ' kbps';
    report(onStatus, encodeLabel + '…');
    const args = engine.videoArgs({
      target,
      container,
      audioKbps,
      dropAudio: !probe.hasAudio,
      fastStart: true,
      input,
      output
    });
    await engine.exec(ffmpeg, args, 90 * 60 * 1000, fraction => report(onStatus, encodeLabel + ' — ' + Math.round(fraction * 100) + '%'));
    const bytes = await engine.readBytes(ffmpeg, output);
    if (!bytes.length) return { blob: null, reason: 'the video re-encode produced an empty file' };
    const name = shrinkOutputName(context.name, 'video', { videoContainer: container });
    return {
      blob: new Blob([bytes], { type: mimeForVideo(container) }),
      name,
      mime: mimeForVideo(container),
      method: 'FFmpeg, H.264 at about ' + target.videoKbps + ' kbps',
      note: target.width + 'x' + target.height + (target.scaled ? ' (scaled from ' + probe.width + 'x' + probe.height + ')' : '') +
        (target.note ? '. ' + target.note : ''),
      lossy: true,
      details: { target, probe, estimateBytes: target.estimateBytes, sourceCodec: VIDEO_CODEC_TUNING[probe.videoCodec]?.label || probe.videoCodec }
    };
  } finally {
    await engine.removeFiles(ffmpeg, [input, output]);
  }
}

function mimeForVideo(container) {
  return {
    mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime', mkv: 'video/x-matroska',
    webm: 'video/webm', avi: 'video/x-msvideo', gif: 'image/gif'
  }[container] || 'video/mp4';
}

/* --------------------------------------------------------------------- pdf */

async function shrinkPdfFile(file, context) {
  const { preset, onStatus } = context;
  const { shrinkPdf } = await import('./shrink-pdf.js');
  const result = await shrinkPdf(file, { preset, onStatus });
  if (!result.blob) return { blob: null, reason: result.reason };
  return {
    blob: result.blob,
    name: context.name,
    mime: 'application/pdf',
    method: 'pdf-lib, ' + result.reencoded + ' page image' + (result.reencoded === 1 ? '' : 's') + ' recompressed',
    note: result.pages + ' page' + (result.pages === 1 ? '' : 's') + ' kept' +
      (result.skipped ? ', ' + result.skipped + ' image' + (result.skipped === 1 ? '' : 's') + ' left as-is (masks or colour spaces that cannot be flattened safely)' : ''),
    // Text and vector art are untouched; only raster imagery is re-encoded.
    lossy: true,
    details: result
  };
}

/* ---------------------------------------------------------- office / zip */

async function shrinkZipFile(file, context) {
  const { preset, onStatus } = context;
  const { shrinkZip, verifyZip } = await import('./shrink-zip.js');
  const level = preset === 'light' ? 6 : 9;
  const result = await shrinkZip(file, { level, onStatus, dropPreviews: true });
  if (!result.blob) return { blob: null, reason: result.reason };
  report(onStatus, 'Checking the rebuilt package…');
  await verifyZip(result.blob, file, { dropPreviews: true });
  return {
    blob: result.blob,
    name: context.name,
    mime: file.type || 'application/zip',
    method: result.office ? 're-packed with writer previews removed' : 're-packed with DEFLATE level ' + level,
    note: result.entries + ' entr' + (result.entries === 1 ? 'y' : 'ies') +
      (result.dropped ? ', ' + result.dropped + ' unused preview part' + (result.dropped === 1 ? '' : 's') + ' dropped' : '') +
      ', every content part verified',
    lossy: false,
    details: result
  };
}

/* -------------------------------------------------------------------- text */

async function shrinkTextFile(file, context) {
  const { onStatus } = context;
  const { shrinkText } = await import('./shrink-image.js');
  const result = await shrinkText(file, { onStatus });
  if (!result.blob) return { blob: null, reason: 'the text could not be compressed' };
  if (result.verify && !(await result.verify())) {
    return { blob: null, reason: 'the compressed copy did not read back identically, so the original is kept' };
  }
  return {
    blob: result.blob,
    name: result.name,
    mime: result.blob.type,
    method: result.method,
    note: result.reason || 'decompress it to get the original file back, byte for byte',
    lossy: false,
    details: result
  };
}

/* ------------------------------------------------------------------ public */

// A cheap check on the first bytes, only for the mismatches that would otherwise
// fail confusingly: a PDF named .docx, or a Zip package named .pdf. Returns a
// sentence when the file is not what its name says, otherwise null.
function sniffKind(file) {
  const extension = extensionOf(file.name);
  const expectsZip = ['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'epub', 'zip'].includes(extension);
  const expectsPdf = extension === 'pdf';
  if (!expectsZip && !expectsPdf) return null;
  // The signature is in the first four bytes; reading them without loading the
  // whole file is what File.slice is for.
  return file.slice(0, 4).arrayBuffer().then(bytes => {
    const head = new Uint8Array(bytes);
    const isPdf = head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46;
    const isZip = head[0] === 0x50 && head[1] === 0x4b && (head[2] === 0x03 || head[2] === 0x05 || head[2] === 0x07);
    if (expectsPdf && !isPdf) return 'this file is named .pdf but does not start like a PDF, so it was left alone';
    if (expectsZip && !isZip) return 'this file is named .' + extension + ' but is not a Zip package, so it was left alone';
    return null;
  });
}

// Runs the reducer for one file. Never throws for a "cannot shrink" situation:
// returns `{ blob: null, reason }` so the caller can show the explanation beside
// the file instead of failing the whole batch.
export async function shrinkFile(file, options = {}) {
  const kind = detectKind(file.name, file.type);
  const preset = options.preset || 'balanced';
  const targetBytes = Number(options.targetBytes) > 0 ? Number(options.targetBytes) : null;
  const context = {
    preset,
    targetBytes,
    onStatus: options.onStatus,
    name: shrinkOutputName(file.name, kind, { videoContainer: 'mp4', audioLossy: options.audioLossy }),
    audioLossy: options.audioLossy,
    isRetry: options.isRetry === true,
    previousMissed: options.previousMissed
  };

  if (!(file.size > 0)) return { blob: null, kind, reason: 'the file is empty' };
  if (file.size > MAX_BYTES) return { blob: null, kind, reason: 'files larger than 4 GB cannot be processed in a browser tab' };
  const support = kindSupport(kind, extensionOf(file.name));
  if (!support.supported) return { blob: null, kind, reason: support.note };
  // Names lie. A .docx that is really a PDF, or a .pdf that is really a Word
  // file, is caught from its first bytes and refused with a sentence instead of
  // failing deep inside a parser.
  const mismatch = await sniffKind(file);
  if (mismatch) return { blob: null, kind, reason: mismatch };

  let result;
  try {
    if (kind === 'image') result = isGif(file.name) ? await shrinkGif(file, context) : await shrinkImageFile(file, context);
    else if (kind === 'audio') result = await shrinkAudioFile(file, context);
    else if (kind === 'video') result = await shrinkVideoFile(file, context);
    else if (kind === 'pdf') result = await shrinkPdfFile(file, context);
    else if (kind === 'office' || kind === 'archive') result = await shrinkZipFile(file, context);
    else if (kind === 'text') result = await shrinkTextFile(file, context);
    else result = { blob: null, reason: 'this file type cannot be made smaller here' };
  } catch (error) {
    return { blob: null, kind, reason: error?.message || 'the file could not be processed' };
  }

  if (!result.blob) return { ...result, kind };

  // A size target that was missed by a video or image is worth one more pass:
  // the second pass aims at what actually came out, not at what was predicted.
  // Audio is left alone (its target is already a hard bitrate ceiling) and so is
  // a canvas pass, which has walked its own quality down to the floor.
  const retryable = (kind === 'video' || kind === 'image') && !context.isRetry;
  const overshoot = result.blob.size > (Number(options.targetBytes) || Infinity);
  if (targetBytes && overshoot && retryable) {
    const ratio = Math.max(0.25, (targetBytes / result.blob.size) * 0.94);
    report(options.onStatus, 'Still over the target, trying once more…');
    const retry = await shrinkFile(file, {
      ...options,
      targetBytes: Math.max(1, Math.round(targetBytes)),
      previousMissed: ratio,
      isRetry: true
    }).catch(() => null);
    if (retry?.blob && retry.blob.size < result.blob.size) result = retry;
  }

  // The target verdict is only meaningful where the target was actually used to
  // drive an encode. A Zip or PDF aims as small as it can, not at a number.
  const targeted = ['video', 'image', 'audio'].includes(kind);
  const outcome = shrinkOutcome({
    before: file.size,
    after: result.blob.size,
    name: file.name,
    kind,
    method: result.method,
    note: result.note,
    targetBytes: targeted ? targetBytes : null,
    lossy: result.lossy !== false
  });
  if (!outcome.shrunk) return { ...result, blob: null, kind, outcome, reason: outcome.reason };

  return {
    blob: result.blob,
    name: result.name,
    mime: result.mime,
    method: result.method,
    note: result.note,
    details: result.details || {},
    kind,
    outcome
  };
}

// A compact summary the interface shows while the batch runs.
export function summarize(results) {
  const done = results.filter(entry => entry?.blob && entry.outcome);
  const kept = results.filter(entry => entry && !entry.blob);
  const before = done.reduce((sum, entry) => sum + entry.outcome.before, 0);
  const after = done.reduce((sum, entry) => sum + entry.outcome.after, 0);
  return {
    done: done.length,
    kept: kept.length,
    before,
    after,
    saved: before - after,
    ratio: before ? (before - after) / before : 0,
    text: done.length
      ? formatBytes(before) + ' to ' + formatBytes(after) + ' across ' + done.length + ' file' + (done.length === 1 ? '' : 's') +
        (kept.length ? '; ' + kept.length + ' left as they were' : '')
      : kept.length ? 'nothing could be made smaller' : ''
  };
}

export { presetFor, MINIMUM_SAVING };
