// Unit checks for the parts of the artwork tool that do not need a browser:
// Apple Music link parsing, the artwork size upgrade, filename guessing and
// candidate ranking. Run with `npm run test:artwork-units`.

import { parseAppleMusicUrl, appleArtworkUrl, guessFromFileName, scoreCandidate, similarity } from '../artwork.js';

const failures = [];
const check = (ok, message) => { if (!ok) failures.push(message); console.log((ok ? 'PASS: ' : 'FAIL: ') + message); };

// --- Apple Music links -------------------------------------------------------
const albumLink = parseAppleMusicUrl('https://music.apple.com/gb/album/pray-for-the-wicked/1361152002?i=1361152127');
check(albumLink && albumLink.id === '1361152127', 'a track inside an album link resolves to the track ID');
check(albumLink && albumLink.kind === 'album', 'the link type is read');
check(parseAppleMusicUrl('https://itunes.apple.com/gb/album/f-k-a-silver-lining/1361152002'), 'legacy itunes.apple.com album links are accepted');
const artistLink = parseAppleMusicUrl('https://music.apple.com/gb/artist/paper-idol/1445149242');
check(artistLink && artistLink.kind === 'artist' && artistLink.id === '1445149242', 'artist links are accepted');
check(parseAppleMusicUrl('https://music.apple.com/gb/album/demo-album/1361152002')?.id === '1361152002', 'an album link without a track resolves to the album ID');
check(parseAppleMusicUrl('https://example.com/album/1234567') === null, 'non-Apple links are rejected');
check(parseAppleMusicUrl('not a url') === null, 'garbage is rejected instead of throwing');

// --- artwork size upgrade ----------------------------------------------------
const upgrade = appleArtworkUrl('https://is1-ssl.mzstatic.com/image/thumb/Music123/v4/aa/bb/cc/x.jpg/100x100bb.jpg');
check(upgrade.endsWith('/3000x3000bb.jpg'), 'the 100 px thumbnail is upgraded to 3000 px');
check(appleArtworkUrl('https://is1-ssl.mzstatic.com/image/thumb/Music123/v4/aa/bb/cc/x.jpg/100x100cc.png').endsWith('/3000x3000bb.png'), 'PNG artwork stays PNG');
check(appleArtworkUrl('https://example.com/cover.jpg') === 'https://example.com/cover.jpg', 'non-store image URLs are left alone');
check(appleArtworkUrl('') === '', 'an empty URL stays empty');

// --- filename guessing -------------------------------------------------------
const guessed = guessFromFileName('01 - The Testers - Sunset Drive (Official Audio).mp3');
check(guessed.artist === 'The Testers' && guessed.title === 'Sunset Drive', 'track numbers and bracketed noise are stripped from filenames');
check(guessFromFileName('01. The Testers - Sunset Drive.mp3').artist === 'The Testers', 'a dotted track number is stripped too');
check(guessFromFileName('03 - Song Title.mp3').title === 'Song Title', 'a number-only prefix is not mistaken for an artist');
check(guessFromFileName('Sunset Drive.mp3').title === 'Sunset Drive', 'a plain filename still yields a title');

// --- ranking ----------------------------------------------------------------
const tags = { title: 'Sunset Drive', artist: 'The Testers', album: 'Demo Album', date: '2016' };
const right = { title: 'Sunset Drive', artist: 'The Testers', album: 'Demo Album', date: '2016', artworkUrl: 'https://x/1.jpg' };
const wrong = { title: 'Something Else', artist: 'Another Band', album: 'Wrong Record', date: '1999', artworkUrl: 'https://x/2.jpg' };
check(scoreCandidate(right, tags) > scoreCandidate(wrong, tags), 'the right release outranks a wrong one');
check(scoreCandidate({ ...right, artworkUrl: '' }, tags) < scoreCandidate({ ...right, artworkUrl: 'x' }, tags), 'a candidate without artwork is ranked down');
check(similarity('Sunset Drive', 'sunset drive') === 1, 'similarity ignores case and spacing');

if (failures.length) {
  console.error('\n' + failures.length + ' artwork unit check(s) failed:\n- ' + failures.join('\n- '));
  process.exit(1);
}
console.log('\nPASS: all artwork unit checks succeeded.');
