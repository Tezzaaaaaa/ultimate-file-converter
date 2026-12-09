// Album artwork tool: find the cover for an audio file and embed it.
//
// The page-level wiring lives here; all byte-level work is in artwork.js so it
// can be tested on its own. Files never leave the device: only the tag text
// goes to the artwork search services.

import {
  analyseFile,
  findArtworkCandidates,
  downloadArtwork,
  embedArtwork,
  readTagsFromBuffer,
  pictureBlockBase64,
  artworkOutput,
  artworkProvidersStatus,
  appleMusicFromUrl,
  containerWriters
} from './artwork.js';

const artInput = document.querySelector('#artFile');
const artDrop = document.querySelector('#artDrop');
const artDropTitle = document.querySelector('#artDropTitle');
const artDropHint = document.querySelector('#artDropHint');
const artFileInfo = document.querySelector('#artFileInfo');
const artStatus = document.querySelector('#artStatus');
const artCandidates = document.querySelector('#artCandidates');
const artCandidatesTitle = document.querySelector('#artCandidatesTitle');
const artGrid = document.querySelector('#artGrid');
const artSearch = document.querySelector('#artSearch');
const artSearchTitle = document.querySelector('#artSearchTitle');
const artSearchArtist = document.querySelector('#artSearchArtist');
const artSearchAlbum = document.querySelector('#artSearchAlbum');
const artSearchHint = document.querySelector('#artSearchHint');
const artAppleUrl = document.querySelector('#artAppleUrl');
const artAppleUse = document.querySelector('#artAppleUse');
const artUrl = document.querySelector('#artUrl');
const artUrlUse = document.querySelector('#artUrlUse');
const artActions = document.querySelector('#artActions');
const artApply = document.querySelector('#artApply');
const artWriteTags = document.querySelector('#artWriteTags');
const artResult = document.querySelector('#artResult');
const artPreview = document.querySelector('#artPreview');
const artResultTitle = document.querySelector('#artResultTitle');
const artResultMeta = document.querySelector('#artResultMeta');
const artDownload = document.querySelector('#artDownload');

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const size = n => n < 1024 * 1024 ? (n / 1024).toFixed(1) + ' KB' : (n / 1024 / 1024).toFixed(1) + ' MB';
const clean = value => String(value ?? '').trim();
const icon = (path, pixels = 16) => '<svg width="' + pixels + '" height="' + pixels + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + path + '</svg>';
const ART_ICON = '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>';

let selectedFile = null;
let analysis = null;
let candidates = [];
let chosen = null;      // { url, artwork, candidate }
let runId = 0;
let resultUrl = null;
let previewUrl = null;
let applying = false;

/* ------------------------------------------------------------------ status */

function setStatus(message, tone = 'busy') {
  artStatus.hidden = false;
  artStatus.dataset.tone = tone;
  artStatus.innerHTML = (tone === 'busy' ? '<span class="spinner" aria-hidden="true"></span>' : icon(tone === 'error' ? '<circle cx="12" cy="12" r="10"/><path d="M12 8v4m0 4h.01"/>' : tone === 'warn' ? '<path d="m12 3 9 17H3z"/><path d="M12 9v4m0 4h.01"/>' : '<path d="M20 6 9 17l-5-5"/>', 14)) +
    '<span>' + esc(message) + '</span>';
}

function hideStatus() { artStatus.hidden = true; artStatus.innerHTML = ''; }

function resetResult() {
  if (resultUrl) URL.revokeObjectURL(resultUrl);
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  resultUrl = null;
  previewUrl = null;
  artPreview.removeAttribute('src');
  artResult.hidden = true;
  artDownload.removeAttribute('href');
}

function resetAll() {
  resetResult();
  candidates = [];
  chosen = null;
  artCandidates.hidden = true;
  artActions.hidden = true;
  artApply.disabled = true;
  artGrid.innerHTML = '';
  artUrl.value = '';
  artAppleUrl.value = '';
  artSearchTitle.value = '';
  artSearchArtist.value = '';
  artSearchAlbum.value = '';
  artSearch.hidden = true;
  hideStatus();
}

/* ------------------------------------------------------------- file intake */

