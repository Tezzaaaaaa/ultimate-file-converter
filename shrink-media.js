// Shrink engine: the encoders that need FFmpeg.
//
// The decisions (what bitrate, what resolution, whether the result is worth
// keeping) live in `shrink.js`. This module only runs the FFmpeg jobs, and it
// loads the engine lazily so image, PDF, Office, archive and text shrinking work
// without ever downloading the 30 MB WebAssembly build.

import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile } from '@ffmpeg/util';

// The bundled engine assets live at the site root; this module is bundled into
// chunks/, so the path is resolved from the document rather than from the
// module. Resolving it lazily keeps the argument builders importable in Node,
// where there is no document (that is how they are unit-tested).
const siteRoot = () => new URL('./', globalThis.document?.baseURI || 'http://localhost/').href;

const ENGINE_TIMEOUT = 180000;
const JOB_TIMEOUT = 45 * 60 * 1000;

let engine = null;
let loading = null;
let logTail = [];

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })
  ]).finally(() => clearTimeout(timer));
}

export async function loadShrinkEngine(onStatus = () => {}) {
  if (engine) return engine;
  if (loading) return loading;
  loading = (async () => {
    const site = siteRoot();
    const coreBase = site + 'ffmpeg/core/';
    const workerUrl = site + 'ffmpeg/lib/worker.js';
    const ffmpeg = new FFmpeg();
    logTail = [];
    ffmpeg.on('log', ({ message }) => {
      logTail.push(message);
      if (logTail.length > 40) logTail.shift();
    });
    onStatus('Starting the local conversion engine…');
    await withTimeout(
      ffmpeg.load({ classWorkerURL: workerUrl, coreURL: coreBase + 'ffmpeg-core.js', wasmURL: coreBase + 'ffmpeg-core.wasm' }),
      ENGINE_TIMEOUT,
      'The local conversion engine could not start. Reload the page and try again.'
    );
    engine = ffmpeg;
    return engine;
  })();
  try {
    return await loading;
  } catch (error) {
    try { engine?.terminate(); } catch { /* already gone */ }
    engine = null;
    loading = null;
    throw error;
  }
}

// A supported way to hand the module an engine, used by the Node test harness
// (tests/shrink-engine.mjs). Without it the media paths could only be exercised
// through argument inspection, which is exactly how a path bug survived to a
// release candidate once. It is unused in the browser.
export function useShrinkEngine(candidate) {
  engine = candidate;
  loading = null;
  logTail = [];
}

function resetShrinkEngine() {
  try { engine?.terminate(); } catch { /* already gone */ }
  engine = null;
  loading = null;
  logTail = [];
}

