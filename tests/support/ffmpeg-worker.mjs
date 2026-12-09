// The real @ffmpeg/ffmpeg, running on Node's worker-thread messaging.
//
// This is not a re-implementation of the wrapper. It is the same FFmpeg class the
// page uses (node_modules/@ffmpeg/ffmpeg/dist/esm/classes.js), talking its own
// message protocol over a MessageChannel, with the shipped worker.js on the other
// end and the shipped ffmpeg-core.wasm behind that. Only the WebWorker globals are
// supplied, because Node has real port messaging but no DOM.
//
// What this covers that the in-process harness cannot: the worker handshake, file
// bytes crossing a message boundary, response correlation, and the classWorkerURL
// plumbing that decides where the engine loads from. A stall or a dropped message
// shows up here as a timeout instead of as an unexplained CI failure.
//
// Requires Node 22+ (module.registerHooks).

import { MessageChannel } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');
const ffmpegEsm = resolve(repoRoot, 'node_modules/@ffmpeg/ffmpeg/dist/esm');
const coreDirectory = resolve(repoRoot, 'node_modules/@ffmpeg/core/dist/umd') + '/';

const coreFileUrl = pathToFileURL(coreDirectory + 'ffmpeg-core.js').href;
const wasmFileUrl = pathToFileURL(coreDirectory + 'ffmpeg-core.wasm').href;
const workerFileUrl = pathToFileURL(ffmpegEsm + '/worker.js').href;

let hooksInstalled = false;
function installCoreModuleHook() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  // The worker loads the core with `await import(coreURL)` once `importScripts`
  // turns out to be unavailable — which is the module-worker path in a browser.
  // The core ships as UMD, so it is served here as an ES module whose default
  // export is the factory the worker assigns to self.createFFmpegCore.
  registerHooks({
    load(url, context, nextLoad) {
      if (url === coreFileUrl) {
        const source = readFileSync(fileURLToPath(url), 'utf8') +
          '\nexport default (typeof createFFmpegCore !== "undefined" ? createFFmpegCore : globalThis.createFFmpegCore);\n';
        return { format: 'module', source, shortCircuit: true };
      }
      return nextLoad(url, context);
    }
  });
}

// The worker module itself is browser code: it assigns `self.onmessage` at module
// scope, so the globals must exist before it is imported. Node keeps them for the
// life of the process, which is harmless in a test runner.
function installWorkerGlobals(port) {
  globalThis.self = globalThis;
  globalThis.location = { href: workerFileUrl, origin: 'http://localhost' };
  globalThis.postMessage = message => port.postMessage(message);
  // Reached only if the core cannot be imported; not used on the success path.
  globalThis.importScripts = () => { throw new Error('importScripts is not available outside a classic worker'); };
}

// A Worker that runs a module in this process, connected by a real MessageChannel.
// Messages that arrive before the module has finished importing are queued and
// replayed into the handler the module installs on `self`, which is the ordering
// a real worker gives you for free.
class InProcessWorker {
  constructor(url) {
    const channel = new MessageChannel();
    this.port = channel.port1;
    this.onmessage = null;
    this.onerror = null;
    this.closed = false;
    this.queue = [];
    this.ready = false;

    installWorkerGlobals(channel.port2);
    channel.port2.on('message', message => {
      if (this.closed) return;
      if (this.ready) this.onmessage?.({ data: message });
      else this.queue.push(message);
    });

    this.loading = import(String(url)).then(() => {
      // worker.js assigns self.onmessage; that is the handler to forward to.
      this.onmessage = event => globalThis.self.onmessage?.(event);
      this.ready = true;
      const pending = this.queue.splice(0);
      for (const message of pending) this.onmessage({ data: message });
    }).catch(error => {
      this.onerror?.({ message: error?.message, error });
      throw error;
    });
  }

  postMessage(message) { this.port.postMessage(message); }

  terminate() {
    this.closed = true;
    try { this.port.close(); } catch { /* already closed */ }
  }
}

// Loads the engine the way the page does: through @ffmpeg/ffmpeg's own `load()`,
// with classWorkerURL. Only the Worker constructor is substituted.
export async function createBrowserLikeFFmpeg() {
  installCoreModuleHook();
  const previousWorker = globalThis.Worker;
  globalThis.Worker = InProcessWorker;
  const { FFmpeg } = await import(pathToFileURL(ffmpegEsm + '/classes.js').href);
  const ffmpeg = new FFmpeg();
  const start = Date.now();
  try {
    await ffmpeg.load({ classWorkerURL: workerFileUrl, coreURL: coreFileUrl, wasmURL: wasmFileUrl });
  } finally {
    globalThis.Worker = previousWorker;
  }
  return { ffmpeg, loadMs: Date.now() - start };
}