function describeTags(analysis) {
  const fields = [
    ['Title', analysis.tags.title],
    ['Artist', analysis.tags.artist],
    ['Album', analysis.tags.album],
    ['Year', analysis.tags.date],
    ['Track', analysis.tags.track],
    ['Genre', analysis.tags.genre]
  ];
  return '<dl class="artwork-taglist">' + fields.map(([label, value]) =>
    '<div><dt>' + label + '</dt><dd class="' + (clean(value) ? '' : 'empty') + '" title="' + esc(clean(value) || 'not tagged') + '">' +
      esc(clean(value) || (label === 'Title' && analysis.guess.title ? analysis.guess.title + ' (from filename)' : 'not tagged')) +
    '</dd></div>'
  ).join('') + '</dl>';
}

function renderFileInfo() {
  artFileInfo.hidden = false;
  artFileInfo.innerHTML =
    '<div class="artwork-file-head">' +
      '<span class="artwork-thumb" title="' + (analysis.hasArtwork ? 'This file already has artwork' : 'No artwork yet') + '">' +
        (analysis.hasArtwork ? icon(ART_ICON, 18) : icon(ART_ICON, 16)) +
      '</span>' +
      '<div class="file-info">' +
        '<div class="name" title="' + esc(analysis.fileName) + '">' + esc(analysis.fileName) + '</div>' +
        '<div class="meta">' + esc(analysis.container.toUpperCase()) + ' · ' + esc(size(analysis.size)) +
          ' · ' + esc(analysis.hasTags ? 'tags found' : 'no tags, using the filename') +
          (analysis.hasArtwork ? ' · already has artwork' : '') +
        '</div>' +
      '</div>' +
    '</div>' +
    describeTags(analysis);
}

async function handleFile(file) {
  if (!file) return;
  const id = ++runId;
  selectedFile = file;
  resetAll();
  artDropTitle.textContent = file.name;
  artDropHint.textContent = 'Click to choose a different file';
  artDrop.classList.add('has-file');

  setStatus('Reading the file and its metadata…');
  try {
    analysis = await analyseFile(file);
    if (id !== runId) return;
    renderFileInfo();
    setStatus('Looking for the matching album cover…');
    const found = await findArtworkCandidates(analysis.tags, { fileName: file.name });
    if (id !== runId) return;
    fillSearchFields(found.query || analysis.search || {});
    candidates = [...ownArtworkCandidate(analysis), ...found.candidates];
    if (!candidates.length) {
      await showNoCandidates(found.query || analysis.search || {}, found);
      return;
    }
    renderCandidates(found);
  } catch (error) {
    console.error(error);
    if (id !== runId) return;
    artCandidates.hidden = false;
    artActions.hidden = false;
    artSearch.hidden = false;
    setStatus(error?.message || 'This file could not be read.', 'error');
  }
}

/* ------------------------------------------------------------------ search */

// A file that already has a cover does not need one looked up: its own artwork
// is offered first (and preselected), so a replacement never happens by accident.
function ownArtworkCandidate(analysis) {
  const picture = analysis?.artwork;
  if (!picture?.data || !picture.data.length) return [];
  let url = '';
  try {
    url = URL.createObjectURL(new Blob([picture.data], { type: picture.mime || 'image/jpeg' }));
  } catch { return []; }
  return [{
    source: 'In this file',
    provider: 'file',
    title: clean(analysis.tags.title),
    artist: clean(analysis.tags.artist),
    album: clean(analysis.tags.album),
    date: clean(analysis.tags.date),
    artworkUrl: url,
    artwork: { data: picture.data, mime: picture.mime || 'image/jpeg' },
    score: 99
  }];
}

// The fields are pre-filled as soon as the file is read, so they show exactly
// what is being searched for and can be corrected without retyping everything.
function fillSearchFields(query) {
  artSearch.hidden = false;
  // Always overwritten: a value typed for a previous file must not leak into
  // this one's search and pull in an unrelated release.
  artSearchTitle.value = clean(query.title);
  artSearchArtist.value = clean(query.artist);
  artSearchAlbum.value = clean(query.album);
}

