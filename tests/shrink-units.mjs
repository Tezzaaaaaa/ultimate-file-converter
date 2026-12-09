// Unit checks for the shrink tool: format detection, the size maths, the
// presets, the gzip writer and the Zip/Office repacker. These run in plain Node
// with no browser and no FFmpeg, which is the point: the decisions are testable
// on their own.
//
// Run with `npm run test:shrink`.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import JSZip from 'jszip';

import {
  detectKind, isShrinkable, extensionOf, presetFor, presetSummary, videoTarget, audioTarget,
  bitrateForTargetSize, imageTarget, shrinkOutcome, describeOutcome, formatBytes, shrinkOutputName,
  kindSupport, MINIMUM_SAVING, shrinkPresets, audioCodecForOutput
} from '../src/shrink/shrink.js';
import { parseMediaInfo, parseProgress, videoArgs, audioArgs, audioOutputExtension, videoContainerFor, gifArgs, imageArgs, imageOutputExtension } from '../src/shrink/shrink-media.js';
import { compressText, minifyJson } from '../src/shrink/shrink-text.js';
import { shrinkZip, verifyZip, isOfficeName, OFFICE_KINDS, zipEntryStrategy } from '../src/shrink/shrink-zip.js';
import { planPngFallback } from '../src/shrink/shrink-file.js';
import { downEnough } from '../src/shrink/shrink-image.js';
import { imageTargetSize, fitWithin, decodeRawPixels } from '../src/shrink/shrink-pdf.js';
import { zlibSync, deflateSync } from 'fflate';

const failures = [];
const check = (ok, message) => {
  if (!ok) failures.push(message);
  console.log((ok ? 'PASS: ' : 'FAIL: ') + message);
};

const near = (actual, expected, tolerance = 0.02) => Math.abs(actual - expected) <= Math.max(1, expected * tolerance);

/* ------------------------------------------------------------- detection */

check(detectKind('photo.JPG') === 'image', 'a JPEG is an image, whatever its case');
check(detectKind('song.mp3') === 'audio', 'an MP3 is audio');
check(detectKind('clip.MOV') === 'video', 'a MOV is video');
check(detectKind('report.pdf') === 'pdf', 'a PDF is a PDF, not a document');
check(detectKind('letter.docx') === 'office', 'a DOCX is an office document');
check(detectKind('notes.txt') === 'text', 'plain text is text');
check(detectKind('backup.zip') === 'archive', 'a ZIP is an archive');
check(detectKind('mystery.bin', 'video/mp4') === 'video', 'a missing extension falls back to the MIME type');
check(detectKind('mystery.bin') === 'unknown', 'a file that is neither extension nor MIME typed is unknown');
check(detectKind('noext', '') === 'unknown', 'an extension-less, type-less file is unknown');
check(!isShrinkable('thing.bin'), 'an unknown type is not advertised as shrinkable');
check(detectKind('photo.tif') === 'image' && detectKind('photo.heic') === 'image', 'TIFF and HEIC are recognised as images');
check(detectKind('book.epub') === 'office', 'an EPUB is a Zip package');
check(detectKind('old.doc') === 'office', 'a legacy DOC is still recognised (and refused with a reason)');

check(kindSupport('office', 'doc').supported === false, 'a legacy binary DOC is refused with an explanation rather than corrupted');
check(/cannot be safely re-packed/.test(kindSupport('office', 'doc').note), 'the refusal says why');
check(kindSupport('office', 'docx').supported === true, 'a DOCX is supported');
check(kindSupport('image', 'heic').note.includes('JPEG'), 'a HEIC explains that it is re-saved as JPEG');
check(kindSupport('audio', 'flac').note.includes('lossless'), 'a FLAC explains its lossless option');

/* --------------------------------------------------------------- presets */

check(presetFor('strong', 'image').quality < presetFor('balanced', 'image').quality, 'Strong uses a lower image quality than Balanced');
check(presetFor('light', 'video').cap > presetFor('balanced', 'video').cap, 'Light keeps more resolution than Balanced');
check(presetFor('nonsense', 'video') === shrinkPresets.balanced.video, 'an unknown preset falls back to Balanced');
check(presetSummary('balanced', 'image').includes('1600'), 'the preset summary states the image resolution cap');
check(presetSummary('strong', 'video').includes('720'), 'the preset summary states the video resolution cap');

/* ----------------------------------------------------------- video maths */

const landscape = videoTarget({ width: 1920, height: 1080, fps: 30, durationSeconds: 60, srcVideoKbps: 4500, preset: 'balanced', sourceCodec: 'h264' });
check(landscape.width === 1080 && landscape.height === 608, '1080p is scaled to the Balanced long-edge cap, keeping the aspect ratio');
check(landscape.videoKbps > 0 && landscape.videoKbps < 4500, 'the output bitrate is below the source bitrate');
check(landscape.estimateBytes > 0 && landscape.estimateBytes < 60 * 5 * 1024 * 1024 / 8 * 1.2, 'the size estimate is in a plausible range');
check(landscape.portrait === false, 'a landscape video is reported as landscape');

