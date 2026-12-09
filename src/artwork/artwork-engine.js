// Artwork's view of the shared FFmpeg engine (src/shared/engine.js), so the tool
// works before anything else has been converted and never loads a second copy.

import { loadEngine, resetEngine, lastLogLine, clearLog } from '../shared/engine.js';

export async function loadEngineForArtwork() {
  try {
    return { ffmpeg: await loadEngine() };
  } catch (error) {
    throw new Error('The local conversion engine could not start. ' + (error?.message || 'Reload the page and try again.'));
  }
}

export async function runForArtwork(args, name) {
  const { ffmpeg } = await loadEngineForArtwork();
  clearLog();
  let code;
  try {
    code = await ffmpeg.exec(args);
  } catch (error) {
    // A crashed worker cannot be reused: drop it so the next attempt reloads.
    resetEngine();
    throw new Error(name + ': artwork could not be written (' + (error?.message || 'the engine stopped') + ').');
  }
  const lastLog = lastLogLine();
  if (code !== 0) throw new Error(name + ': artwork could not be written' + (lastLog ? ' (' + lastLog + ')' : '') + '.');
  return code;
}

// Reads the first audio codec name so the artwork path knows whether a stream
// copy is possible (Vorbis cannot live in an Opus container).
export async function probeAudioCodec(inputName) {
  const { ffmpeg } = await loadEngineForArtwork();
  const lines = [];
  const listener = ({ message }) => lines.push(message);
  ffmpeg.on('log', listener);
  try {
    await ffmpeg.exec(['-hide_banner', '-i', inputName]).catch(() => {});
  } finally {
    ffmpeg.off?.('log', listener);
  }
  const audioLine = lines.find(line => /\bAudio:\s*[a-z0-9_]+/i.test(line)) || '';
  return (audioLine.match(/\bAudio:\s*([a-z0-9_]+)/i)?.[1] || '').toLowerCase();
}
