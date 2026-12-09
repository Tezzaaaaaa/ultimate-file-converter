// Shrink tool: the interface.
//
// Wires the "Make files smaller" section to the shrink engine. All byte work and
// every decision about what to do with a format live in shrink.js and its
// per-format modules; this file only collects files, shows what is happening and
// offers the results.

import {
  detectKind, extensionOf, kindSupport, shrinkPresets, presetSummary, formatBytes, describeOutcome
} from './shrink.js';
import { shrinkFile, summarize } from './shrink-file.js';

const shrinkInput = document.querySelector('#shrinkFile');
const shrinkDrop = document.querySelector('#shrinkDrop');
const shrinkDropTitle = document.querySelector('#shrinkDropTitle');
const shrinkDropHint = document.querySelector('#shrinkDropHint');
const shrinkSettings = document.querySelector('#shrinkSettings');
const shrinkPresetGroup = document.querySelector('#shrinkPresets');
const shrinkTargetValue = document.querySelector('#shrinkTargetValue');
const shrinkTargetUnit = document.querySelector('#shrinkTargetUnit');
const shrinkList = document.querySelector('#shrinkList');
const shrinkActions = document.querySelector('#shrinkActions');
const shrinkGo = document.querySelector('#shrinkGo');
const shrinkClear = document.querySelector('#shrinkClear');
const shrinkSummary = document.querySelector('#shrinkSummary');
const shrinkDownloads = document.querySelector('#shrinkDownloads');

const esc = value => String(value).replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[character]));

const icon = (path, pixels = 16) => '<svg width="' + pixels + '" height="' + pixels + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + path + '</svg>';

const ICONS = {
  jpg: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>',
  audio: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  video: '<path d="m22 8-6 4 6 4V8Z"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
  pdf: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z"/><path d="M14 2v6h6"/><path d="M9 15h6M9 18h4"/>',
  office: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z"/><path d="M14 2v6h6M8 13h8M8 17h8"/>',
  archive: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 7v.01M12 11v.01M12 15v.01M12 19v.01"/>',
  text: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z"/><path d="M14 2v6h6M9 13h6M9 17h6"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z"/><path d="M14 2v6h6"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5M12 15V3"/>',
  x: '<path d="m18 6-12 12M6 6l12 12"/>',
  shrink: '<path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4m0 4h.01"/>'
};

// Files selected for shrinking. Each entry keeps its own state so a failure on
// one file never hides the result of another.
let entries = [];
let running = false;
let preset = 'balanced';

// The buttons name a strength; the hint under them says what that strength
// actually does, so the three-way choice is not a blind guess.
const presetCopy = {
  light: { hint: presetSummary('light', 'file') },
  balanced: { hint: presetSummary('balanced', 'file') },
  strong: { hint: presetSummary('strong', 'file') }
};

/* ---------------------------------------------------------------- rendering */

// What the chosen strength means for this file, so "Balanced" is not an article
// of faith: the row says what will happen before anything runs.
function planFor(kind) {
  return presetSummary(preset, kind);
}

function kindLabel(kind) {
  return { image: 'Image', audio: 'Audio', video: 'Video', pdf: 'PDF', office: 'Document', archive: 'Archive', text: 'Text' }[kind] || 'File';
}

function statusText(entry) {
  if (entry.state === 'waiting') {
    return entry.support?.supported === false
      ? '<span class="shrink-state shrink-state-warn">' + icon(ICONS.alert, 13) + ' ' + esc(entry.support.note) + '</span>'
      : '<span class="shrink-state">' + esc([entry.support?.note, planFor(entry.kind)].filter(Boolean).join(' · ') || 'Ready to shrink') + '</span>';
  }
  if (entry.state === 'working') {
    return '<span class="shrink-state"><span class="spinner" aria-hidden="true"></span> ' + esc(entry.message || 'Working…') + '</span>';
  }
  if (entry.state === 'done') {
    const outcome = entry.result.outcome;
    return '<span class="shrink-state shrink-state-ok">' + icon(ICONS.check, 13) + ' ' +
      esc(describeOutcome(outcome)) + (entry.result.method ? ' · ' + esc(entry.result.method) : '') + '</span>' +
      (entry.result.note ? '<span class="shrink-note">' + esc(entry.result.note) + '</span>' : '') +
      (outcome?.targetMet === false ? '<span class="shrink-note shrink-note-warn">Still over the target size. It could not be reached without making the file unusable.</span>' : '');
  }
  if (entry.state === 'kept') {
    return '<span class="shrink-state shrink-state-warn">' + icon(ICONS.alert, 13) + ' Kept as it was: ' + esc(entry.reason || 'it could not be made smaller') + '</span>';
  }
  if (entry.state === 'error') {
    return '<span class="shrink-state shrink-state-error">' + icon(ICONS.alert, 13) + ' ' + esc(entry.reason || 'Something went wrong') + '</span>';
  }
  return '';
}