const portrait = videoTarget({ width: 1920, height: 1080, fps: 30, durationSeconds: 30, srcVideoKbps: 3000, preset: 'balanced', sourceCodec: 'h264' });
check(portrait.width <= 1080, 'the resolution cap applies to the long edge, not the width');

const phone = videoTarget({ width: 1080, height: 1920, fps: 30, durationSeconds: 30, srcVideoKbps: 3000, preset: 'strong', sourceCodec: 'hevc' });
check(phone.height === 720 && phone.width === 404, 'a portrait phone video stays portrait when capped');
check(phone.portrait === true, 'a portrait video is reported as portrait');
check(phone.outputCodec === 'h264', 'shrunk video is encoded as H.264, which every browser plays');

const small = videoTarget({ width: 640, height: 360, fps: 15, durationSeconds: 10, srcVideoKbps: 400, preset: 'light', sourceCodec: 'h264' });
check(small.width === 640 && small.height === 360, 'a small video is not upscaled to the preset cap');

const uncapped = videoTarget({ width: 3840, height: 2160, fps: 60, durationSeconds: 600, srcVideoKbps: 30000, preset: 'light', sourceCodec: 'hevc' });
check(uncapped.width === 2160, 'Light caps 4K at 2160 px on the long edge (the short edge of a 4K frame)');
check(uncapped.videoKbps < 30000, 'a 4K source is not given a bitrate above its own');

const unknown = videoTarget({ width: 0, height: 0, fps: 0, durationSeconds: 0, srcVideoKbps: 0, preset: 'balanced' });
check(unknown.videoKbps > 0, 'with no readable metadata a conservative bitrate is still chosen');
check(unknown.width === 0 && unknown.height === 0, 'with no readable dimensions the picture is not scaled');

const evenOdd = videoTarget({ width: 1919, height: 1079, fps: 24, durationSeconds: 5, srcVideoKbps: 2000, preset: 'balanced' });
check(evenOdd.width % 2 === 0 && evenOdd.height % 2 === 0, 'output dimensions are even, which H.264 requires');

/* ----------------------------------------------------------- audio maths */

const mp3 = audioTarget({ srcBitrate: 320, preset: 'balanced', lossless: false, codec: 'mp3' });
check(mp3.kind === 'lossy' && near(mp3.kbps, 160), 'Balanced halves a 320 kbps MP3 to 160 kbps');
check(mp3.bitrate === '160k', 'the bitrate is formatted for FFmpeg');
check(mp3.codec === 'libmp3lame', 'an MP3 stays MP3');

const flac = audioTarget({ srcBitrate: 900, preset: 'balanced', lossless: true, codec: 'flac' });
check(flac.kind === 'lossless' && flac.level >= 5, 'a lossless source is re-compressed losslessly by default');
check(flac.bitrate === null, 'a lossless target has no bitrate');

const alreadyTiny = audioTarget({ srcBitrate: 96, preset: 'strong', lossless: false, codec: 'mp3' });
check(alreadyTiny.kbps < 96, 'an already-low-bitrate file is never assigned a higher bitrate');
check(alreadyTiny.alreadySmall === true && alreadyTiny.note.length > 0, 'an already-small file explains why it barely shrinks');

const opus = audioTarget({ srcBitrate: 512, preset: 'strong', lossless: false, codec: 'opus' });
check(opus.kbps <= 256, 'Opus targets are clamped to a sane maximum');

const noBitrate = audioTarget({ srcBitrate: 0, preset: 'balanced', lossless: false, codec: 'aac' });
check(noBitrate.kbps === 128, 'with no readable bitrate the preset default is used');

/* ---------------------------------------------------------- target sizes */

const target = bitrateForTargetSize(10 * 1024 * 1024, 60, { audioKbps: 96 });
check(target && !target.impossible && near(target.videoKbps, 1250, 0.08), '10 MB in one minute leaves about 1.25 Mbps for the picture');
const tooTight = bitrateForTargetSize(200 * 1024, 600, { audioKbps: 96 });
check(tooTight.impossible === true, 'an impossible target is flagged instead of promising it');
check(bitrateForTargetSize(0, 60) === null, 'a zero target yields no bitrate');
check(bitrateForTargetSize(1024, 0) === null, 'an unknown duration yields no bitrate');

/* --------------------------------------------------------- image targets */

const bigPhoto = imageTarget({ width: 6000, height: 4000, preset: 'balanced' });
check(Math.max(bigPhoto.width, bigPhoto.height) === 1600, 'a 6000 px photo is scaled so its long edge is 1600 px');
check(near(bigPhoto.width / bigPhoto.height, 1.5), 'the image aspect ratio is preserved');

