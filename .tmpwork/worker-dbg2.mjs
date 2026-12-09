import { MessageChannel } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
const coreDir = '/home/user/ultimate-file-converter/node_modules/@ffmpeg/core/dist/umd/';
const coreUrl = pathToFileURL(coreDir + 'ffmpeg-core.js').href;
const wasmUrl = pathToFileURL(coreDir + 'ffmpeg-core.wasm').href;
const workerUrl = pathToFileURL('/home/user/ultimate-file-converter/node_modules/@ffmpeg/ffmpeg/dist/esm/worker.js').href;
registerHooks({ load(url, ctx, next) {
  if (url === coreUrl) {
    const src = readFileSync(coreDir + 'ffmpeg-core.js', 'utf8') + '\nexport default (typeof createFFmpegCore !== "undefined" ? createFFmpegCore : globalThis.createFFmpegCore);\n';
    console.log('HOOK: serving core as ESM');
    return { format: 'module', source: src, shortCircuit: true };
  }
  return next(url, ctx);
}});
const channel = new MessageChannel();
globalThis.self = globalThis;
globalThis.location = { href: workerUrl, origin: 'http://localhost' };
globalThis.postMessage = m => { console.log("WORKER -> main:", m.type, JSON.stringify(m.data).slice(0,300)); channel.port1.postMessage(m); };
globalThis.importScripts = () => { throw new Error('no importScripts'); };
await import(workerUrl);
console.log('worker module imported, handler:', typeof globalThis.self.onmessage);
channel.port1.on('message', m => console.log('MAIN <- worker:', m.type, m.data));
setTimeout(() => {
  console.log('sending LOAD');
  globalThis.self.onmessage({ data: { id: 0, type: 'LOAD', data: { coreURL: coreUrl, wasmURL: wasmUrl } } })
    .then(() => console.log('LOAD resolved'))
    .catch(e => console.log('LOAD rejected:', e?.message));
}, 100);
setTimeout(() => { console.log('done waiting'); process.exit(0); }, 15000);