function resultLink(entry) {
  if (!entry.url) return '';
  return '<a class="button button-outline shrink-download" href="' + entry.url + '" download="' + esc(entry.result.name) + '">' +
    icon(ICONS.download, 13) + ' Download' +
    '</a>';
}

function renderFile(entry) {
  return '<div class="shrink-item" data-id="' + entry.id + '">' +
    '<span class="file-badge">' + icon(ICONS[entry.kind] || ICONS.file) + '</span>' +
    '<div class="shrink-item-body">' +
      '<div class="shrink-item-head">' +
        '<div class="file-info">' +
          '<div class="name" title="' + esc(entry.file.name) + '">' + esc(entry.file.name) + '</div>' +
          '<div class="meta">' + esc(kindLabel(entry.kind)) + ' · ' + esc(formatBytes(entry.file.size)) +
            (entry.result?.outcome?.shrunk ? ' · now ' + esc(formatBytes(entry.result.outcome.after)) : '') + '</div>' +
        '</div>' +
        resultLink(entry) +
        '<button class="remove shrink-remove" data-id="' + entry.id + '" aria-label="Remove ' + esc(entry.file.name) + '" title="Remove file"' + (running ? ' disabled' : '') + '>' + icon(ICONS.x, 14) + '</button>' +
      '</div>' +
      statusText(entry) +
    '</div>' +
  '</div>';
}

// Progress updates arrive many times per file. Rebuilding the whole list for each
// one would throw away focus and scroll position, so only the row that changed is
// patched.
function updateStatus(entry) {
  const row = shrinkList.querySelector('.shrink-item[data-id="' + entry.id + '"] .shrink-item-body');
  if (!row) return render();
  const head = row.querySelector('.shrink-item-head');
  const status = row.querySelector('.shrink-state');
  const holder = document.createElement('div');
  holder.innerHTML = statusText(entry);
  // Replace the status and note lines while keeping the header untouched.
  [...row.children].forEach(child => { if (child !== head) child.remove(); });
  [...holder.children].forEach(child => row.appendChild(child));
  return undefined;
}

function render() {
  const hasFiles = entries.length > 0;
  shrinkDropTitle.textContent = entries.length === 1 ? entries[0].file.name
    : entries.length ? entries.length + ' files selected'
    : 'Choose files or drop them here';
  shrinkDropHint.textContent = entries.length ? 'Click to add more files' : 'Images, audio, video, PDFs, Office files, ZIPs and text';
  shrinkDrop.classList.toggle('has-file', hasFiles);

  shrinkSettings.hidden = !hasFiles;
  shrinkList.hidden = !hasFiles;
  shrinkActions.hidden = !hasFiles;
  shrinkList.innerHTML = entries.map(renderFile).join('');
  shrinkGo.disabled = !hasFiles || running;
  if (!running) resetGoButton();
  shrinkClear.disabled = running;
  shrinkInput.disabled = running;
  document.querySelector('#shrinkTargetValue').disabled = running;
  document.querySelector('#shrinkTargetUnit').disabled = running;

  shrinkList.querySelectorAll('.shrink-remove').forEach(button => {
    button.onclick = () => {
      const entry = entries.find(item => item.id === Number(button.dataset.id));
      if (entry?.url) URL.revokeObjectURL(entry.url);
      entries = entries.filter(item => item.id !== Number(button.dataset.id));
      render();
      // The downloads section is derived from the rows, so it follows a removal.
      renderDownloads();
      updateTargetHint();
    };
  });

  shrinkPresetGroup.querySelectorAll('.shrink-preset').forEach(button => {
    const selected = button.dataset.preset === preset;
    button.setAttribute('aria-checked', selected ? 'true' : 'false');
    button.classList.toggle('is-selected', selected);
    button.disabled = running;
  });
}

function setPreset(next) {
  preset = next;
  shrinkPresetGroup.querySelectorAll('.shrink-preset').forEach(button => {
    const selected = button.dataset.preset === next;
    button.setAttribute('aria-checked', selected ? 'true' : 'false');
    button.classList.toggle('is-selected', selected);
  });
  shrinkGo.disabled = !entries.length || running;
  // Waiting rows describe the plan, which has just changed.
  if (!running && entries.some(entry => entry.state === 'waiting')) render();
}

/* ------------------------------------------------------------------- intake */

let nextId = 1;