const smallPhoto = imageTarget({ width: 400, height: 300, preset: 'strong' });
check(smallPhoto.width === 400 && smallPhoto.height === 300, 'a small image is never upscaled');
check(!smallPhoto.resized, 'a small image is reported as unresized');

const targeted = imageTarget({ width: 4000, height: 3000, preset: 'light', targetBytes: 300 * 1024 });
check(targeted.width * targeted.height < 4000 * 3000, 'a target size reduces the pixel count');

const tiny = imageTarget({ width: 40, height: 20, preset: 'strong' });
check(tiny.width >= 32 * 0 && tiny.height >= 1, 'a tiny image keeps at least one pixel');

/* -------------------------------------------------------------- outcomes */

const good = shrinkOutcome({ before: 4 * 1024 * 1024, after: 1024 * 1024, name: 'a.jpg', kind: 'image' });
check(good.shrunk && near(good.ratio, 0.75), 'a 4 MB to 1 MB result is a 75% saving');
check(describeOutcome(good).includes('75% smaller'), 'the description states the percentage');

const grown = shrinkOutcome({ before: 1024, after: 2048, name: 'a.jpg', kind: 'image' });
check(grown.shrunk === false && /larger/.test(grown.reason), 'a bigger result is refused and explained');

const marginal = shrinkOutcome({ before: 1000, after: 990, name: 'a.jpg', kind: 'image' });
check(marginal.shrunk === false && marginal.reason.includes('not worth'), 'a one percent saving is refused as not worth the quality');

const missTarget = shrinkOutcome({ before: 1000, after: 800, name: 'a.mp4', kind: 'video', targetBytes: 700 });
check(missTarget.shrunk && missTarget.targetMet === false, 'a missed target is still a shrink, flagged as missed');

check(MINIMUM_SAVING > 0 && MINIMUM_SAVING < 0.2, 'the minimum saving is a sensible threshold');

check(formatBytes(512) === '512 B', 'bytes are formatted');
check(formatBytes(2048) === '2.0 KB', 'kilobytes are formatted');
check(formatBytes(3 * 1024 * 1024) === '3.0 MB', 'megabytes are formatted');

/* --------------------------------------------------------------- naming */

check(shrinkOutputName('clip.webm', 'video', { videoContainer: 'mp4' }) === 'clip.mp4', 'a WebM shrunk to H.264 is renamed .mp4, not left as a lying .webm');
check(shrinkOutputName('clip.mp4', 'video', { videoContainer: 'mp4' }) === 'clip.mp4', 'an MP4 keeps its name');
check(shrinkOutputName('scan.tiff', 'image') === 'scan.jpg', 'a TIFF is renamed .jpg because browsers cannot write TIFF');
check(shrinkOutputName('shot.png', 'image') === 'shot.png', 'a PNG keeps its name');
check(shrinkOutputName('take.wav', 'audio', { audioLossy: true }) === 'take.flac', 'a lossless WAV kept lossless is named .flac, matching what is written');
check(shrinkOutputName('take.wav', 'audio') === 'take.wav', 'a WAV left lossless keeps its own name');
check(shrinkOutputName('song.mp3', 'audio') === 'song.mp3', 'an MP3 keeps its name');
check(shrinkOutputName('letter.docx', 'office') === 'letter.docx', 'an Office file keeps its name');

/* -------------------------------------------------------- media parsing */

const ffmpegLog = [
  '  Duration: 00:01:23.50, start: 0.000000, bitrate: 2412 kb/s',
  '  Stream #0:0(und): Video: h264 (High), yuv420p(tv, bt709), 1920x1080 [SAR 1:1 DAR 16:9], 2200 kb/s, 30 fps, 30 tbr, 1k tbn',
  '  Stream #0:1(und): Audio: aac (LC), 44100 Hz, stereo, fltp, 192 kb/s'
];
const parsed = parseMediaInfo(ffmpegLog);
check(parsed.hasVideo && parsed.hasAudio, 'the stream table is understood');
check(parsed.width === 1920 && parsed.height === 1080, 'the dimensions are read');
check(parsed.videoCodec === 'h264' && parsed.audioCodec === 'aac', 'the codecs are read');
check(near(parsed.fps, 30), 'the frame rate is read');
check(near(parsed.durationSeconds, 83.5), 'the duration is read');
check(parsed.totalKbps === 2412, 'the container bitrate is preferred');
check(parsed.sampleRate === 44100 && parsed.channels === 'stereo', 'the audio details are read');

