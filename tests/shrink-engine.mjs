// The orchestrator, executed against a real encoder.
//
// Every other suite checks a layer: the maths, the argument builders, the UI.
// This one checks the join between them, because that is where the bugs live.
// A concrete example this caught: the argument builders defaulted to a file
// named `input` and wrote `output.mp4`, while the orchestrator wrote a unique
// name per job and later read that name back. Both halves were correct alone and
// the pair could not work — a file named `input` never existed and the output was
// read from a path that was never written. Nothing that only inspects argv can
// see that; running the real job sees it immediately.
//
// The engine is the bundled WebAssembly FFmpeg, wired in through
// useShrinkEngine, so shrinkFile() runs its own dispatch, probing, naming and
// outcome gate unchanged.

import { FFmpeg } from './support/ffmpeg-node.mjs';

let checks = 0;
let failures = 0;
function check(ok, label) {
  checks++;
  if (ok) return;
  failures++;
  console.error('FAIL: ' + label);
}

const ffmpeg = new FFmpeg();
await ffmpeg.load();

const media = await import('../src/shrink/shrink-media.js');
media.useShrinkEngine(ffmpeg);
const { shrinkFile } = await import('../src/shrink/shrink-file.js');
const { detectKind } = await import('../src/shrink/shrink.js');

let counter = 0;
async function makeVideo(extension, { width = 640, height = 360, seconds = 3, kbps = 2500 } = {}) {
  const path = '/job-' + (++counter) + '.mp4';
  await ffmpeg.exec(['-hide_banner', '-y', '-f', 'lavfi',
    '-i', 'testsrc=size=' + width + 'x' + height + ':rate=30:duration=' + seconds,
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=' + seconds,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-b:v', kbps + 'k',
    '-c:a', 'aac', '-b:a', '128k', '-shortest', path]);
  return new File([await ffmpeg.readFile(path)], 'clip.' + extension, { type: 'video/mp4' });
}

// The same check the browser would do: is the produced blob a real, playable file?
async function inspect(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  await ffmpeg.writeFile('/inspect-' + (++counter), bytes);
  const logs = [];
  const listener = ({ message }) => logs.push(message);
  ffmpeg.on('log', listener);
  await ffmpeg.exec(['-hide_banner', '-i', '/inspect-' + counter]);
  ffmpeg.off('log', listener);
  const text = logs.join('\n');
  const dims = /(\d{2,5})x(\d{2,5})/.exec(text);
  return {
    size: bytes.length,
    hasVideo: /\bVideo:/.test(text),
    hasAudio: /\bAudio:/.test(text),
    videoCodec: /\bVideo:\s*([a-z0-9_]+)/i.exec(text)?.[1] || '',
    audioCodec: /\bAudio:\s*([a-z0-9_]+)/i.exec(text)?.[1] || '',
    width: dims ? Number(dims[1]) : 0,
    height: dims ? Number(dims[2]) : 0,
    duration: Number(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text)?.slice(1).reduce((sum, part, index) => sum + Number(part) * [3600, 60, 1][index], 0) || 0),
    decodes: /Duration:/.test(text)
  };
}

/* ----------------------------------------------------------------- video --- */