// Reads the stream information the target-size maths needs. FFmpeg prints its
// stream table to the log and exits non-zero because there is no output file;
// that is expected and ignored here.
export function parseMediaInfo(lines) {
  // FFmpeg builds label streams differently ("Stream #0:0(und): Video: ...",
  // with or without a stream id), so anchors are kept loose.
  const videoLine = lines.find(line => /\bVideo:\s*[a-z0-9_]/i.test(line)) || '';
  const audioLine = lines.find(line => /\bAudio:\s*[a-z0-9_]/i.test(line)) || '';
  const text = lines.join('\n');
  const durationMatch = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const duration = durationMatch
    ? Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3])
    : 0;
  // The container bitrate on the Duration line is the most honest "how big is
  // this really" number; the per-stream bits per second is the fallback.
  const containerMatch = text.match(/Duration:.*?\bbitrate:\s*(\d+)\s*kb\/s/i);
  const streamKbps = text.match(/bitrate:\s*(\d+)\s*kb\/s/i);
  const videoMatch = videoLine.match(/\bVideo:\s*([a-z0-9_]+)/i);
  const audioMatch = audioLine.match(/\bAudio:\s*([a-z0-9_]+)/i);
  const dims = videoLine.match(/(\d{2,5})x(\d{2,5})/);
  // A phone clip is often rotation-tagged: the stored 1920x1080 is really a
  // 1080x1920 portrait video once the renderer applies the rotation, so the
  // pair is swapped before the resolution cap is applied.
  const rotationMatch = text.match(/rotation of\s*(-?\d+(?:\.\d+)?)\s*degrees/i) || videoLine.match(/\brotate\s*:\s*(-?\d+)/i);
  const rotation = rotationMatch ? Number(rotationMatch[1]) : 0;
  const fpsMatch = videoLine.match(/(\d+(?:\.\d+)?)\s*fps\b/);
  const srMatch = audioLine.match(/(\d{4,6})\s*Hz/);
  const channelsMatch = audioLine.match(/\b(stereo|mono|5\.1|7\.1)\b/i);
  let width = dims ? Number(dims[1]) : 0;
  let height = dims ? Number(dims[2]) : 0;
  if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width];
  // The video stream's own bitrate: the figure after the pixel format, before
  // the audio stream appears. Only used when the container has no total.
  const streamSection = text.slice(Math.max(0, text.indexOf(videoLine)), text.indexOf(audioLine) > -1 ? text.indexOf(audioLine) : undefined);
  const videoKbpsMatch = streamSection.match(/(\d+)\s*kb\/s/i);
  return {
    hasVideo: Boolean(videoMatch),
    hasAudio: Boolean(audioMatch),
    videoCodec: (videoMatch?.[1] || '').toLowerCase(),
    audioCodec: (audioMatch?.[1] || '').toLowerCase(),
    width,
    height,
    rotation,
    fps: fpsMatch ? Number(fpsMatch[1]) : 0,
    durationSeconds: duration,
    totalKbps: containerMatch ? Number(containerMatch[1]) : (streamKbps ? Number(streamKbps[1]) : 0),
    videoKbps: videoKbpsMatch ? Number(videoKbpsMatch[1]) : 0,
    sampleRate: srMatch ? Number(srMatch[1]) : 0,
    channels: channelsMatch ? channelsMatch[1].toLowerCase() : '',
    lines
  };
}

// `onProgress` receives a 0-1 fraction while the job runs. It is optional and
// only used for the long media encodes; a failed call must never stop a job.
async function exec(ffmpeg, args, timeout = JOB_TIMEOUT, onProgress = null) {
  logTail = [];
  const listener = onProgress ? ({ message }) => {
    logTail.push(message);
    if (logTail.length > 40) logTail.shift();
    const fraction = parseProgress(logTail);
    if (fraction != null) {
      try { onProgress(fraction); } catch { /* display only */ }
    }
  } : null;
  if (listener) ffmpeg.on('log', listener);
  try {
    await withTimeout(ffmpeg.exec(args), timeout, 'the conversion engine timed out');
  } catch (error) {
    // A crashed or timed-out worker cannot be reused.
    resetShrinkEngine();
    throw new Error((error?.message || 'the conversion engine stopped') + (logTail.length ? ' (' + logTail[logTail.length - 1] + ')' : ''));
  } finally {
    if (listener) ffmpeg.off?.('log', listener);
  }
}

// Probes a file already written into the engine's file system.
export async function probeMedia(ffmpeg, path) {
  logTail = [];
  // The probe deliberately exits with an error (there is no output file), so
  // both outcomes are the same here: the log is what matters.
  const listener = ({ message }) => {
    logTail.push(message);
    if (logTail.length > 60) logTail.shift();
  };
  ffmpeg.on('log', listener);
  try {
    await ffmpeg.exec(['-hide_banner', '-i', path]).catch(() => {});
  } finally {
    ffmpeg.off?.('log', listener);
  }
  return parseMediaInfo([...logTail]);
}