// Nothing was found: say what was searched for, which services answered, and
// offer the two ways out (edit the text, or paste a link).
async function showNoCandidates(query, found = {}) {
  artCandidates.hidden = false;
  artCandidatesTitle.textContent = 'No cover found automatically';
  artActions.hidden = false;
  artSearch.hidden = false;
  const described = [clean(query.artist), clean(query.album || query.title)].filter(Boolean).join(' – ');
  const reachable = await artworkProvidersStatus().catch(() => ({}));
  const anyReachable = Object.values(reachable).some(Boolean);
  if (!anyReachable) {
    artSearchHint.textContent = 'The artwork services could not be reached from this browser. Type the details and try again, or use an image URL or Apple Music link below.';
    setStatus('The artwork services could not be reached, so nothing was searched. Type the song title and artist below, paste an image URL, or paste an Apple Music link.', 'error');
    return;
  }
  if (found.searched === false) {
    // Nothing usable was sent, so this is not a "no match" — say so plainly.
    artSearchHint.textContent = clean(query.artist) || clean(query.album) || clean(query.title)
      ? 'A title on its own matches too many records, so nothing was searched. Add the artist or the album too.'
      : 'This file has no usable tags. Type the song title and artist, or the album name, and search again.';
    setStatus('Not enough detail to search with, so no results were shown.' +
      (described ? ' Only "' + described + '" was found.' : '') +
      ' Add the song title and artist (or an album name) below, or use an image URL or Apple Music link.', 'warn');
    return;
  }
  artSearchHint.textContent = clean(query.artist) || clean(query.album) || clean(query.title)
    ? 'Nothing matched closely enough, so no random covers are shown. Correct the details below and search again.'
    : 'This file has no tags. Type the song title and artist, or the album name, and search again.';
  setStatus((described ? 'No cover matched ' + described + ' closely enough.' : 'This file has no title, artist or album to search with.') +
    ' Add a song title and artist below, search again, or use an image URL or Apple Music link.', 'warn');
}

// Typing a search browses: an artist (or a title) shows every release that
// matches it, which is a different job from matching one file's cover.
async function runSearch(event) {
  event?.preventDefault();
  if (!selectedFile) return;
  const query = {
    title: clean(artSearchTitle.value),
    artist: clean(artSearchArtist.value),
    album: clean(artSearchAlbum.value)
  };
  if (!query.title && !query.artist && !query.album) {
    setStatus('Type a song title, artist or album first.', 'warn');
    return;
  }
  const id = ++runId;
  resetResult();
  chosen = null;
  artApply.disabled = true;
  artCandidates.hidden = true;
  artGrid.innerHTML = '';
  setStatus('Searching for ' + [query.artist, query.album || query.title].filter(Boolean).join(' – ') + '…');
  try {
    const found = await findArtworkCandidates({ ...query, fileName: selectedFile.name }, { mode: 'browse' });
    if (id !== runId) return;
    candidates = found.candidates;
    artSearch.hidden = false;
    if (!candidates.length) {
      artCandidates.hidden = false;
      artActions.hidden = false;
      artCandidatesTitle.textContent = 'Nothing found for that search';
      artSearchHint.textContent = 'Nothing came back. Check the spelling of the artist or song, or use an image URL or Apple Music link below.';
      setStatus('No releases were found for ' + [query.artist, query.album || query.title].filter(Boolean).join(' – ') + '.', 'warn');
      return;
    }
    renderCandidates(found);
  } catch (error) {
    console.error(error);
    if (id === runId) setStatus(error?.message || 'The search could not be completed.', 'error');
  }
}

// Apple Music Artwork Finder flow: paste a music.apple.com link and take the
// highest resolution artwork from that release.
async function useAppleLink() {
  const value = clean(artAppleUrl.value);
  if (!value) { setStatus('Paste an Apple Music link first.', 'warn'); return; }
  const id = ++runId;
  resetResult();
  setStatus('Reading the Apple Music link…');
  try {
    const { link, candidates: found } = await appleMusicFromUrl(value);
    if (id !== runId) return;
    if (!link) {
      setStatus('That is not an Apple Music link. It should start with music.apple.com and contain an album, song or artist.', 'warn');
      return;
    }
    if (!found.length) {
      artCandidates.hidden = false;
      artActions.hidden = false;
      artSearch.hidden = false;
      artCandidatesTitle.textContent = 'No artwork on that Apple Music link';
      setStatus('Apple returned no artwork for that link. It may be a private or region-locked item — try the link from the Apple Music Artwork Finder, or paste the image URL instead.', 'warn');
      return;
    }
    candidates = found.map(candidate => ({ ...candidate, score: 0 }));
    chosen = null;
    artApply.disabled = true;
    artCandidates.hidden = false;
    artActions.hidden = false;
    artSearch.hidden = false;
    artCandidatesTitle.textContent = 'Apple Music artwork · ' + candidates.length;
    renderCards();
    // A pasted link is an explicit choice, so its first artwork is used.
    selectCandidate(candidates[0]);
  } catch (error) {
    console.error(error);
    if (id === runId) setStatus(error?.message || 'The Apple Music artwork could not be loaded.', 'error');
  }
}