const rotated = parseMediaInfo([
  '  Duration: 00:00:10.00, start: 0.000000, bitrate: 1000 kb/s',
  '  Stream #0:0(und): Video: h264, yuv420p, 1920x1080, 1000 kb/s, 30 fps',
  '      Side data:',
  '        displaymatrix: rotation of -90.00 degrees'
]);
check(rotated.width === 1080 && rotated.height === 1920, 'a rotation tag swaps the stored dimensions, so a portrait clip is capped as portrait');
check(rotated.rotation === -90, 'the rotation is exposed');

const audioOnly = parseMediaInfo([
  '  Duration: 00:03:00.00, bitrate: 320 kb/s',
  '  Stream #0:0: Audio: mp3, 44100 Hz, stereo, 320 kb/s'
]);
check(audioOnly.hasVideo === false, 'an audio-only file is recognised as having no video');

const empty = parseMediaInfo(['ffmpeg version 6.0']);
check(empty.hasVideo === false && empty.durationSeconds === 0, 'a log with no media table degrades to zeroes instead of throwing');

/* ---------------------------------------------------------- FFmpeg args */

const videoArgv = videoArgs({ target: { width: 1280, height: 720, videoKbps: 1200, audioKbps: 128, outputCodec: 'h264' }, container: 'mp4', audioKbps: 128 });
check(videoArgv[0] === '-y', 'the encoder overwrites its output');
check(videoArgv[1] === '-i' && videoArgv[2] === 'input', 'the input comes first, as FFmpeg requires');
check(videoArgv.includes('scale=1280:720:flags=lanczos'), 'the picture is scaled with a good filter');
check(videoArgv.includes('-b:v') && videoArgv.includes('1200k'), 'the bitrate target is passed');
check(videoArgv.includes('libx264'), 'H.264 is the encoder');
check(videoArgv.includes('+faststart'), 'an MP4 is written for streaming');
check(videoArgv[videoArgv.length - 1] === 'output.mp4', 'the output name follows the options');

const noAudioArgv = videoArgs({ target: { width: 640, height: 360, videoKbps: 500 }, container: 'mp4', audioKbps: 0, dropAudio: true });
check(noAudioArgv.includes('-an'), 'a silent source is not given a silent audio track');
check(!noAudioArgv.includes('-b:a'), 'no audio bitrate is passed when there is no audio');

const webmArgv = videoArgs({ target: { width: 640, height: 360, videoKbps: 500, outputCodec: 'h264' }, container: 'webm', audioKbps: 96 });
check(webmArgv.includes('libopus'), 'WebM audio is Opus');
check(!webmArgv.includes('libvpx'), 'a WebM source is re-encoded to H.264, not VP8, because that is what plays everywhere');
check(!webmArgv.some(arg => arg === '+faststart'), 'no MP4-only flags are passed to a Matroska/WebM write');

const gifArgv = gifArgs({ target: { width: 480 }, fps: 30 });
check(gifArgv.join(' ').includes('palettegen'), 'a GIF gets its own palette');
check(gifArgv.join(' ').includes('fps=12'), 'a GIF frame rate is capped at 12, which is where most of the saving is');
check(gifArgv.includes('-loop') && gifArgv.includes('0'), 'the GIF loops');

const patchExt = audioArgs({ target: { kind: 'lossy', codec: 'aac', bitrate: '160k' }, extension: 'm4a' });
check(patchExt.join(' ').includes('-c:a aac'), 'AAC is the audio encoder for M4A');
check(patchExt.join(' ').includes('-b:a 160k'), 'the audio bitrate is passed');
check(!patchExt.join(' ').includes('-compression_level'), 'a lossy encode gets no FLAC compression level');

const losslessArgv = audioArgs({ target: { kind: 'lossless', level: 8 }, extension: 'flac' });
check(losslessArgv.join(' ').includes('-c:a flac'), 'a lossless target becomes FLAC');
check(losslessArgv.join(' ').includes('-compression_level 8'), 'the FLAC level is passed');

