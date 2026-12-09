import { MessageChannel } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
const coreDir = '/home/user/ultimate-file-converter/node_modules/@ffmpeg/core/dist/umd/';
const coreUrl = pathToFileURL(coreDir + 'ffmpeg-core.js').href;
const wasmUrl = pathToFileURL(coreDir + 'ffmpeg-core.wasm').href;
const workerUrl = pathToFileURL('/home/user/ultimate-file-converter/node_modules/@ffmpeg/ffmpeg/dist/esm/worker.js').href;
const wasmBase64 = readFileSync(coreDir + 'ffmpeg-core.wasm').toString('base64');
registerHooks({ load(url, ctx, next) {
  if (url === coreUrl) {
    const src = readFileSync(coreDir + 'ffmpeg-core.js', 'utf8') +
      '\nexport default (function(){var __f = createFFmpegCore; return async function(cfg){cfg=Object.assign({},cfg||{});' +
      'if(!cfg.wasmBinary){cfg.wasmBinary=Uint8Array.from(atob(' + JSON.stringify(wasmBase64) + '),c=>c.charCodeAt(0));}' +
      'return __f(cfg);};})();';
    return { format: 'module', source: src, shortCircuit: true };
  }
  return next(url, ctx);
}});
const channel = new MessageChannel();
globalThis.self = globalThis;
globalThis.location = { href: workerUrl, origin: 'http://localhost' };
globalThis.postMessage = m => { console.log('OUT', m.type, JSON.stringify(m.data).slice(0,120)); channel.port1.postMessage(m); };
globalThis.importScripts = () => { throw new Error('no importScripts'); };
await import(workerUrl);
await globalThis.self.onmessage({ data: { id: 0, type: 'LOAD', data: { coreURL: coreUrl, wasmURL: wasmUrl } } });
console.log('loaded; sending EXEC');
const p = globalThis.self.onmessage({ data: { id: 1, type: 'EXEC', data: { args: ['-hide_banner','-y','-f','lavfi','-i','testsrc=size=320x240:duration=1','-frames:v','1','/out.png'] } } });
p.then(() => console.log('EXEC handler resolved'), e => console.log('EXEC handler threw', e?.message));
setTimeout(() => process.exit(0), 30000);