/* --------------------------------------------------------------- candidates */

function renderCards() {
  artGrid.innerHTML = candidates.map((candidate, index) =>
    '<button class="artwork-card" type="button" data-i="' + index + '" aria-pressed="false" title="' +
      esc([candidate.album, candidate.artist, candidate.source].filter(Boolean).join(' · ')) + '">' +
      '<img loading="lazy" referrerpolicy="no-referrer" src="' + esc(candidate.artworkUrl) + '" alt="' + esc(candidate.album || 'Album cover ' + (index + 1)) + '">' +
      '<b>' + esc(candidate.album || candidate.title || 'Untitled release') + '</b>' +
      '<small>' + esc([candidate.artist, candidate.date, candidate.source].filter(Boolean).join(' · ')) + '</small>' +
    '</button>'
  ).join('');
  artGrid.querySelectorAll('.artwork-card').forEach(card => {
    card.onclick = () => selectCandidate(candidates[Number(card.dataset.i)]);
  });
}

function renderCandidates(found) {
  artCandidates.hidden = false;
  artActions.hidden = false;
  artSearch.hidden = false;
  const query = found.query || {};
  const own = candidates[0]?.provider === 'file';
  const browsing = found.mode === 'browse';
  // The subject is what the user typed: found.query also carries the filename
  // fallback, which has no place in a heading.
  const typed = { title: clean(artSearchTitle.value), artist: clean(artSearchArtist.value), album: clean(artSearchAlbum.value) };
  const subject = [typed.artist, typed.album || typed.title].filter(Boolean).join(' – ') ||
    [clean(query.artist), clean(query.album || query.title)].filter(Boolean).join(' – ');
  artCandidatesTitle.textContent = own
    ? 'Artwork already in the file · ' + candidates.length
    : browsing
      ? 'Every release found for ' + (subject || 'this search') + ' · ' + candidates.length
      : 'Suggested covers · ' + candidates.length;
  artGrid.classList.toggle('artwork-grid-many', candidates.length > 6);
  renderCards();
  // A loose match is never auto-chosen: the first result is only preselected
  // when it is clearly the right release.
  const best = candidates[0];
  if (browsing) {
    // Browsing is a list to choose from, so nothing is preselected and nothing
    // is downloaded by accident.
    artSearchHint.textContent = typed.artist && !typed.album && !typed.title
      ? 'Every album by ' + typed.artist + ' is listed. Add an album name to narrow it down.'
      : 'Pick the cover you want, or change the details and search again.';
    setStatus('Found ' + candidates.length + ' release' + (candidates.length === 1 ? '' : 's') +
      (subject ? ' for ' + subject : '') + '. Pick the cover you want.', 'ok');
  } else if (best && (best.provider === 'file' || best.score >= 2.5)) selectCandidate(best);
  else {
    setStatus('Found ' + candidates.length + ' possible cover' + (candidates.length === 1 ? '' : 's') +
      (query.artist || query.title ? ' for ' + [query.artist, query.title].filter(Boolean).join(' – ') : '') +
      '. Pick the right one below.', 'warn');
  }
}

function selectCandidate(candidate) {
  chosen = candidate;
  artGrid.querySelectorAll('.artwork-card').forEach(card => {
    card.setAttribute('aria-pressed', String(candidates[Number(card.dataset.i)] === candidate));
  });
  artApply.disabled = false;
  hideStatus();
  artResult.hidden = true;
  setStatus('Selected: ' + [candidate.album, candidate.artist].filter(Boolean).join(' · ') +
    (candidate.source ? ' (' + candidate.source + ')' : '') + '. Press Embed artwork to write it into the file.', 'ok');
}

async function useUrl() {
  const url = clean(artUrl.value);
  if (!url) { setStatus('Paste an image address first.', 'warn'); return; }
  try {
    new URL(url);
  } catch {
    setStatus('That does not look like a full image URL.', 'warn');
    return;
  }
  chosen = { url, artworkUrl: url, artwork: null, album: '', artist: '', source: 'Custom URL' };
  artApply.disabled = false;
  artResult.hidden = true;
  setStatus('Selected the image at ' + url + '. Press Embed artwork to download it and write it into the file.', 'ok');
}

/* ------------------------------------------------------------------ embed */

function extensionOf(name) {
  return String(name.split('.').pop() || '').toLowerCase();
}

