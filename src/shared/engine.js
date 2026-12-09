// The one FFmpeg engine every tool shares.
//
// Shrink, Artwork and Combine all need the bundled WebAssembly FFmpeg. Each used
// to start its own copy (30 MB of WebAssembly per copy); they now share this
// module's instance, which loads lazily so tools that never need FFmpeg (canvas
// image shrinking, PDF, Office, text, byte-level artwork writers) never pay for it.

import { FFmpeg } from '@ffmpeg/ffmpeg';

// The bundled engine assets live at the site root; this module is bundled into
// chunks/, so the path is resolved from the document rather than from the
// module. Resolving it lazily keeps the helpers importable in Node, where there
// is no document (that is how they are unit-tested).
const siteRoot = () => new URL('./', globalThis.document?.baseURI || 'http://localhost/').href;

const ENGINE_TIMEOUT = 180000;

let engine = null;
let loading = null;

// The most recent log lines, shared so a failure can be explained by whatever
// FFmpeg last said. Mutated in place: importers hold the same array.
export const logTail = [];
export const clearLog = () => { logTail.length = 0; };
export const lastLogLine = () => logTail[logTail.length - 1] || '';

export function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })
  ]).finally(() => clearTimeout(timer));
}

export async function loadEngine(onStatus = () => {}) {
  if (engine) return engine;
  if (loading) return loading;
  loading = (async () => {
    const site = siteRoot();
    const coreBase = site + 'ffmpeg/core/';
    const workerUrl = site + 'ffmpeg/lib/worker.js';
    const ffmpeg = new FFmpeg();
    clearLog();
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

// A supported way to hand the module an engine, used by the Node test harnesses
// (tests/shrink-engine.mjs, tests/combine.mjs). Unused in the browser.
export function useEngine(candidate) {
  engine = candidate;
  loading = null;
  clearLog();
}

// A crashed or timed-out worker cannot be reused: drop it so the next job reloads.
export function resetEngine() {
  try { engine?.terminate(); } catch { /* already gone */ }
  engine = null;
  loading = null;
  clearLog();
}

/* ------------------------------------------------------------ file system */

export function fileSystemName(name, prefix = 'job') {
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
