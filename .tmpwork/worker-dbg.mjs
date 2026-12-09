process.on('unhandledRejection', e => console.log('UNHANDLED:', e?.message));
import { createBrowserLikeFFmpeg } from '../tests/support/ffmpeg-worker.mjs';
console.log('starting load...');
const timer = setTimeout(() => { console.log('TIMEOUT: load never settled'); process.exit(1); }, 60000);
try {
  const { ffmpeg, loadMs } = await createBrowserLikeFFmpeg();
  clearTimeout(timer);
  console.log('loaded in', loadMs, 'loaded?', ffmpeg.loaded);
} catch (e) {
  clearTimeout(timer);
  console.log('LOAD FAILED:', e?.message, e?.stack?.split('\n').slice(0,3).join(' | '));
}