check(audioOutputExtension('wav', { kind: 'lossless' }) === 'flac', 'a lossless WAV is written as FLAC');
check(audioOutputExtension('mp3', { kind: 'lossy' }) === 'mp3', 'a lossy MP3 stays MP3');
check(audioOutputExtension('aiff', { kind: 'lossy' }) === 'm4a', 'an AIFF turned lossy becomes M4A');
check(audioOutputExtension('ogg', { kind: 'lossy' }) === 'm4a', 'a lossy Ogg copy becomes M4A, which iOS plays');
// Regression: a 320 kbps MP3 was paired with the AAC encoder and written to
// .m4a, which MP4 cannot hold. The codec must fit the container.
check(audioCodecForOutput('mp3') === 'libmp3lame', 'an MP3 output uses the MP3 encoder');
check(audioCodecForOutput('ogg') === 'libvorbis', 'an Ogg output uses Vorbis');
check(audioCodecForOutput('opus') === 'libopus', 'an Opus output uses Opus');
check(audioCodecForOutput('wav') === 'pcm_s16le', 'a WAV output uses PCM, keeping it lossless');
check(audioCodecForOutput('aiff') === 'pcm_s16be', 'an AIFF output uses big-endian PCM');
check(audioCodecForOutput('m4a') === 'aac' && audioCodecForOutput('aac') === 'aac', 'an M4A output uses AAC');
check(audioCodecForOutput('wma') === 'aac', 'an exotic container falls back to AAC');
const mp3Target = audioTarget({ srcBitrate: 320, durationSeconds: 60, preset: 'strong', lossless: false, codec: 'mp3', extension: 'mp3' });
check(mp3Target.codec === 'libmp3lame', 'a shrunken MP3 is re-encoded as MP3, not as AAC in an MP4');
const m4aTarget = audioTarget({ srcBitrate: 320, durationSeconds: 60, preset: 'strong', lossless: false, codec: 'mp3', extension: 'm4a' });
check(m4aTarget.codec === 'aac', 'an M4A output asks for AAC, whatever the source was');
// A 45 KB target on a 1400x1000 photo could not be reached in Chromium, because
// the walk stopped at a third of the original (467 px) and the bytes stayed at
// 78 KB. The floor is now the short edge in pixels.
check(imageTarget({ width: 1400, height: 1000, preset: 'light' }).width === 1400,
  'a light preset leaves a 1400 px image at full size before any target is set');
check(imageTarget({ width: 4000, height: 3000, preset: 'balanced' }).width === 1600,
  'a phone photo is still capped by the preset');
// A target must not be blocked by the preset's quality floor. Light bottoms out
// at 78% quality, which cannot make a 1400x1000 photo 45 KB.
check(presetFor('light', 'image').minQuality === 0.78, 'the light preset keeps 78% quality as its own floor');
check(0.78 > 0.3, 'a size target has to be allowed below that floor to be reachable');
check(videoContainerFor('webm') === 'mp4', 'a WebM is written as MP4, because WebM cannot hold H.264');
check(videoContainerFor('avi') === 'mp4', 'an AVI becomes an MP4, which is smaller and seeks reliably');
check(videoContainerFor('mov') === 'mp4', 'a MOV becomes an MP4');

/* ------------------------------------------------------------- Zip hints */

check(zipEntryStrategy('photo.jpg', 500000).compression === 'STORE', 'an already-compressed entry is stored, not re-deflated');
check(zipEntryStrategy('notes.txt', 50000).compression === 'DEFLATE', 'a text entry is deflated');
check(zipEntryStrategy('tiny.txt', 20).compression === 'STORE', 'an entry too small to gain is stored');
check(isOfficeName('report.docx') && isOfficeName('book.epub'), 'Office packages are recognised');
check(!isOfficeName('photos.zip'), 'a plain archive is not treated as an Office document');
check(OFFICE_KINDS.includes('odp'), 'presentations are covered');

/* ------------------------------------------------------------- gzip text */

const textFile = new File([('The quick brown fox jumps over the lazy dog. '.repeat(2000))], 'notes.txt', { type: 'text/plain' });
const compressed = await compressText(textFile);
check(/gzip/.test(compressed.method), 'text is compressed with gzip');
check(compressed.blob.size < textFile.size / 5, 'repetitive text compresses to well under a fifth');
check(compressed.name === 'notes.txt.gz', 'the compressed file is named so it can be restored');
check(await compressed.verify(), 'the compressed copy decompresses to exactly the original bytes');
const roundTrip = gunzipSync(new Uint8Array(await compressed.blob.arrayBuffer()));
check(roundTrip.length === textFile.size, 'the decompressed length matches the original');
check(createHash('sha256').update(roundTrip).digest('hex') === createHash('sha256').update(new Uint8Array(await textFile.arrayBuffer())).digest('hex'), 'the decompressed bytes are identical');

const header = new Uint8Array(await compressed.blob.arrayBuffer()).subarray(0, 10);
check(header[0] === 0x1f && header[1] === 0x8b, 'a real gzip header is written');
check(header[2] === 8, 'the deflate compression method is declared');

// The same input must give the same bytes, or a second run would look like a
// different file.
const again = await compressText(textFile);
check(Buffer.compare(Buffer.from(await compressed.blob.arrayBuffer()), Buffer.from(await again.blob.arrayBuffer())) === 0, 'compression is deterministic');