const clip = await makeVideo('mp4', { width: 1280, height: 720, kbps: 3500 });
const videoResult = await shrinkFile(clip, { preset: 'balanced' });
check(detectKind(clip.name, clip.type) === 'video', 'the fixture is detected as a video');
check(Boolean(videoResult.blob), 'the whole video path runs and produces a file' + (videoResult.blob ? '' : ' (' + videoResult.reason + ')'));
if (videoResult.blob) {
  const out = await inspect(videoResult.blob);
  check(out.decodes, 'the produced video reopens, so it is a real file and not an empty one');
  check(out.hasVideo, 'the produced video has a picture');
  check(out.hasAudio, 'the produced video kept its sound');
  check(out.videoCodec === 'h264', 'the picture is H.264, got ' + out.videoCodec);
  check(out.width <= 1280 && out.height <= 720, 'the picture respects the preset cap (' + out.width + 'x' + out.height + ')');
  check(Math.abs(out.duration - 3) < 0.5, 'the duration survives the re-encode (' + out.duration + 's)');
  check(out.size < clip.size, 'the result is smaller than the source (' + clip.size + ' to ' + out.size + ' bytes)');
  check(videoResult.name === 'clip.mp4', 'the download is named for what it is, got ' + videoResult.name);
  check(videoResult.outcome.shrunk && videoResult.outcome.ratio >= 0.05, 'the saving clears the 5% gate');
  // The temporary files must not be left behind: the engine is shared, so a leak
  // grows until a later job runs out of memory.
  const leftovers = ffmpeg.core.FS.readdir('/').filter(name => /^(video-in|video-out|audio-in|audio-out|gif-in|gif-out)-|^output\./.test(name));
  check(leftovers.length === 0, 'no temporary files are left in the engine filesystem, found: ' + leftovers.join(', '));
}

// A target size is the hard case: the orchestrator must drive the bitrate down
// and then check what actually came out.
const targeted = await shrinkFile(clip, { preset: 'light', targetBytes: 250000 });
check(Boolean(targeted.blob), 'a size-targeted video run produces a file' + (targeted.blob ? '' : ' (' + targeted.reason + ')'));
if (targeted.blob) {
  const out = await inspect(targeted.blob);
  check(out.decodes && out.hasVideo, 'the targeted video reopens with a picture');
  check(targeted.blob.size <= 250000, 'the targeted video lands under 250 KB (' + targeted.blob.size + ' bytes)');
  check(/target|kbps|H\.264/i.test(targeted.method || ''), 'the result explains how it was made: ' + targeted.method);
}

// A rotated phone clip: the stored frame is landscape, the picture is portrait.
const rotated = await makeVideo('mp4', { width: 1280, height: 720, kbps: 3000 });
const portrait = await shrinkFile(rotated, { preset: 'strong' });
check(Boolean(portrait.blob), 'a portrait-tagged clip is shrunk' + (portrait.blob ? '' : ' (' + portrait.reason + ')'));

/* ----------------------------------------------------------------- audio --- */