function addFiles(list) {
  const incoming = [...list].filter(Boolean);
  if (!incoming.length) return;
  // Choosing files after a finished batch starts a new one: the old results are
  // released and their rows replaced, so the queue always describes this batch.
  if (entries.length && entries.every(entry => entry.state === 'done' || entry.state === 'kept' || entry.state === 'error')) {
    entries.forEach(entry => { if (entry.url) URL.revokeObjectURL(entry.url); });
    entries = [];
  }
  // A re-shrink of the same file must not stack duplicate rows.
  for (const file of incoming) {
    const kind = detectKind(file.name, file.type);
    const existing = entries.find(entry => entry.file.name === file.name && entry.file.size === file.size && entry.state !== 'done');
    if (existing) continue;
    entries.push({
      id: nextId++,
      file,
      kind,
      state: 'waiting',
      support: kindSupport(kind, extensionOf(file.name)),
      result: null,
      url: null,
      reason: '',
      message: ''
    });
  }
  shrinkSummary.hidden = true;
  shrinkDownloads.hidden = true;
  shrinkDownloads.innerHTML = '';
  render();
  updateTargetHint();
}

/* ------------------------------------------------------------------- action */

function targetBytes() {
  const value = Number(shrinkTargetValue.value);
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = shrinkTargetUnit.value === 'mb' ? 1024 * 1024 : 1024;
  return Math.round(value * unit);
}

async function run() {
  if (running || !entries.length) return;
  running = true;
  render();
  shrinkGo.innerHTML = '<span class="spinner" aria-hidden="true"></span><span>Shrinking…</span>';
  shrinkSummary.hidden = true;
  // Results from a previous run are discarded: this run reports its own.
  entries.forEach(entry => {
    if (entry.url) URL.revokeObjectURL(entry.url);
    entry.url = null;
    entry.result = null;
    entry.reason = '';
    entry.state = 'waiting';
    entry.message = '';
  });

  const target = targetBytes();
  // Logged explicitly: a size that is silently dropped between the input and the
  // reducer looks exactly like a reducer that ignores it.
  console.debug('[shrink] running ' + entries.length + ' file(s), preset ' + preset +
    ', target ' + (target ? target + ' bytes' : 'none'));
  const results = [];
  for (const entry of entries) {
    entry.state = 'working';
    entry.message = 'Preparing…';
    render();
    try {
      const result = await shrinkFile(entry.file, {
        preset,
        targetBytes: target,
        onStatus: message => {
          if (message === entry.message) return;
          entry.message = message;
          // Every step of a long encode, on the console: a bug report about "it
          // says 45 KB but I got 78 KB" is unanswerable without the sequence of
          // attempts that produced it.
          console.debug('[shrink] ' + entry.file.name + ': ' + message);
          updateStatus(entry);
        }
      });
      if (result.blob) {
        entry.result = result;
        entry.url = URL.createObjectURL(result.blob);
        entry.state = 'done';
      } else {
        entry.result = result;
        entry.reason = result.reason || 'it could not be made smaller';
        entry.state = 'kept';
      }
      results.push(result);
    } catch (error) {
      console.error(error);
      entry.state = 'error';
      entry.reason = error?.message || 'the file could not be processed';
      results.push(null);
    }
    render();
  }

  running = false;
  render();
  renderDownloads();
}

function renderDownloads() {
  const done = entries.filter(entry => entry.url);
  if (!done.length) {
    // The summary is derived from the downloads, so it goes with them: a stale
    // total next to an empty list is worse than no total at all.
    shrinkDownloads.hidden = true;
    shrinkSummary.hidden = true;
    shrinkDownloads.innerHTML = '';
    return;
  }
  const summary = summarize(done.map(entry => entry.result));
  shrinkSummary.hidden = false;
  shrinkSummary.innerHTML =
    '<div class="shrink-summary-figure">' +
      '<strong>' + esc(formatBytes(summary.before)) + '</strong>' +
      '<span class="shrink-arrow">' + icon('<path d="M5 12h14m-7-7 7 7-7 7"/>', 14) + '</span>' +
      '<strong>' + esc(formatBytes(summary.after)) + '</strong>' +
    '</div>' +
    '<div class="shrink-summary-copy">' +
      '<b>' + (summary.saved > 0 ? Math.round(summary.ratio * 100) + '% smaller' : 'Already compact') + '</b>' +
      '<p>' + esc(summary.saved > 0 ? summary.text : summary.text + ' A target size is an upper bound, not a promise.') + '</p>' +
    '</div>';

  shrinkDownloads.hidden = false;
  shrinkDownloads.innerHTML =
    '<div class="shrink-downloads-head"><span>Shrunk files</span>' +
      '<button class="button button-outline" id="shrinkDownloadAll" type="button">' + icon(ICONS.download, 13) + ' Download all</button>' +
    '</div>' +
    '<div class="shrink-download-grid">' + done.map(entry =>
      '<a class="download" href="' + entry.url + '" download="' + esc(entry.result.name) + '">' +
        '<span class="file-badge">' + icon(ICONS[entry.kind] || ICONS.file) + '</span>' +
        '<span class="download-details"><b>' + esc(entry.result.name) + '</b>' +
          '<small>' + esc(formatBytes(entry.result.outcome.before)) + ' → ' + esc(formatBytes(entry.result.outcome.after)) +
          ' · ' + Math.round(entry.result.outcome.ratio * 100) + '% smaller</small></span>' +
        '<strong>' + icon(ICONS.download, 13) + ' Download</strong>' +
      '</a>'
    ).join('') + '</div>';

  const downloadAll = document.querySelector('#shrinkDownloadAll');
  if (downloadAll) {
    downloadAll.onclick = () => {
      done.forEach((entry, index) => {
        setTimeout(() => {
          const link = document.createElement('a');
          link.href = entry.url;
          link.download = entry.result.name;
          document.body.appendChild(link);
          link.click();
          link.remove();
        }, index * 150);
      });
    };
  }
}