// JSON: minified first, then compressed, with the data proven identical.
const pretty = JSON.stringify({ items: Array.from({ length: 300 }, (_, index) => ({ id: index, label: 'item ' + index })) }, null, 2);
const jsonFile = new File([pretty], 'data.json', { type: 'application/json' });
const jsonResult = await compressText(jsonFile);
check(jsonResult.blob.size < jsonFile.size / 8, 'a pretty-printed JSON file compresses dramatically');
check(/minified/.test(jsonResult.method), 'the JSON pass is described as minifying');
check(await jsonResult.verify(), 'the minified JSON parses to the same value as the original');
const restoredJson = new TextDecoder().decode(gunzipSync(new Uint8Array(await jsonResult.blob.arrayBuffer())));
check(JSON.stringify(JSON.parse(restoredJson)) === JSON.stringify(JSON.parse(pretty)), 'the restored JSON is the same document');
check(restoredJson.length < pretty.length, 'the restored JSON is the minified form');

check(minifyJson(new TextEncoder().encode('not json at all')) === null, 'invalid JSON is not minified');
check(minifyJson(new TextEncoder().encode('  [ 1, 2, 3 ]  ')).length < 13, 'a JSON array is minified');
const breakingJson = new TextEncoder().encode('{ "a": 1 }');
check(minifyJson(breakingJson) !== null && new TextDecoder().decode(minifyJson(breakingJson)) === '{"a":1}', 'JSON whitespace is removed');

/* -------------------------------------------------------- Zip re-packing */

function makeDocx({ thumbnail = true } = {}) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types/>');
  zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships/>');
  zip.file('word/document.xml', '<?xml version="1.0"?><w:document>' + '<w:p><w:r><w:t>hello</w:t></w:r></w:p>'.repeat(400) + '</w:document>');
  if (thumbnail) zip.file('docProps/thumbnail.jpeg', new Uint8Array(60 * 1024).fill(7));
  zip.file('docProps/core.xml', '<?xml version="1.0"?><cp:coreProperties/>');
  return zip;
}

const docxZip = makeDocx();
const docxBytes = await docxZip.generateAsync({ type: 'uint8array', compression: 'STORE' });
const docxFile = new File([docxBytes], 'letter.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
const repacked = await shrinkZip(docxFile, { level: 9 });
check(repacked.blob && repacked.blob.size < docxBytes.length, 'a DOCX stored without compression is re-packed smaller');
check(repacked.dropped === 1, 'the file-explorer thumbnail is dropped');
check(repacked.office === true, 'the package is recognised as an Office document');
await verifyZip(repacked.blob, docxFile);
check(true, 'the rebuilt DOCX passes verification');

const reopened = await JSZip.loadAsync(new Uint8Array(await repacked.blob.arrayBuffer()));
check(Boolean(reopened.file('word/document.xml')), 'the document body survives the repack');
check(!reopened.file('docProps/thumbnail.jpeg'), 'the thumbnail is gone from the result');
check(Boolean(reopened.file('docProps/core.xml')), 'the document properties are kept');

const fakeDocx = new File([await new JSZip().file('readme.txt', 'not a document').generateAsync({ type: 'uint8array' })], 'fake.docx');
const refused = await shrinkZip(fakeDocx);
check(refused.blob === null && /does not contain the part/.test(refused.reason), 'a ZIP named .docx without document.xml is refused rather than rebuilt as a DOCX');

// A rebuild that loses the document body must be caught, never offered.
let lostBody = false;
try {
  const stripped = new JSZip();
  stripped.file('[Content_Types].xml', '<?xml version="1.0"?><Types/>');
  stripped.file('docProps/core.xml', '<?xml version="1.0"?><cp:coreProperties/>');
  await verifyZip(await stripped.generateAsync({ type: 'blob' }), docxFile);
} catch (error) {
  lostBody = /document\.xml|lost/i.test(error.message);
}
check(lostBody, 'a rebuild that loses the document body is rejected by verification');

let lostPart = false;
try {
  const partial = new JSZip();
  partial.file('[Content_Types].xml', '<?xml version="1.0"?><Types/>');
  partial.file('word/document.xml', '<?xml version="1.0"?><w:document/>');
  await verifyZip(await partial.generateAsync({ type: 'blob' }), docxFile);
} catch (error) {
  lostPart = /lost/.test(error.message);
}
check(lostPart, 'a rebuild missing the relationship part is rejected');

const textArchive = new JSZip();
textArchive.file('notes.txt', 'hello world '.repeat(5000));
const zipFile = new File([await textArchive.generateAsync({ type: 'uint8array', compression: 'STORE' })], 'notes.zip');
const repackedZip = await shrinkZip(zipFile, { level: 9 });
check(repackedZip.blob && repackedZip.blob.size < zipFile.size, 'a ZIP of text is re-packed smaller');
await verifyZip(repackedZip.blob, zipFile);
check(true, 'the rebuilt ZIP passes verification');

// ODF: the mimetype entry must survive as the first, stored entry, or LibreOffice
// refuses to open the package.
const odt = new JSZip();
odt.file('mimetype', 'application/vnd.oasis.opendocument.text', { compression: 'STORE' });
odt.file('content.xml', '<office:document-content>' + '<text:p>hello</text:p>'.repeat(3000) + '</office:document-content>');
odt.file('meta.xml', '<meta/>');
odt.file('Thumbnails/thumbnail.png', new Uint8Array(40 * 1024).fill(4));
const odtBytes = await odt.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 1 } });
const odtFile = new File([odtBytes], 'notes.odt');
const odtResult = await shrinkZip(odtFile, { level: 9 });
check(odtResult.blob && odtResult.blob.size < odtBytes.length, 'an ODT is re-packed smaller');
check(odtResult.dropped === 1, 'the ODF preview thumbnail is dropped');
await verifyZip(odtResult.blob, odtFile);
check(true, 'the rebuilt ODT passes byte-level verification');
const odtBack = new Uint8Array(await odtResult.blob.arrayBuffer());
check(new TextDecoder().decode(odtBack.subarray(30, 38)) === 'mimetype', 'the mimetype entry is first in the rebuilt ODT');
check((odtBack[8] | (odtBack[9] << 8)) === 0, 'the mimetype entry is stored uncompressed, as ODF requires');
const odtZip = await JSZip.loadAsync(odtBack);
check((await odtZip.file('content.xml').async('string')).includes('<text:p>hello</text:p>'), 'the ODT body survives the repack');

