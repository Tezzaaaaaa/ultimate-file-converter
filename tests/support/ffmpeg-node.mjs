// A Node stand-in for @ffmpeg/ffmpeg, backed by the same WebAssembly core the
// browser build ships.
//
// The point is not to replace the browser: it is to let the media argument
// builders and the filesystem plumbing of shrink-media.js be executed against a
// real encoder in CI, where a browser download is often unavailable. A wrong
// codec name, a missing `-huffman 0`, or a filter chain that FFmpeg rejects
// shows up here in seconds instead of only on a developer's machine.
//
// Only the surface shrink-media.js uses is implemented: load, exec, on/off,
// writeFile, readFile, deleteFile, terminate.

import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const coreDirectory = resolve(here, '../../node_modules/@ffmpeg/core/dist/umd') + '/';
const wasmPath = coreDirectory + 'ffmpeg-core.wasm';

// The Emscripten build sniffs its environment. These globals make it take the
// worker path, which is the one the browser uses too, and keep it away from
// `document`-dependent branches it cannot satisfy in Node.
let prepared = false;
function prepareEnvironment() {
  if (prepared) return;
  prepared = true;
  globalThis.self = globalThis;
  globalThis.window = globalThis;
  globalThis.location = { href: 'file://' + coreDirectory };
  globalThis.document = {
    baseURI: 'file://' + coreDirectory,
    currentScript: { src: 'file://' + coreDirectory + 'ffmpeg-core.js' }
  };
}

let corePromise = null;
function loadCore() {
  if (corePromise) return corePromise;
  prepareEnvironment();
  const factory = require(coreDirectory + 'ffmpeg-core.js');
  const wasmBinary = readFileSync(wasmPath);
  corePromise = factory({
    print: () => {},
    printErr: () => {},
    locateFile: path => (path.endsWith('.wasm') ? wasmPath : path),
    wasmBinary
  }).then(async core => {
    await core.ready;
    return core;
  });
  return corePromise;
}

export class FFmpeg {
  constructor() {
    this.listeners = new Map();
    this.logs = [];
    this.core = null;
  }

  on(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(listener);
  }

  off(type, listener) {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type, payload) {
    for (const listener of this.listeners.get(type) || []) listener(payload);
  }

  async load() {
    const core = await loadCore();
    this.core = core;
    core.setLogger(entry => {
      const message = typeof entry === 'string' ? entry : (entry?.message ?? String(entry));
      this.logs.push(message);
      if (this.logs.length > 200) this.logs.shift();
      this.emit('log', { type: 'stderr', message });
    }, 0);
    return true;
  }

  // The core prepends its own "./ffmpeg -nostdin -y", so arguments are passed
  // straight through, exactly as @ffmpeg/ffmpeg does.
  async exec(args, duration) {
    if (!this.core) await this.load();
    const list = Array.isArray(args) ? args : [args];
    this.core.reset();
    this.core.setTimeout(typeof duration === 'number' && duration > 0 ? duration : -1);
    const code = this.core.exec(...list);
    this.core.reset();
    return code;
  }

  async writeFile(path, data) {
    if (!this.core) await this.load();
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.core.FS.writeFile(path, bytes);
  }

  async readFile(path) {
    if (!this.core) await this.load();
    return this.core.FS.readFile(path, { encoding: 'binary' });
  }

  async deleteFile(path) {
    if (!this.core) await this.load();
    this.core.FS.unlink(path);
  }

  async createDir(path) {
    if (!this.core) await this.load();
    this.core.FS.mkdir(path);
  }

  terminate() {
    this.core = null;
  }
}

export async function fetchFile(source) {
  if (source instanceof Uint8Array) return source;
  if (typeof source.arrayBuffer === 'function') return new Uint8Array(await source.arrayBuffer());
  throw new Error('fetchFile with a URL is not supported in the Node harness');
}

// Shared by the harness scripts: write bytes, read them back, list the size.
export function bytesOfString(text) {
  return new TextEncoder().encode(text);
}
