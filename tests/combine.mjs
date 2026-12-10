// Combine against the real bundled FFmpeg: every output format, many frames,
// mixed durations. Frames are stub PNGs made by FFmpeg itself.
import { FFmpeg } from './support/ffmpeg-node.mjs';
import { combineImages, setLastDelay, planOutput, buildConcatList, frameDurations, checkBudget } from '../src/combine/combine.js';
import { placeImage } from '../src/combine/combine-render.js';

let failures = 0;
const check = (name, ok, detail = '') => { if (!ok) failures++; console.log((ok ? 'PASS: ' : 'FAIL: ') + name + (ok ? '' : ' ' + detail)); };

// pure
const p = planOutput({ width: 4000, height: 3000 }, { format: 'mp4' });
check('auto size capped and even', p.width === 1280 && p.height === 960 && p.width % 2 === 0);
check('gif auto cap 720', planOutput({ width: 1000, height: 500 }, {}).width === 720);
check('width only keeps aspect', planOutput({ width: 200, height: 100 }, { width: 100 }).height === 50);
check('video forces even', planOutput({ width: 101, height: 51 }, { format: 'webm', width: 101, height: 51 }).width % 2 === 0);
check('transparent dropped for video', planOutput({ width: 64, height: 64 }, { format: 'mp4', background: 'transparent' }).transparent === false);
check('durations default', frameDurations(3, 500, [100]).join() === '100,500,500');
check('concat repeats last', buildConcatList(['a', 'b'], [100, 200]).trim().split('\n').length === 5);
let threw = false; try { checkBudget(601, 16, 16); } catch { threw = true; }
check('frame limit', threw);
const c = placeImage(200, 100, 100, 100, 'cover');
check('cover fills', c.h === 100 && c.w === 200 && c.x === -50);
check('contain fits', placeImage(200, 100, 100, 100, 'contain').h === 50);

// real engine
const ffmpeg = new FFmpeg();
await ffmpeg.load();
let n = 0;
const colours = ['red', 'green', 'blue', 'yellow', 'cyan', 'magenta', 'white'];
async function renderFrame(file, plan) {
  const name = 'stub' + (n++) + '.png';
  await ffmpeg.exec(['-f', 'lavfi', '-i', `color=c=${file.colour}:s=${plan.width}x${plan.height}`, '-frames:v', '1', name]);
  const data = await ffmpeg.readFile(name);
  await ffmpeg.deleteFile(name);
  return data;
}
const measure = async () => ({ width: 160, height: 90 });
const items = colours.map((colour, i) => ({ file: { name: 'img' + i + '.jpg', colour }, ms: i === 0 ? 1000 : undefined }));
items[6].ms = 3000; // last frame hold
const be = (d, i) => ((d[i] << 24) | (d[i + 1] << 16) | (d[i + 2] << 8) | d[i + 3]) >>> 0;
function delaysOf(fmt, d) {
  const out = [];
  if (fmt === 'gif') for (let i = 0; i < d.length - 7; i++) if (d[i] === 0x21 && d[i + 1] === 0xf9 && d[i + 2] === 4) out.push((d[i + 4] | (d[i + 5] << 8)) * 10);
  if (fmt === 'apng') for (let i = 8; i + 12 <= d.length;) { const len = be(d, i); if (String.fromCharCode(...d.slice(i + 4, i + 8)) === 'fcTL') out.push(Math.round(1000 * ((d[i + 28] << 8 | d[i + 29]) / (d[i + 30] << 8 | d[i + 31])))); i += 12 + len; }
  if (fmt === 'webp') for (let i = 12; i + 8 <= d.length;) { const len = d[i + 4] | d[i + 5] << 8 | d[i + 6] << 16 | d[i + 7] << 24; if (String.fromCharCode(...d.slice(i, i + 4)) === 'ANMF') out.push(d[i + 20] | d[i + 21] << 8 | d[i + 22] << 16); i += 8 + len + (len & 1); }
  return out;
}
const magic = {
  gif: b => String.fromCharCode(...b.slice(0, 3)) === 'GIF',
  apng: b => String.fromCharCode(...b.slice(1, 4)) === 'PNG',
  webp: b => String.fromCharCode(...b.slice(8, 12)) === 'WEBP',
  mp4: b => String.fromCharCode(...b.slice(4, 8)) === 'ftyp',
  webm: b => b[0] === 0x1a && b[1] === 0x45
};
for (const format of Object.keys(magic)) {
  try {
    const r = await combineImages(items, { format, frameMs: 200, width: 160 }, { renderFrame, measure, ffmpeg });
    check(format + ' built (' + r.bytes.length + ' B, ' + r.frames + ' frames)', magic[format](r.bytes) && r.frames === 7 && r.name === 'img0-combined.' + r.name.split('.').pop());
    if (['gif', 'apng', 'webp'].includes(format)) {
      const d = delaysOf(format, r.bytes);
      check(format + ' has 7 frames with right delays', d.length === 7 && d[0] === 1000 && d[1] === 200 && d[6] === 3000, d.join());
    }
  } catch (e) { check(format + ' built', false, e.message); }
}
ffmpeg.terminate();
if (failures) { console.log('FAIL: ' + failures); process.exit(1); }
console.log('PASS: all combine checks succeeded.');