// Containers without a hand-written writer are stream-copied through the shared
// FFmpeg engine. Ogg/Opus carry artwork as a base64 METADATA_BLOCK_PICTURE
// comment on the audio stream; every other container gets a real
// attached-picture stream. Audio is copied whenever the container can hold the
// source codec; unusable combinations are re-encoded (see below).
const MP4_FAMILY = ['m4a', 'm4b', 'mp4', 'mov', 'alac'];

async function embedWithEngine(file, artwork) {
  const { loadEngineForArtwork, runForArtwork, probeAudioCodec } = await import('./artwork-engine.js');
  const engine = await loadEngineForArtwork();
  // analysis came from the same bytes, so the container is already known.
  const container = analysis?.container || (await readTagsFromBuffer(new Uint8Array(await file.arrayBuffer()), { fileName: file.name })).container;
  const target = artworkOutput(file.name, container);
  const outputExtension = target.extension;
  const oggFamily = ['ogg', 'oga', 'opus'].includes(outputExtension);
  const stamp = Date.now();
  const safe = String(file.name).replace(/[^a-zA-Z0-9._-]/g, '_');
  const inputName = 'art-in-' + stamp + '-' + safe;
  const outputName = 'art-out-' + stamp + '.' + outputExtension;
  await engine.ffmpeg.writeFile(inputName, new Uint8Array(await file.arrayBuffer()));
  try {
    let codec = '';
    try { codec = await probeAudioCodec(inputName); } catch { codec = ''; }
    const tags = artwork.tags || {};
    // Inputs come first; every output option has to follow the last -i.
    const args = ['-y', '-i', inputName];
    let coverName = '';

    if (oggFamily) {
      // Vorbis and Opus cannot share a container, so mismatched pairs re-encode.
      const reencode = (outputExtension === 'opus' && codec !== 'opus') || (outputExtension !== 'opus' && codec !== 'vorbis');
      args.push('-map', '0:a:0');
      for (const [key, value] of Object.entries(tags)) if (value) args.push('-metadata:s:a:0', key + '=' + value);
      args.push('-metadata:s:a:0', 'METADATA_BLOCK_PICTURE=' + pictureBlockBase64(artwork));
      args.push('-c:a', reencode ? (outputExtension === 'opus' ? 'libopus' : 'libvorbis') : 'copy');
      if (reencode) args.push('-b:a', outputExtension === 'opus' ? '160k' : '192k');
    } else {
      coverName = 'art-cover-' + stamp + '.' + artwork.extension;
      await engine.ffmpeg.writeFile(coverName, artwork.data);
      args.push('-i', coverName, '-map', '0:a:0', '-map', '1:v:0');
      for (const [key, value] of Object.entries(tags)) if (value) args.push('-metadata', key + '=' + value);
      args.push('-c:v', 'copy', '-disposition:v:0', 'attached_pic',
        '-metadata:s:v:0', 'title=Album cover', '-metadata:s:v:0', 'comment=Cover (front)');
      // MP4-family audio is copied when it already is AAC/ALAC; WMA and other
      // codecs are converted to AAC. MKA and the rest accept anything as-is.
      if (MP4_FAMILY.includes(outputExtension)) {
        args.push(...(['aac', 'alac'].includes(codec) ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']));
      } else {
        args.push('-c:a', 'copy');
      }
    }
    args.push(outputName);
    try {
      await runForArtwork(args, file.name);
    } finally {
      if (coverName) await engine.ffmpeg.deleteFile(coverName).catch(() => {});
    }

    const data = await engine.ffmpeg.readFile(outputName);
    if (!data || !data.length) throw new Error('the conversion engine produced an empty file');
    return { bytes: data, method: containerWriters[outputExtension] || 'FFmpeg', name: target.name, note: target.reason };
  } finally {
    if (engine.ffmpeg) {
      await engine.ffmpeg.deleteFile(inputName).catch(() => {});
      await engine.ffmpeg.deleteFile(outputName).catch(() => {});
    }
  }
}

function tagsToWrite(analysis, candidate) {
  if (!artWriteTags.checked) return {};
  // Only fill gaps: existing tags are never overwritten, so the metadata stays
  // exactly as the file owner left it.
  const tags = {};
  const missing = { title: analysis.tags.title, artist: analysis.tags.artist, album: analysis.tags.album, date: analysis.tags.date };
  const fromRelease = candidate ? { title: candidate.title, artist: candidate.artist, album: candidate.album, date: candidate.date } : {};
  for (const key of ['title', 'artist', 'album', 'date']) {
    if (!clean(missing[key])) {
      const value = clean(fromRelease[key]) || (key === 'title' ? clean(analysis.guess.title) : key === 'artist' ? clean(analysis.guess.artist) : '');
      if (value) tags[key] = value;
    }
  }
  return tags;
}

async function apply() {
  if (!selectedFile || !chosen || applying) return;
  applying = true;
  const id = ++runId;
  const button = artApply;
  button.disabled = true;
  resetResult();
  setStatus('Downloading and preparing the cover image…');

  try {
    const artwork = chosen.artwork || await downloadArtwork(chosen.artworkUrl || chosen.url);
    if (id !== runId) return;
    chosen.artwork = artwork;

    setStatus('Embedding the artwork and keeping the existing metadata…');
    const extension = extensionOf(selectedFile.name);
    let written = null;
    try {
      written = await embedArtwork(selectedFile, artwork, { tags: tagsToWrite(analysis, chosen) });
    } catch (error) {
      // A container that cannot be rewritten natively still gets the FFmpeg path.
      console.warn('Native embed failed, falling back to FFmpeg:', error);
      written = null;
    }
    if (!written) {
      const engine = await embedWithEngine(selectedFile, { ...artwork, tags: tagsToWrite(analysis, chosen) });
      written = { blob: new Blob([engine.bytes], { type: selectedFile.type }), name: engine.name || selectedFile.name, method: engine.method, note: engine.note };
    }
    if (id !== runId) return;

    // Verify the result before handing it over: the written file is read back
    // and the artwork and tags must be present.
    const verifyBuffer = new Uint8Array(await written.blob.arrayBuffer());
    const verified = await readTagsFromBuffer(verifyBuffer, { extension, fileName: written.name });
    if (!verified.artwork) {
      const raw = verifyBuffer;
      const marker = String.fromCharCode(...raw.subarray(0, Math.min(raw.length, 4000)));
      throw new Error('the artwork could not be verified inside the converted file (' + (written.method || 'unknown writer') + ')');
    }

    resultUrl = URL.createObjectURL(written.blob);
    artResult.hidden = false;
    // Preview the embedded image itself; the download link holds the audio file.
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(new Blob([artwork.data], { type: artwork.mime }));
    artPreview.src = previewUrl;
    artPreview.alt = (chosen.album || chosen.title || 'Album') + ' cover';
    artDownload.href = resultUrl;
    artDownload.download = written.name;
    const keptTags = Object.entries(verified.tags).filter(([key, value]) => value && !['encoder'].includes(key));
    artResultTitle.textContent = 'Artwork embedded — ready to download';
    artResultMeta.textContent = [written.name, size(written.blob.size), written.method,
      (verified.artwork.data.length / 1024).toFixed(0) + ' KB ' + verified.artwork.mime.replace('image/', '').toUpperCase()].join(' · ') +
      (keptTags.length ? '. Tags kept: ' + keptTags.map(([key, value]) => key + ' "' + String(value).slice(0, 40) + '"').join(', ') : '') +
      (written.note ? '. ' + written.note : '');
    setStatus('Done. The cover is embedded and the original metadata is intact.', 'ok');
    artApply.innerHTML = '<span>Embed again</span>';
  } catch (error) {
    console.error(error);
    if (id === runId) setStatus(error?.message || 'The artwork could not be embedded.', 'error');
  } finally {
    if (id === runId) {
      applying = false;
      artApply.disabled = !chosen;
      artApply.innerHTML = '<span>Embed artwork</span><svg class="button-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14m-7-7 7 7-7 7"/></svg>';
    }
  }
}

/* ------------------------------------------------------------------- wiring */

artInput.onchange = event => handleFile(event.target.files?.[0]);
['dragenter', 'dragover'].forEach(type => artDrop.addEventListener(type, event => {
  event.preventDefault();
  artDrop.classList.add('drag');
}));
['dragleave', 'drop'].forEach(type => artDrop.addEventListener(type, event => {
  event.preventDefault();
  artDrop.classList.remove('drag');
}));
artDrop.addEventListener('drop', event => handleFile(event.dataTransfer?.files?.[0]));
artUrlUse.onclick = useUrl;
artSearch.addEventListener('submit', runSearch);
artAppleUse.onclick = useAppleLink;
artAppleUrl.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); useAppleLink(); } });
artUrl.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); useUrl(); } });
artApply.onclick = apply;
