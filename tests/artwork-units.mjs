// Unit checks for the parts of the artwork tool that do not need a browser:
// Apple Music link parsing, the artwork size upgrade, filename guessing and
// candidate ranking. Run with `npm run test:artwork-units`.

import { parseAppleMusicUrl, appleArtworkUrl, guessFromFileName, scoreCandidate, similarity,
  closeness, isConfidentCandidate, isRelevantCandidate, isSearchable } from '../src/artwork/artwork.js';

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

// --- junk rejection ----------------------------------------------------------
// These are the rules that stop a vague search turning into random covers.
const album = { title: 'Sunset Drive', artist: 'The Testers', album: 'Demo Album', date: '2016' };
const same = candidate => ({ title: 'Sunset Drive', artist: 'The Testers', album: 'Demo Album', date: '2016', ...candidate });

check(isConfidentCandidate(same({}), album), 'the exact release is accepted');
check(!isConfidentCandidate(same({ artist: 'Some Unrelated Band' }), album), 'same title and album by a different artist is rejected');
check(!isConfidentCandidate(same({ album: 'Totally Different Album' }), album), 'the right song on a different album is rejected');
check(!isConfidentCandidate(same({ title: 'Different Song', album: 'Demo Album' }), album), 'a different song on the right album is rejected');
check(isConfidentCandidate(same({ album: 'Demo Album (Deluxe Edition)' }), album), 'a deluxe edition of the same album is accepted');
check(isConfidentCandidate(same({ title: 'Sunset Drive (Remastered)' }), album), 'a remastered version of the same track is accepted');

// One-word searches: "Greatest Hits" and "The" must not attract covers.
check(!isConfidentCandidate(same({ artist: 'Other Act', album: 'Greatest Hits', title: 'Love' }), { title: 'Love' }), 'a generic word never matches on its own');
check(similarity('The', 'The Dark Side of the Moon') === 0, 'a short word does not match inside a long title');
check(closeness('Demo Album', 'Totally Different Album') < 0.5, 'a shared word alone is not a match');
check(closeness('Demo Album', 'Demo Album Live') > 0.9, 'release qualifiers do not break a match');

// Album-only lookups still work: the artist matches exactly but no track is known.
check(isConfidentCandidate({ artist: 'Obscure Act', album: 'Midnight City', title: '' }, { artist: 'Obscure Act', title: 'Neon Lights' }),
  'an album lookup with an exact artist is accepted');
check(!isConfidentCandidate({ artist: 'Anyone', album: 'Midnight City', title: '' }, { artist: 'Obscure Act', title: 'Neon Lights' }),
  'an album lookup with a different artist is rejected');

// --- what is worth searching for --------------------------------------------
check(!isSearchable('2024 05 01'), 'a date is not searchable');
check(!isSearchable('03'), 'a bare number is not searchable');
check(!isSearchable('x'), 'a single character is not searchable');
check(isSearchable('Sunset Drive'), 'a real title is searchable');
check(isSearchable('AC/DC'), 'short band names with letters are searchable');
check(guessFromFileName('audio_2024_05_01.mp3').title === '', 'a camera-style filename invents no title');

// --- browsing an artist ------------------------------------------------------
// "Show me every album this artist has" is a different job from matching one
// file: disagreement on album names is the point, not a reason to reject.
const tester = { artist: 'The Testers' };
check(isRelevantCandidate({ artist: 'The Testers', album: 'Demo Album' }, tester), 'browsing keeps that artist\'s albums');
check(isRelevantCandidate({ artist: 'The Testers', album: 'Totally Different Album' }, tester), 'browsing keeps albums with unrelated names');
check(isRelevantCandidate({ artist: 'The Testers', album: 'Greatest Hits' }, tester), 'browsing keeps compilations by that artist');
check(!isRelevantCandidate({ artist: 'Other Band', album: 'Demo Album' }, tester), 'browsing still rejects a different artist');
check(!isRelevantCandidate({ artist: '', album: 'Demo Album' }, tester), 'browsing rejects results with no artist when an artist was asked for');

// Title-only browsing shows releases that contain that track.
check(isRelevantCandidate({ artist: 'X', album: 'Compilation', title: 'Sunset Drive' }, { title: 'Sunset Drive' }),
  'a title-only browse keeps releases containing that track');
check(!isRelevantCandidate({ artist: 'X', album: 'Compilation', title: 'Other Song' }, { title: 'Sunset Drive' }),
  'a title-only browse rejects other tracks');

if (failures.length) {
  console.error('\n' + failures.length + ' artwork unit check(s) failed:\n- ' + failures.join('\n- '));
  process.exit(1);
}
console.log('\nPASS: all artwork unit checks succeeded.');
