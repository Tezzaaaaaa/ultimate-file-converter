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
globalThis.postMessage = m => channel.port1.postMessage(m);
globalThis.importScripts = () => { throw new Error('no importScripts'); };
await import(workerUrl);
await globalThis.self.onmessage({ data: { id: 0, type: 'LOAD', data: { coreURL: coreUrl, wasmURL: wasmUrl } } });
console.log('loaded');
let nextId = 1;
const call = (type, data) => new Promise((resolve) => {
  const id = nextId++;
  const onMessage = m => {
    if (m.id !== id) return;
    channel.port1.off('message', onMessage);
    resolve({ type: m.type, data: m.data });
  };
  channel.port1.on('message', onMessage);
  channel.port1.postMessage({ id, type, data });
});
const exec = await Promise.race([call('EXEC', { args: ['-hide_banner','-y','-f','lavfi','-i','testsrc=size=320x240:duration=1','-frames:v','1','/out.png'] }) , new Promise(r=>setTimeout(()=>r('TIMEOUT'),20000))]);
console.log('EXEC ->', exec.type, exec.data);
const read = await call('READ_FILE', { path: '/out.png', encoding: 'binary' });
console.log('READ ->', read.type, 'bytes', read.data?.length);
const write = await call('WRITE_FILE', { path: '/copy.png', data: read.data });
console.log('WRITE ->', write.type, write.data);
process.exit(0);