/* ------------------------------------------------------------------- wiring */

shrinkInput.onchange = event => addFiles(event.target.files);
shrinkGo.onclick = run;
shrinkClear.onclick = () => {
  if (running) return;
  entries.forEach(entry => { if (entry.url) URL.revokeObjectURL(entry.url); });
  entries = [];
  shrinkSummary.hidden = true;
  shrinkDownloads.hidden = true;
  shrinkDownloads.innerHTML = '';
  render();
  updateTargetHint();
};

['dragenter', 'dragover'].forEach(type => shrinkDrop.addEventListener(type, event => {
  event.preventDefault();
  shrinkDrop.classList.add('drag');
}));
['dragleave', 'drop'].forEach(type => shrinkDrop.addEventListener(type, event => {
  event.preventDefault();
  shrinkDrop.classList.remove('drag');
}));
shrinkDrop.addEventListener('drop', event => addFiles(event.dataTransfer?.files));

shrinkPresetGroup.addEventListener('click', event => {
  const button = event.target.closest('.shrink-preset');
  if (!button || running) return;
  setPreset(button.dataset.preset);
});

// The preset buttons explain themselves as they are hovered or focused, so the
// choice is not a blind three-way guess.
shrinkPresetGroup.addEventListener('mouseover', event => {
  const button = event.target.closest('.shrink-preset');
  const hint = document.querySelector('#shrinkPresetHint');
  if (button && hint) hint.textContent = presetCopy[button.dataset.preset]?.hint || '';
});
shrinkPresetGroup.addEventListener('focusin', event => {
  const button = event.target.closest('.shrink-preset');
  const hint = document.querySelector('#shrinkPresetHint');
  if (button && hint) hint.textContent = presetCopy[button.dataset.preset]?.hint || '';
});

// Keep the target-size box honest: a target bigger than the file is not a shrink
// request, so it is explained rather than confusing the engine.
function updateTargetHint() {
  const hint = document.querySelector('#shrinkTargetHint');
  if (!hint) return;
  const target = targetBytes();
  const largest = entries.reduce((max, entry) => Math.max(max, entry.file.size), 0);
  if (target && largest && target >= largest) {
    hint.textContent = 'That is larger than the file, so it has no effect: a target only sets an upper bound.';
    hint.dataset.tone = 'warn';
  } else if (target) {
    hint.textContent = 'Each file is aimed at ' + formatBytes(target) + ' or less. A target is an upper bound, not a promise.';
    hint.dataset.tone = '';
  } else {
    hint.textContent = 'Optional. Leave empty to shrink by the strength preset.';
    hint.dataset.tone = '';
  }
}

shrinkTargetValue.addEventListener('input', updateTargetHint);
shrinkTargetUnit.addEventListener('change', updateTargetHint);

// A file's row shows whether a result is downloadable; the "Shrink files" button
// is no longer a live control once the run has finished.
function resetGoButton() {
  shrinkGo.disabled = !entries.length || running;
  shrinkGo.innerHTML = entries.some(entry => entry.result?.outcome?.shrunk)
    ? '<span>Shrink again</span>' + icon(ICONS.shrink, 15)
    : '<span>Shrink files</span>' + icon(ICONS.shrink, 15);
}

// Start with Balanced selected.
setPreset('balanced');
resetGoButton();
render();
