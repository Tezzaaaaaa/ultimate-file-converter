// The canvas image path, executed for real.
//
// Image shrinking is the most used path in the tool and the hardest to check
// without a browser: it decodes with createImageBitmap, resamples on a canvas,
// and encodes through canvas.toBlob. Here the canvas is backed by the bundled
// FFmpeg (tests/support/canvas-node.mjs), so `shrinkImage` and the orchestrator
// around it run unchanged and their output is a genuine JPEG or PNG that can be
// measured and re-decoded.
//
// The point is behaviour, not pixel equality: does a photograph come out smaller,
// does a target size get honoured, is a screenshot kept lossless, and is a
// failure explained rather than silently returning the original.

import { installCanvasShim } from './support/canvas-node.mjs';

let checks = 0;
let failures = 0;
function check(ok, label) {
  checks++;
  if (ok) return;
  failures++;
  console.error('FAIL: ' + label);
}

const { ffmpeg, Canvas } = installCanvasShim();

// Build a real encoded image with FFmpeg and wrap it as a File, which is what
// the interface hands over.
let counter = 0;
async function makeImage({ width = 1400, height = 1000, type = 'jpg', source = 'testsrc2' } = {}) {
  const path = '/fixture-' + (++counter) + '.' + type;
  await ffmpeg.exec(['-hide_banner', '-y', '-f', 'lavfi',
    '-i', source + '=size=' + width + 'x' + height + ':duration=1',
    '-frames:v', '1',
    ...(type === 'jpg' ? ['-c:v', 'mjpeg', '-q:v', '2', '-huffman', '0', '-f', 'mjpeg'] : ['-c:v', 'png']),
    path]);
  const bytes = await ffmpeg.readFile(path);
  const mime = type === 'jpg' ? 'image/jpeg' : 'image/png';
  return { file: new File([bytes], 'photo.' + type, { type: mime }), bytes };
}

async function inspect(blob) {
  await ffmpeg.writeFile('/inspect.bin', new Uint8Array(await blob.arrayBuffer()));
  const info = [];
  const listener = ({ message }) => info.push(message);
  ffmpeg.on('log', listener);
  await ffmpeg.exec(['-hide_banner', '-i', '/inspect.bin']);
  ffmpeg.off('log', listener);
  const text = info.join('\n');
  const dims = /(\d{2,5})x(\d{2,5})/.exec(text);
  return {
    width: dims ? Number(dims[1]) : 0,
    height: dims ? Number(dims[2]) : 0,
    codec: /\bVideo:\s*([a-z0-9_]+)/i.exec(text)?.[1] || '',
    decodes: /Duration:/.test(text)
  };
}

const { shrinkImage } = await import('../src/shrink/shrink-image.js');
const { imageTarget } = await import('../src/shrink/shrink.js');
const { shrinkFile } = await import('../src/shrink/shrink-file.js');

/* ------------------------------------------------------- a photograph ----- */

const photo = await makeImage({ width: 1400, height: 1000, type: 'jpg' });
const target = imageTarget({ width: 1400, height: 1000, preset: 'balanced' });
const photoResult = await shrinkImage(photo.file, target, { mime: 'image/jpeg' });

check(Boolean(photoResult.blob), 'a JPEG photograph is re-encoded' + (photoResult.blob ? '' : ' (' + photoResult.reason + ')'));
check(photoResult.blob.size < photo.file.size, 'the photograph is smaller (' + photo.file.size + ' to ' + photoResult.blob?.size + ' bytes)');
check(photoResult.blob.type === 'image/jpeg', 'the result is a JPEG, matching what was asked for');
check(photoResult.width <= 1400 && photoResult.height <= 1000, 'the image is not upscaled (' + photoResult.width + 'x' + photoResult.height + ')');
check(photoResult.scale === undefined || photoResult.width === Math.round(1400 * 0.7) || photoResult.width < 1400,
  'the balanced preset downsizes as well as re-encodes');

const photoInfo = await inspect(photoResult.blob);
check(photoInfo.codec === 'mjpeg' || photoInfo.codec === 'jpeg2000', 'the encoded JPEG decodes as a JPEG, got ' + photoInfo.codec);
check(photoInfo.decodes, 'the encoded JPEG reopens with a readable header');
check(photoInfo.width === photoResult.width && photoInfo.height === photoResult.height,
  'the decoded size matches what the result claims (' + photoInfo.width + 'x' + photoInfo.height + ')');

/* --------------------------------------------------------- a target size --- */