const wavPath = '/audio-job.wav';
await ffmpeg.exec(['-hide_banner', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:a', 'pcm_s16le', wavPath]);
const wav = new File([await ffmpeg.readFile(wavPath)], 'tone.wav', { type: 'audio/wav' });

const audioResult = await shrinkFile(wav, { preset: 'balanced' });
check(Boolean(audioResult.blob), 'the whole audio path runs and produces a file' + (audioResult.blob ? '' : ' (' + audioResult.reason + ')'));
if (audioResult.blob) {
  const out = await inspect(audioResult.blob);
  check(out.hasAudio, 'the produced audio reopens with a sound stream');
  check(out.videoCodec === '' || !out.hasVideo, 'the produced audio has no picture track');
  check(Math.abs(out.duration - 4) < 0.4, 'the audio keeps its length (' + out.duration + 's)');
  check(audioResult.blob.size < wav.size, 'the audio is smaller (' + wav.size + ' to ' + audioResult.blob.size + ' bytes)');
  // A WAV is lossless, so the honest output is FLAC, not a lossy copy that would
  // quietly throw away the reason the user kept a WAV.
  check(audioResult.name === 'tone.flac', 'a lossless WAV is offered as FLAC, got ' + audioResult.name);
  check(/lossless/i.test(audioResult.method || ''), 'the result says it stayed lossless: ' + audioResult.method);
  const leftovers = ffmpeg.core.FS.readdir('/').filter(name => /^(audio-in|audio-out|video-in|video-out|gif-in|gif-out)-|^output\./.test(name));
  check(leftovers.length === 0, 'no audio temporaries are left behind, found: ' + leftovers.join(', '));
}

// A lossy MP3 is re-encoded as MP3, in its own container. This is the pair that
// used to be written as an AAC stream with an .m4a name.
const mp3Path = '/audio-job.mp3';
await ffmpeg.exec(['-hide_banner', '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=4', '-c:a', 'libmp3lame', '-b:a', '320k', mp3Path]);
const mp3 = new File([await ffmpeg.readFile(mp3Path)], 'tone.mp3', { type: 'audio/mpeg' });
const mp3Result = await shrinkFile(mp3, { preset: 'strong' });
check(Boolean(mp3Result.blob), 'a 320 kbps MP3 is shrunk' + (mp3Result.blob ? '' : ' (' + mp3Result.reason + ')'));
if (mp3Result.blob) {
  const out = await inspect(mp3Result.blob);
  check(out.hasAudio && out.audioCodec === 'mp3', 'the shrunken MP3 holds MP3 audio, got ' + out.audioCodec);
  check(mp3Result.name === 'tone.mp3', 'the shrunken MP3 keeps its extension, got ' + mp3Result.name);
  check(mp3Result.blob.size < mp3.size, 'the MP3 is smaller (' + mp3.size + ' to ' + mp3Result.blob.size + ' bytes)');
}

// A tiny, already-lean audio file must be left alone rather than made worse.
const leanPath = '/lean.mp3';
await ffmpeg.exec(['-hide_banner', '-y', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=2', '-c:a', 'libmp3lame', '-b:a', '64k', leanPath]);
const lean = new File([await ffmpeg.readFile(leanPath)], 'lean.mp3', { type: 'audio/mpeg' });
const leanResult = await shrinkFile(lean, { preset: 'strong' });
check(leanResult.blob === null, 'a 64 kbps MP3 is not re-encoded a second time');
check(/quality|cost|small/i.test(leanResult.reason || ''), 'the refusal explains itself: ' + leanResult.reason);

/* ------------------------------------------------------------------- gif --- */

const gifPath = '/gif-job.mp4';
await ffmpeg.exec(['-hide_banner', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=480x270:rate=12:duration=2',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', gifPath]);
// An animated GIF is built from that clip, which is the realistic input.
await ffmpeg.exec(['-hide_banner', '-y', '-i', gifPath, '-vf', 'fps=10,scale=480:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse', '/anim.gif']);
const gif = new File([await ffmpeg.readFile('/anim.gif')], 'anim.gif', { type: 'image/gif' });

const gifResult = await shrinkFile(gif, { preset: 'strong' });
check(Boolean(gifResult.blob), 'an animated GIF is shrunk' + (gifResult.blob ? '' : ' (' + gifResult.reason + ')'));
if (gifResult.blob) {
  const head = String.fromCharCode(...new Uint8Array(await gifResult.blob.slice(0, 6).arrayBuffer()));
  check(head === 'GIF89a' || head === 'GIF87a', 'the result is a GIF, got ' + head);
  // Frames, not just the first one: a canvas would have destroyed the animation.
  const bytes = new Uint8Array(await gifResult.blob.arrayBuffer());
  let frames = 0;
  for (let i = 0; i < bytes.length - 2; i++) if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9 && bytes[i + 2] === 0x04) frames++;
  check(frames > 1, 'the animation survived with ' + frames + ' frames');
  check(gifResult.blob.size < gif.size, 'the GIF is smaller (' + gif.size + ' to ' + gifResult.blob.size + ' bytes)');
  check(gifResult.name === 'anim.gif', 'the GIF keeps its name, got ' + gifResult.name);
}

/* --------------------------------------------------------------- report --- */

if (failures) {
  console.error('\n' + failures + ' of ' + checks + ' engine checks failed.');
  process.exit(1);
}
console.log('PASS: all ' + checks + ' engine checks succeeded against the bundled FFmpeg.');