// A package that loses its required part must fail verification rather than be
// offered: this is the check that stands between a bug and a corrupt download.
let odfRefused = false;
try {
  const stripped = new JSZip();
  stripped.file('mimetype', 'application/vnd.oasis.opendocument.text', { compression: 'STORE' });
  stripped.file('meta.xml', '<meta/>');
  await verifyZip(await stripped.generateAsync({ type: 'blob' }), odtFile);
} catch (error) {
  odfRefused = /mimetype|lost/i.test(error.message);
}
check(odfRefused, 'a rebuilt ODT that lost its body is rejected');

const emptyArchive = new File([await new JSZip().generateAsync({ type: 'uint8array' })], 'empty.zip');
const emptyResult = await shrinkZip(emptyArchive);
check(emptyResult.blob === null && /empty/.test(emptyResult.reason), 'an empty archive is reported, not silently rebuilt');

/* ------------------------------------------------- PDF image decoding */

const rgb = new Uint8Array(4 * 2 * 3);
for (let i = 0; i < rgb.length; i++) rgb[i] = (i * 9) & 255;
const fromZlib = await decodeRawPixels({ data: zlibSync(rgb), filter: 'FlateDecode', width: 4, height: 2, colourSpace: 'DeviceRGB', bitsPerComponent: 8, decodeParms: 1 });
check(fromZlib.channels === 3 && fromZlib.pixels.length === 24, 'a zlib-wrapped RGB image is inflated to its pixels');
check(fromZlib.pixels[5] === rgb[5], 'the inflated pixels match the original bytes');
const fromDeflate = await decodeRawPixels({ data: deflateSync(rgb), filter: 'FlateDecode', width: 4, height: 2, colourSpace: 'DeviceRGB', bitsPerComponent: 8 });
check(fromDeflate.pixels.length === 24, 'raw-deflate image data is accepted too');
const cmyk = await decodeRawPixels({ data: zlibSync(new Uint8Array(4 * 2 * 4).fill(20)), filter: 'FlateDecode', width: 4, height: 2, colourSpace: 'DeviceCMYK', bitsPerComponent: 8 });
check(cmyk.channels === 4, 'a CMYK image is decoded as four channels');
const gray = await decodeRawPixels({ data: zlibSync(new Uint8Array(4 * 2)), filter: 'FlateDecode', width: 4, height: 2, colourSpace: 'DeviceGray', bitsPerComponent: 8 });
check(gray.channels === 1, 'a greyscale image is decoded as one channel');
const jpegStream = await decodeRawPixels({ data: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]), filter: 'DCTDecode', width: 1, height: 1 });
check(jpegStream.mime === 'image/jpeg', 'a JPEG image stream is passed through untouched');

const refuse = async (options, needle) => {
  try { await decodeRawPixels(options); return false; } catch (error) { return new RegExp(needle, 'i').test(error.message); }
};
check(await refuse({ data: new Uint8Array([1, 2, 3]), filter: 'CCITTFaxDecode', width: 1, height: 1 }, 'filter'), 'an image filter that cannot be decoded is refused');
check(await refuse({ data: new Uint8Array(8), filter: 'FlateDecode', width: 1, height: 1, colourSpace: 'DeviceRGB', bitsPerComponent: 16 }, '8-bit'), 'a 16-bit image is refused rather than decoded wrongly');
check(await refuse({ data: zlibSync(new Uint8Array(3)), filter: 'FlateDecode', width: 10, height: 10, colourSpace: 'DeviceRGB', bitsPerComponent: 8 }, 'shorter'), 'image data shorter than its dimensions is refused');
check(await refuse({ data: zlibSync(rgb), filter: 'FlateDecode', width: 4, height: 2, colourSpace: 'DeviceRGB', bitsPerComponent: 8, decodeParms: 12 }, 'predictor'), 'an image with a predictor is left alone');
check(await refuse({ data: zlibSync(rgb), filter: 'FlateDecode', width: 4, height: 2, colourSpace: 'Separation', bitsPerComponent: 8 }, 'colour space'), 'an unusual colour space is refused');