// A firm target is the case where the quality walk has to actually walk down.
const small = await shrinkImage(photo.file, target, { mime: 'image/jpeg', targetBytes: 45000 });
check(Boolean(small.blob), 'a 45 KB target produces a result');
check(small.blob.size <= 45000, 'the result honours the 45 KB target (' + small.blob?.size + ' bytes)');
check(small.blob.size < photoResult.blob.size, 'hitting a small target costs more than the preset pass alone');
check(small.width <= photoResult.width, 'the target was reached by giving up quality or pixels, not by both growing');

/* ------------------------------------------------------- a screenshot ------ */

// Flat colour and text is what a screenshot is: it must stay PNG, because JPEG
// would put a halo around every glyph.
const shot = await makeImage({ width: 1200, height: 900, type: 'png', source: 'smptehdbars' });
const shotTarget = imageTarget({ width: 1200, height: 900, preset: 'strong' });
const shotResult = await shrinkImage(shot.file, shotTarget, { mime: 'image/png' });
check(Boolean(shotResult.blob), 'a PNG is shrunk losslessly when it can be');
check(shotResult.blob.type === 'image/png', 'a PNG source stays PNG, so text keeps its edges');
const shotInfo = await inspect(shotResult.blob);
check(shotInfo.decodes && shotInfo.width <= 1200, 'the lossless result reopens at a sane size (' + shotInfo.width + 'x' + shotInfo.height + ')');
check(shotResult.width / shotResult.height > 1.28 && shotResult.width / shotResult.height < 1.38,
  'the aspect ratio survives the resize (' + (shotResult.width / shotResult.height).toFixed(3) + ')');

/* ----------------------------------------------- the orchestrator's rules --- */

// A PNG that is already as compact as it can be must be refused by the
// orchestrator, with the reason the interface shows. A flat two-colour image
// cannot be beaten losslessly, and turning it into a JPEG would be a poor trade,
// so the honest answer is to leave it alone.
await ffmpeg.exec(['-hide_banner', '-y', '-f', 'lavfi', '-i', 'color=c=0x335577:s=40x40:d=1',
  '-frames:v', '1', '-c:v', 'png', '/flat.png']);
const flat = new File([await ffmpeg.readFile('/flat.png')], 'flat.png', { type: 'image/png' });
const flatResult = await shrinkFile(flat, { preset: 'balanced' });
check(flatResult.blob === null, 'an already-compact PNG is not offered as a "shrunk" file');
check(/smaller|already|difference|efficient|not worth/i.test(flatResult.reason || ''),
  'the refusal explains itself: ' + flatResult.reason);

// An unreadable file must be refused with a sentence, not an exception.
const broken = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])], 'broken.jpg', { type: 'image/jpeg' });
const brokenResult = await shrinkFile(broken, { preset: 'balanced' });
check(brokenResult.blob === null && typeof brokenResult.reason === 'string' && brokenResult.reason.length > 10,
  'a damaged image is refused with a sentence: ' + brokenResult.reason);

// The PNG-or-JPEG choice, through the orchestrator, with a photo that is saved as
// PNG. Chromium showed this exact case coming back as a 17%-smaller PNG while
// being named .jpg: the lossless pass reached the fallback's threshold, the JPEG
// pass was not attempted, and the file kept the JPEG name it was given. A PNG
// photograph must be offered as a JPEG.
const pngPhotoFile = await makeImage({ width: 1400, height: 1000, type: 'png' });
const pngPhotoResult = await shrinkFile(pngPhotoFile.file, { preset: 'balanced' });
check(pngPhotoResult.blob?.type === 'image/jpeg',
  'a PNG photograph is offered as a JPEG, not as a barely-smaller PNG' +
    (pngPhotoResult.blob?.type === 'image/png' ? ' (' + pngPhotoResult.blob.size + ' bytes, note: ' + pngPhotoResult.note + ')' : ''));
if (pngPhotoResult.blob?.type === 'image/png') {
  check(/JPEG copy was tried/.test(pngPhotoResult.note || ''),
    'if a PNG is kept anyway, the note says the JPEG copy was tried: ' + pngPhotoResult.note);
}
check(pngPhotoResult.name.endsWith('.jpg'), 'and its name says so: ' + pngPhotoResult.name);
check(!/\(was 0 x 0\)/.test(pngPhotoResult.note || ''), 'the note still names the real source size: ' + pngPhotoResult.note);

