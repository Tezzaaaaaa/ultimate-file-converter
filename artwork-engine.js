// Shared FFmpeg instance for the artwork tool.
//
// The converter in app.js owns its own engine; this module keeps a separate
// small wrapper so the artwork section works before the user converts anything.
// The core and worker are the same self-hosted files, so nothing extra is
// downloaded and the offline cache still covers it.

import { FFmpeg } from '@ffmpeg/ffmpeg';

// The engine assets live at the site root; this module is bundled into a
// chunks/ directory, so the path is resolved from the document instead.
const SITE_ROOT = new URL('./', document.baseURI).href;
const CORE_BASE = SITE_ROOT + 'ffmpeg/core/';
const WORKER_URL = SITE_ROOT + 'ffmpeg/lib/worker.js';

let engine = null;
let loading = null;
let lastLog = '';

export async function loadEngineForArtwork() {
  if (engine) return { ffmpeg: engine };
  if (loading) return loading;
  loading = (async () => {
    const ffmpeg = new FFmpeg();
    ffmpeg.on('log', ({ message }) => { lastLog = message; });
    await ffmpeg.load({ classWorkerURL: WORKER_URL, coreURL: CORE_BASE + 'ffmpeg-core.js', wasmURL: CORE_BASE + 'ffmpeg-core.wasm' });
    engine = ffmpeg;
    return { ffmpeg };
  })();
  try {
    return await loading;
  } catch (error) {
    loading = null;
    throw new Error('The local conversion engine could not start. ' + (error?.message || 'Reload the page and try again.'));
  }
}

export async function runForArtwork(args, name) {
  const { ffmpeg } = await loadEngineForArtwork();
  lastLog = '';
  let code;
  try {
    code = await ffmpeg.exec(args);
  } catch (error) {
    // A crashed worker cannot be reused: drop it so the next attempt reloads.
    try { ffmpeg.terminate(); } catch { /* already gone */ }
    engine = null;
    loading = null;
    throw new Error(name + ': artwork could not be written (' + (error?.message || 'the engine stopped') + ').');
  }
  if (code !== 0) throw new Error(name + ': artwork could not be written' + (lastLog ? ' (' + lastLog + ')' : '') + '.');
  return code;
}

// Reads the first audio codec name so the artwork path knows whether a stream
// copy is possible (Vorbis cannot live in an Opus container).
export async function probeAudioCodec(inputName) {
  const { ffmpeg } = await loadEngineForArtwork();
  const lines = [];
  const listener = ({ message }) => lines.push(message);
  ffmpeg.on('log', listener);
  try {
    await ffmpeg.exec(['-hide_banner', '-i', inputName]).catch(() => {});
  } finally {
    ffmpeg.off?.('log', listener);
  }
  const audioLine = lines.find(line => /\bAudio:\s*[a-z0-9_]+/i.test(line)) || '';
  return (audioLine.match(/\bAudio:\s*([a-z0-9_]+)/i)?.[1] || '').toLowerCase();
}