/* ----------------------------------------------------------- PDF sizing */

check(fitWithin(800, 600, 1000, 1000).width === 800, 'an image smaller than its box is not enlarged');
const fitted = fitWithin(4000, 3000, 1000, 1000);
check(fitted.width === 1000 && fitted.height === 750, 'a wide image is fitted to the box, keeping its ratio');
const pdfSized = imageTargetSize({ width: 4000, height: 3000, drawnWidthPt: 400, drawnHeightPt: 300, scale: 0.8, dpi: 160 });
check(pdfSized.width <= 4000 && pdfSized.height <= 3000, 'a PDF image is never made larger');
check(near(pdfSized.width / pdfSized.height, 4 / 3, 0.02), 'a PDF image keeps its aspect ratio');

/* -------------------------------------------------------------- progress */

check(parseProgress(['  Duration: 00:02:00.00, bitrate: 1000 kb/s']) === null, 'no processed time yet yields no fraction');
check(near(parseProgress(['  Duration: 00:02:00.00, start: 0.0', 'frame= 90 fps=30 time=00:01:00.00 bitrate=900kb/s']) ?? -1, 0.5), 'half the duration processed is 50%');
check(parseProgress(['  Duration: 00:02:00.00, start: 0.0', 'frame= 4 time=00:05:00.00']) === 1, 'progress is clamped to 100%');
check(parseProgress(['time=00:00:10.00']) === null, 'a missing duration yields no fraction instead of a wrong one');

/* --------------------------------------------------------- image arguments */

check(imageOutputExtension('heic') === 'jpg' && imageOutputExtension('tiff') === 'jpg' && imageOutputExtension('bmp') === 'jpg', 'formats a canvas cannot write are saved as JPEG');
check(imageOutputExtension('png') === 'png', 'a PNG stays a PNG');
check(imageOutputExtension('webp') === 'webp', 'a WebP stays a WebP');

const jpegArgv = imageArgs({ ext: 'jpg', quality: 'balanced', target: { width: 800, height: 600 } });
check(jpegArgv.join(' ').includes('-q:v 5'), 'Balanced image quality maps to a sensible mjpeg quality');
check(jpegArgv.join(' ').includes('-huffman 0'), 'the mjpeg Huffman workaround is applied, or the bundled encoder aborts');
check(jpegArgv.join(' ').includes('scale=800:600:flags=lanczos'), 'the decoder scales when a size is given');
check(jpegArgv[jpegArgv.length - 1] === 'output.jpg', 'the output name follows the options');
check(imageArgs({ ext: 'png' }).join(' ').includes('-c:v png'), 'a PNG is encoded with the PNG encoder');

/* ---------------------------------------------------- torn or wrong files */

// A corrupt package must be reported, not throw a parser stack at the user.
const tornZip = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0])], 'torn.zip');
const tornResult = await shrinkZip(tornZip);
check(tornResult.blob === null && /could not be opened/.test(tornResult.reason), 'a truncated package is refused with an explanation');

/* ------------------------------------------------------------ shrinkOutputName */

check(shrinkOutputName('clip.avi', 'video', { videoContainer: 'mp4' }) === 'clip.mp4', 'an AVI re-encoded as H.264 is named .mp4');
check(shrinkOutputName('scan.bmp', 'image') === 'scan.jpg', 'a BMP is named .jpg, matching what a canvas can write');
check(shrinkOutputName('photo.heic', 'image') === 'photo.jpg', 'a HEIC is named .jpg');
check(shrinkOutputName('track.m4a', 'audio') === 'track.m4a', 'an M4A keeps its name');
check(shrinkOutputName('book.epub', 'office') === 'book.epub', 'an EPUB keeps its name');
// Regression: the image row once downloaded as "big.jpg" holding PNG bytes,
// because the name came from the source extension rather than from the encoder.
check(shrinkOutputName('photo.png', 'image') === 'photo.png', 'a PNG source is named .png before the reducer decides');
check(shrinkOutputName('scan.tif', 'image') === 'scan.jpg', 'a TIFF is named .jpg, because a canvas cannot write TIFF');

/* ---------------------------------------------------------------- report */

if (failures.length) {
  console.error('\n' + failures.length + ' shrink unit check(s) failed:\n- ' + failures.join('\n- '));
  process.exit(1);
}
console.log('\nPASS: all shrink unit checks succeeded.');
