// Combine tool: the interface. Collects any number of images, lets the person
// order them, and hands them to combine.js.

import { combineImages, FORMATS, LIMITS } from './combine.js';
import { measureImage, renderFrameInBrowser } from './combine-render.js';

const $ = selector => document.querySelector(selector);
const input = $('#combineFile');
const drop = $('#combineDrop');
const settings = $('#combineSettings');
const list = $('#combineList');
const actions = $('#combineActions');
const goButton = $('#combineGo');
const summary = $('#combineSummary');
const result = $('#combineResult');
const format = $('#combineFormat');

const esc = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|avif|heic|heif|tiff?|bmp|svg|ico|jp2|j2k|jfif)$/i;
const isImage = file => (file.type && file.type.startsWith('image/')) || IMAGE_EXT.test(file.name || '');

let entries = [];   // { id, file, url }
let nextId = 1;
let running = false;
let resultUrl = '';

function addFiles(files) {
  const images = [...files].filter(isImage);
  const skipped = files.length - images.length;
  for (const file of images) entries.push({ id: nextId++, file, url: URL.createObjectURL(file) });
  if (entries.length > LIMITS.maxFrames) {
    for (const extra of entries.splice(LIMITS.maxFrames)) URL.revokeObjectURL(extra.url);
    setSummary('Only the first ' + LIMITS.maxFrames + ' images are kept.');
  } else {
    setSummary(skipped ? skipped + ' file' + (skipped === 1 ? ' was' : 's were') + ' not images and skipped.' : '');
  }
  render();
}

function setSummary(text) { summary.textContent = text; }

function render() {
  const has = entries.length > 0;
  settings.hidden = !has;
  list.hidden = !has;
  actions.hidden = !has;
  $('#combineDropTitle').textContent = has ? entries.length + ' image' + (entries.length === 1 ? '' : 's') + ' · add more' : 'Choose images or drop them here';
  list.innerHTML = entries.map((entry, i) => (
    '<div class="shrink-item combine-item" data-id="' + entry.id + '">' +
    '<span class="combine-order">' + (i + 1) + '</span>' +
    '<img class="combine-thumb" alt="" src="' + entry.url + '" data-thumb>' +
    '<div class="file-info"><div class="file-name">' + esc(entry.file.name) + '</div></div>' +
    '<div class="combine-item-actions">' +
    '<button type="button" data-act="up" aria-label="Move up"' + (i === 0 ? ' disabled' : '') + '>↑</button>' +
    '<button type="button" data-act="down" aria-label="Move down"' + (i === entries.length - 1 ? ' disabled' : '') + '>↓</button>' +
    '<button type="button" data-act="remove" aria-label="Remove">×</button></div></div>'
  )).join('');
  // Formats a browser cannot show (HEIC, TIFF) just get a blank thumbnail.
  for (const img of list.querySelectorAll('[data-thumb]')) img.addEventListener('error', () => { img.style.visibility = 'hidden'; }, { once: true });
  goButton.disabled = running;
  format.dispatchEvent(new Event('change'));
}

list.addEventListener('click', event => {
  const button = event.target.closest('button[data-act]');
  if (!button || running) return;
  const id = Number(button.closest('[data-id]').dataset.id);
  const i = entries.findIndex(e => e.id === id);
  if (button.dataset.act === 'remove') URL.revokeObjectURL(entries.splice(i, 1)[0].url);
  else {
    const j = button.dataset.act === 'up' ? i - 1 : i + 1;
    if (j >= 0 && j < entries.length) [entries[i], entries[j]] = [entries[j], entries[i]];
  }
  render();
});

format.addEventListener('change', () => { $('#combineFpsField').hidden = !FORMATS[format.value].video; });
$('#combineTransparent').addEventListener('change', () => { $('#combineBg').disabled = $('#combineTransparent').checked; });

input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });
['dragenter', 'dragover'].forEach(name => drop.addEventListener(name, event => { event.preventDefault(); drop.classList.add('is-dragging'); }));
['dragleave', 'drop'].forEach(name => drop.addEventListener(name, event => { event.preventDefault(); drop.classList.remove('is-dragging'); }));
drop.addEventListener('drop', event => { if (event.dataTransfer?.files?.length) addFiles(event.dataTransfer.files); });

$('#combineSort').addEventListener('click', () => {
  if (running) return;
  entries.sort((a, b) => a.file.name.localeCompare(b.file.name, undefined, { numeric: true, sensitivity: 'base' }));
  render();
});
$('#combineReverse').addEventListener('click', () => { if (!running) { entries.reverse(); render(); } });
$('#combineClear').addEventListener('click', () => {
  if (running) return;
  for (const entry of entries) URL.revokeObjectURL(entry.url);
  entries = [];
  clearResult();
  setSummary('');
  render();
});

function clearResult() {
  if (resultUrl) URL.revokeObjectURL(resultUrl);
  resultUrl = '';
  result.hidden = true;
  result.innerHTML = '';
}

function readOptions() {
  const num = selector => Number($(selector).value) || 0;
  return {
    format: format.value,
    frameMs: num('#combineMs') || 500,
    width: num('#combineWidth'),
    height: num('#combineHeight'),
    fit: $('#combineFit').value,
    background: $('#combineTransparent').checked ? 'transparent' : $('#combineBg').value,
    fps: num('#combineFps') || 25,
    loop: $('#combineLoop').checked
  };
}

goButton.addEventListener('click', async () => {
  if (running || !entries.length) return;
  running = true;
  goButton.disabled = true;
  clearResult();
  try {
    const built = await combineImages(
      entries.map(entry => ({ file: entry.file })),
      readOptions(),
      {
        renderFrame: renderFrameInBrowser,
        measure: measureImage,
        onProgress: ({ stage, done, total }) => setSummary(stage + (stage === 'Preparing images' ? ' ' + (done + 1) + ' of ' + total : '') + '…')
      }
    );
    const blob = new Blob([built.bytes], { type: built.mime });
    resultUrl = URL.createObjectURL(blob);
    const media = FORMATS[built.format].video
      ? '<video src="' + resultUrl + '" controls loop muted playsinline></video>'
      : '<img src="' + resultUrl + '" alt="Combined animation">';
    const size = blob.size < 1048576 ? (blob.size / 1024).toFixed(0) + ' KB' : (blob.size / 1048576).toFixed(1) + ' MB';
    result.innerHTML = media +
      '<a class="button button-primary" id="combineDownload" href="' + resultUrl + '" download="' + esc(built.name) + '">Download ' + esc(built.name) + '</a>' +
      '<span class="combine-summary">' + built.frames + ' frames · ' + built.width + '×' + built.height + ' · ' + (built.durationMs / 1000).toFixed(1) + ' s · ' + size + '</span>';
    result.hidden = false;
    setSummary('');
  } catch (error) {
    setSummary(error?.message || 'The animation could not be built.');
  } finally {
    running = false;
    goButton.disabled = false;
  }
});

render();