// The orchestrator must also accept what it should: a real photo through the
// whole path, with the preset chosen and a name that keeps its extension.
const bigPhoto = await makeImage({ width: 1600, height: 1200, type: 'jpg' });
const fullResult = await shrinkFile(bigPhoto.file, { preset: 'strong' });
check(Boolean(fullResult.blob), 'a large JPEG goes through the whole pipeline' + (fullResult.blob ? '' : ' (' + fullResult.reason + ')'));
check(fullResult.blob.size < bigPhoto.file.size, 'the pipeline result is smaller (' + bigPhoto.file.size + ' to ' + fullResult.blob?.size + ' bytes)');
check(fullResult.name === 'photo.jpg', 'the download keeps a name that matches its format, got ' + fullResult.name);
check(/JPEG|PNG|WebP/.test(fullResult.method || ''), 'the result says how it was encoded: ' + fullResult.method);
// The note must name the real source size. It said "was 0 x 0" in Chromium, where
// a closed ImageBitmap reports nothing; the shim now closes the same way.
check(!/\(was 0 x 0\)/.test(fullResult.note || ''), 'the note never claims the source was 0 x 0: ' + fullResult.note);
check(/was 1600 x 1200/.test(fullResult.note || ''), 'the note names the true original size: ' + fullResult.note);
check(fullResult.outcome?.shrunk === true && fullResult.outcome.ratio > 0.05, 'the saving passes the 5% gate (' + Math.round((fullResult.outcome?.ratio || 0) * 100) + '%)');

// A PNG photograph is the awkward case. When the lossless pass gains little, the
// photo must be offered as a JPEG instead, and the note must say why.
const pngPhoto = await makeImage({ width: 1400, height: 1000, type: 'png' });
const pngResult = await shrinkFile(pngPhoto.file, { preset: 'balanced' });
check(Boolean(pngResult.blob), 'a PNG photograph is still shrunk' + (pngResult.blob ? '' : ' (' + pngResult.reason + ')'));
if (pngResult.blob.type === 'image/jpeg') {
  check(/saved as PNG/i.test(pngResult.note || ''), 'the note tells the user why the format changed: ' + pngResult.note);
} else {
  // A picture that compresses well as PNG is allowed to stay PNG; what must never
  // happen is a "shrunk" file that is barely smaller than the original.
  check(pngResult.blob.type === 'image/png' && pngResult.outcome.ratio >= 0.05,
    'a PNG that stays PNG still clears the 5% gate (' + Math.round(pngResult.outcome.ratio * 100) + '%)');
}

/* ------------------------------------------------------ honest refusals ----- */

// A browser that refuses to encode must produce a sentence, not the word
// "decode". The two failures are different and a user can act on only one.
{
  const { shrinkImage } = await import('../src/shrink/shrink-image.js');
  const photo = await makeImage({ width: 300, height: 200, type: 'jpg' });

  // Every encode refused: the reason must name encoding, not decoding.
  const realDocument = globalThis.document;
  globalThis.document = {
    createElement: () => {
      const canvas = new Canvas();
      // A browser that will not produce a blob for this content.
      canvas.toBlob = callback => callback(null);
      return canvas;
    }
  };
  const refused = await shrinkImage(photo.file, imageTarget({ width: 300, height: 200, preset: 'balanced' }), { mime: 'image/jpeg' });
  globalThis.document = realDocument;
  check(refused.blob === null, 'an image the browser refuses to encode is not offered');
  check(/encode/i.test(refused.reason || ''), 'the refusal says the encode failed, not that the image could not be decoded: ' + refused.reason);
  check(!/decod/i.test(refused.reason || ''), 'the refusal does not misattribute an encode failure to a decode error');
}

// A bitmap that reports no size still has the target's dimensions to work from,
// which is why the orchestrator measures the image before handing it over. With
// neither source of dimensions there is nothing to draw, and the failure has to
// be a sentence rather than a blank image.
{
  const { shrinkImage } = await import('../src/shrink/shrink-image.js');
  const realBitmap = globalThis.createImageBitmap;
  const photo = await makeImage({ width: 200, height: 100, type: 'jpg' });
  globalThis.createImageBitmap = async () => ({ width: 0, height: 0, close() {} });
  const result = await shrinkImage(photo.file, { width: 0, height: 0, quality: 0.78, minQuality: 0.62, scale: 1 }, { mime: 'image/jpeg' });
  globalThis.createImageBitmap = realBitmap;
  check(result.blob === null, 'an image with no dimensions from either source is not offered');
  check(/size/i.test(result.reason || ''), 'the refusal names the missing size: ' + result.reason);
}

/* --------------------------------------------------------------- report --- */

if (failures) {
  console.error('\n' + failures + ' of ' + checks + ' image checks failed.');
  process.exit(1);
}
console.log('PASS: all ' + checks + ' image checks succeeded.');