// FFmpeg's timestamped stats give the elapsed output time, which divided by the
// input duration is real progress. FFmpeg prints these on its log.
export function parseProgress(lines) {
  let duration = 0;
  let elapsed = 0;
  for (const line of lines) {
    const total = line.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
    if (total) duration = Number(total[1]) * 3600 + Number(total[2]) * 60 + Number(total[3]);
    const time = line.match(/\btime=(\d+):(\d+):(\d+(?:\.\d+)?)/);
    if (time) elapsed = Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]);
  }
  if (!duration || !elapsed) return null;
  return Math.max(0, Math.min(1, elapsed / duration));
}

export function fileSystemName(name, prefix = 'shrink') {
  const safe = String(name || 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
  return prefix + '-' + Date.now() + '-' + safe;
}

export function writeBytes(ffmpeg, path, bytes) {
  return ffmpeg.writeFile(path, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
}

export async function readBytes(ffmpeg, path) {
  const data = await ffmpeg.readFile(path);
  return data instanceof Uint8Array ? data : new Uint8Array(data);
}

export async function removeFiles(ffmpeg, paths) {
  for (const path of paths) await ffmpeg.deleteFile(path).catch(() => {});
}

/* --------------------------------------------------------------- video */

// Builds the argument list for a size-driven video re-encode. A quality (CRF)
// is only used when the caller has no size target: a bitrate is what makes a
// target reachable in one pass. The aspect ratio is preserved, the picture is
// capped at the preset's long edge, audio can be dropped, and the container
// decides the codec.
export function videoArgs({ target, container, audioKbps, dropAudio = false, fastStart = true, input = 'input', output = null }) {
  const args = ['-y', '-i', input, '-map', '0:v:0'];
  if (!dropAudio) args.push('-map', '0:a:0?');
  // Rotation is applied by the scaler, so the output is already upright and
  // carries no rotation tag.
  args.push('-map_metadata', '-1', '-sn', '-dn');
  if (target?.width && target?.height) {
    args.push('-vf', 'scale=' + target.width + ':' + target.height + ':flags=lanczos');
  }
  const codec = String(target?.outputCodec || 'h264');
  if (container === 'gif') {
    // GIF is a palette format; the frame rate drop is what halves the size.
    args.push('-vf', 'fps=' + Math.min(12, target?.fps || 12) + ',scale=' + (target?.width || 640) + ':-1:flags=lanczos');
    args.push('-an', output || 'output.gif');
    return args;
  }
  if (codec === 'hevc') args.push('-c:v', 'libx265', '-preset', 'medium', '-tag:v', 'hvc1');
  else args.push('-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-threads', '2');
  if (target?.crf != null) args.push('-crf', String(target.crf));
  else if (target?.videoKbps) args.push('-b:v', target.videoKbps + 'k', '-maxrate', Math.round(target.videoKbps * 1.5) + 'k', '-bufsize', Math.round(target.videoKbps * 2) + 'k');
  if (dropAudio) args.push('-an');
  else {
    if (container === 'webm') args.push('-c:a', 'libopus', '-b:a', String(audioKbps || 96) + 'k');
    else args.push('-c:a', 'aac', '-b:a', String(audioKbps || 128) + 'k', '-ac', '2');
  }
  if (fastStart && (container === 'mp4' || container === 'm4v' || container === 'mov')) args.push('-movflags', '+faststart');
  args.push(output || 'output.' + container);
  return args;
}

// Container mapping. Matroska and MP4 both hold H.264. WebM cannot hold H.264, so
// it is written as MP4; AVI technically holds H.264 but its index makes seeking
// unreliable, so a shrunk AVI becomes an MP4 too. Either way the output is a
// smaller, playable file, and shrinkOutputName renames it to match.
export function videoContainerFor(extension) {
  const ext = String(extension || '').toLowerCase();
  if (ext === 'gif') return 'gif';
  if (ext === 'mkv') return 'mkv';
  return 'mp4';
}

/* --------------------------------------------------------------- audio */

// Audio args. Lossy sources are re-encoded at the computed bitrate; a lossless
// source can be kept lossless (FLAC level N, every sample kept) or turned into a
// lossy copy when the user asks for one.
export function audioArgs({ target, extension, keepChannelLayout = false, input = 'input', output = null }) {
  const args = ['-y', '-i', input, '-map', '0:a:0', '-map_metadata', '0', '-vn'];
  const ext = String(extension || '').toLowerCase();
  const lossless = target?.kind === 'lossless';
  const codec = lossless ? 'flac' : (target?.codec || 'aac');
  args.push('-c:a', codec);
  if (lossless) args.push('-compression_level', String(target?.level ?? 8));
  else if (target?.bitrate) args.push('-b:a', target.bitrate);
  if (!keepChannelLayout) args.push('-ac', '2');
  if (['m4a', 'mp4', 'mka'].includes(ext)) args.push('-movflags', '+faststart');
  if (ext === 'mp3') args.push('-id3v2_version', '3');
  args.push(output || 'output.' + (ext || 'm4a'));
  return args;
}

// The extension an audio output is actually written as. A lossless source turned
// into a lossy copy becomes an M4A (AAC) because that is the most widely played
// small format; MP3 is offered too.
export function audioOutputExtension(extension, target) {
  const ext = String(extension || '').toLowerCase();
  if (target?.kind === 'lossless') return 'flac';
  // Only formats whose encoder can be written into the same container keep their
  // extension. Ogg and Opus containers are left to the browser, which plays them
  // unpredictably on iOS, so a lossy copy becomes an M4A.
  if (['mp3', 'm4a', 'aac'].includes(ext)) return ext;
  return 'm4a';
}

/* ---------------------------------------------------------------- image */

// Container-decoded image formats (HEIC, AVIF, TIFF) are decoded by the browser
// and written as JPEG. The bundled FFmpeg build has an HEVC decoder but no
// HEIF demuxer and no Heic encoder, so for HEIC this is the only path that
// works, and for TIFF it is the one every browser can re-encode from.
const IMAGE_QUALITY = { light: 3, balanced: 5, strong: 9 };

export function imageArgs({ ext, quality, target, input = 'input', output = null }) {
  const args = ['-y', '-i', input, '-frames:v', '1'];
  if (target?.width && target?.height) args.push('-vf', 'scale=' + target.width + ':' + target.height + ':flags=lanczos');
  const format = String(ext || 'jpg').toLowerCase();
  if (format === 'jpg' || format === 'jpeg') {
    // The bundled mjpeg encoder aborts when asked for a quality scale, so the
    // Huffman tables are pinned and the quality maps to -q:v.
    args.push('-c:v', 'mjpeg', '-q:v', String(IMAGE_QUALITY[quality] || 5), '-huffman', '0', '-f', 'mjpeg');
  } else if (format === 'png') {
    args.push('-c:v', 'png', '-pred', 'mixed');
  }
  args.push(output || 'output.' + (format === 'jpeg' ? 'jpg' : format));
  return args;
}

// What a decoded image is written as. WebP is only written when the browser can
// write it; the caller chooses and this only normalises the name.
export function imageOutputExtension(extension) {
  const ext = String(extension || '').toLowerCase();
  if (ext === 'png') return 'png';
  if (ext === 'webp') return 'webp';
  return 'jpg';
}

// Re-encoding an image is done on a canvas, not in FFmpeg: it is faster, it
// preserves the browser's own colour handling, and it needs no engine download.
// Animated GIFs are handed to FFmpeg so every frame survives.
export function gifArgs({ target, fps, input = 'input', output = null }) {
  return [
    '-y', '-i', input,
    '-vf', 'fps=' + Math.min(fps || 10, 12) + ',scale=' + (target?.width || 480) + ':-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=3',
    '-loop', '0', output || 'output.gif'
  ];
}

export { exec };
