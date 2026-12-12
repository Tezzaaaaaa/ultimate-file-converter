// Interface check without a browser.
//
// tests/shrink.mjs drives the real page in Chromium, but a browser download is
// not always available (a blocked CDN, a CI runner without the Playwright cache).
// This file runs the actual `shrink-ui.js` against a small DOM shim, so the
// wiring between the controls, the queue, the summary and the download list is
// still exercised: adding files, running the batch, the state classes the CSS
// targets, and the download anchors. It cannot check layout or canvas encoding;
// it does catch renames, missing ids and broken render paths, which is most of
// what actually breaks in this file.

import { readFileSync } from 'node:fs';

let failures = 0;
let checks = 0;
function check(ok, label) {
  checks++;
  if (!ok) { failures++; console.error('FAIL: ' + label); }
}

/* ------------------------------------------------------------------ shim --- */

class Element_ {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parent = null;
    this.dataset = {};
    this.style = {};
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.checked = false;
    this.id = '';
    this.className = '';
    this.attributes = {};
    this._text = '';
    this._html = '';
    this._ownText = [];
    this._textContent = '';
    this.classList = {
      list: new Set(),
      add: (...names) => names.forEach(name => this.classList.list.add(name)),
      remove: (...names) => names.forEach(name => this.classList.list.delete(name)),
      contains: name => this.classList.list.has(name) || this.className.split(' ').includes(name),
      toggle: (name, force) => (force ?? !this.classList.contains(name)) ? this.classList.add(name) : this.classList.remove(name)
    };
  }

  get textContent() { return this._textContent; }
  set textContent(value) { this._textContent = String(value); }
  get innerHTML() { return this._html; }

  // The shim builds a shallow tree from the markup so descendant selectors and
  // `textContent` work. It is not an HTML parser: tags must be lowercase, quotes
  // plain and no entities beyond the few the module emits, which is what
  // shrink-ui.js writes.
  set innerHTML(markup) {
    this._html = String(markup);
    this.children = [];
    this._ownText = [];
    const stack = [this];
    let cursor = 0;
    for (const match of this._html.matchAll(/<(\/?)([a-z0-9]+)([^>]*)>/gi)) {
      const [raw, closing, tag, attrs] = match;
      if (match.index > cursor) stack[stack.length - 1]._ownText.push(this._html.slice(cursor, match.index));
      cursor = match.index + raw.length;
      if (closing) { if (stack.length > 1) stack.pop(); continue; }
      const element = new Element_(tag);
      const classAttr = /class="([^"]*)"/.exec(attrs);
      if (classAttr) {
        element.className = classAttr[1];
        classAttr[1].split(' ').forEach(name => name && element.classList.list.add(name));
      }
      const idAttr = /id="([^"]*)"/.exec(attrs);
      if (idAttr) element.id = idAttr[1];
      for (const data of attrs.matchAll(/data-([\w-]+)="([^"]*)"/g)) element.dataset[data[1]] = data[2];
      if (/ disabled/.test(attrs)) element.disabled = true;
      if (/ hidden/.test(attrs)) element.hidden = true;
      element.parent = stack[stack.length - 1];
      stack[stack.length - 1].children.push(element);
      if (!/\/$/.test(attrs) && !['input', 'br', 'img', 'path'].includes(tag.toLowerCase())) stack.push(element);
    }
    if (cursor < this._html.length) stack[stack.length - 1]._ownText.push(this._html.slice(cursor));
    this._projectText();
  }

  _projectText() {
    const decode = value => value
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    const text = (this._ownText || []).join(' ') + ' ' + this.children.map(child => child._projectText()).join(' ');
    this._textContent = decode(text).replace(/\s+/g, ' ').trim();
    return this._textContent;
  }

  // Compound selector matching only: tag, #id, .class, [data-…] and :not(.x).
  // The descendant combinator is handled by querySelectorAll, which walks parents.
  _matchCompound(part) {
    let text = part.trim();
    const notClasses = [...text.matchAll(/:not\(\.([\w-]+)\)/g)].map(match => match[1]);
    text = text.replace(/:not\([^)]*\)/g, '');
    const needId = /#([\w-]+)/.exec(text);
    const needClasses = [...text.matchAll(/\.([\w-]+)/g)].map(match => match[1]);
    const needData = /\[data-([\w-]+)(?:="?([^"\]]+)"?)?\]/.exec(text);
    const needTag = /^[a-z0-9]+/i.exec(text);
    if (needTag && this.tagName !== needTag[0].toUpperCase()) return false;
    if (needId && this.id !== needId[1]) return false;
    if (needClasses.some(name => !this.classList.contains(name))) return false;
    if (notClasses.some(name => this.classList.contains(name))) return false;
    if (needData) {
      const key = needData[1];
      if (!(key in this.dataset)) return false;
      if (needData[2] !== undefined && this.dataset[key] !== needData[2]) return false;
    }
    return true;
  }

  matches(selector) {
    return selector.split(',').some(rawPart => {
      // Split on whitespace into descendant steps and satisfy them right to left.
      const steps = rawPart.replace(/:not\([^)]*\)/g, ' ').trim().split(/\s+/).filter(Boolean);
      if (!steps.length) return false;
      // :not() was stripped above, so re-check it on the final step.
      if (!this._matchCompound(rawPart.split(/\s+/).pop())) return false;
      let index = steps.length - 2;
      let node = this.parent;
      while (index >= 0 && node) {
        if (node._matchCompound(steps[index]) ) index--;
        node = node.parent;
      }
      return index < 0;
    });
  }

  descendants() {
    const out = [];
    const walk = node => node.children.forEach(child => { out.push(child); walk(child); });
    walk(this);
    return out;
  }

  querySelectorAll(selector) { return this.descendants().filter(element => element.matches(selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  appendChild(child) { this.children.push(child); return child; }
  removeChild(child) { this.children = this.children.filter(entry => entry !== child); }
  remove() { this._removed = true; }
  addEventListener() {}
  removeEventListener() {}
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) { delete this.attributes[name]; }
  closest() { return null; }
  contains() { return true; }
  click() {}
  focus() {}
  select() {}
  getContext() { return null; }
  scrollIntoView() {}
}

const byId = new Map();
const nodes = new Map();
const root = new Element_('body');

// The interface asks for controls by id and by a handful of class selectors. Any
// id it does not know about is created on demand, so the module can be imported
// without hand-listing every element it touches.
function nodeFor(selector) {
  if (!nodes.has(selector)) {
    const element = new Element_(/^input/.test(selector) ? 'input' : 'div');
    const id = /#([\w-]+)/.exec(selector);
    if (id) { element.id = id[1]; byId.set(id[1], element); }
    if (/\[/.test(selector)) {
      for (const data of selector.matchAll(/\[data-([\w-]+)(?:="?([^"\]]+)"?)?\]/g)) element.dataset[data[1]] = data[2] ?? '';
    }
    root.appendChild(element);
    nodes.set(selector, element);
  }
  return nodes.get(selector);
}

globalThis.document = {
  baseURI: 'http://localhost/',
  hidden: false,
  body: root,
  documentElement: root,
  querySelector: nodeFor,
  querySelectorAll: selector => root.querySelectorAll(selector),
  createElement: tag => new Element_(tag),
  addEventListener() {},
  readyState: 'complete'
};
let blobCount = 0;
globalThis.URL.createObjectURL = () => 'blob:shrink-' + (++blobCount);
globalThis.URL.revokeObjectURL = () => {};
globalThis.requestAnimationFrame = callback => setTimeout(callback, 0);

/* ------------------------------------------------------------------- run --- */

await import('../src/shrink/shrink-ui.js');

const list = nodeFor('#shrinkList');
const go = nodeFor('#shrinkGo');
const input = nodeFor('#shrinkFile');
const summary = nodeFor('#shrinkSummary');
const downloads = nodeFor('#shrinkDownloads');

const textFile = new File([('A compressible paragraph of test copy. ').repeat(2000)], 'notes.txt', { type: 'text/plain' });
const alreadyTiny = new File(['tiny'], 'tiny.txt', { type: 'text/plain' });

input.onchange({ target: { files: [textFile, alreadyTiny] } });
const rows = list.querySelectorAll('.shrink-item');
check(rows.length === 2, 'both chosen files appear in the queue');
if (process.env.DEBUG_SHRINK_UI) {
  console.log('list html:', JSON.stringify(list.innerHTML.slice(0, 300)));
  console.log('list children:', list.children.length, list.children.map(c => c.className));
  console.log('row0 children:', rows[0]?.children.map(c => c.className));
  const body = rows[0]?.children[1];
  console.log('body children:', body?.children.map(c => c.className));
  console.log('head:', body?.children[0]?.children.map(c => c.className + '|' + (c.textContent||'').slice(0,20)));
  console.log('fileinfo name:', rows[0]?.querySelector('.file-info .name')?.textContent);
  console.log('name via body:', body?.querySelector('.name')?.textContent, body?.querySelectorAll('.name').length);
}
check(rows[0].querySelector('.file-info .name')?.textContent === 'notes.txt', 'a row is labelled with the file name');
check(rows[0].querySelector('.shrink-state')?.className === 'shrink-state', 'a waiting row has a neutral state, not a verdict');

await go.onclick();
const okRows = list.querySelectorAll('.shrink-state-ok');
const warnRows = list.querySelectorAll('.shrink-state-warn');
check(okRows.length === 1, 'the file that shrank gets the success state the CSS colours green');
check(warnRows.length === 1, 'the file that could not shrink gets the warning state');
check(/smaller/.test(okRows[0]?.textContent || ''), 'the success row states how much smaller the file is');
check(/kept/i.test(warnRows[0]?.textContent || ''), 'the refused row explains that the file was kept as it was');
check(list.querySelectorAll('.shrink-download').length === 1, 'only the file that shrank offers a download');
check(/notes\.txt\.gz/.test(downloads.innerHTML), 'the download list names the compressed file');
check(/smaller/.test(summary.innerHTML), 'the summary reports the aggregate saving');
check(summary.hidden === false, 'the summary becomes visible after a run');
check(go.disabled === false, 'the run button is re-enabled afterwards, so a second batch can start');
check(/blob:shrink-\d+/.test(list.innerHTML), 'the download anchor points at an object URL');

// A target typed into the control must reach the reducer. This is the plumbing
// between the number input, the unit select and shrinkFile, and it is exactly
// where a silently dropped target hides.
{
  const targetInput = nodeFor('#shrinkTargetValue');
  const unitSelect = nodeFor('#shrinkTargetUnit');
  unitSelect.value = 'kb';
  targetInput.value = '45';
  const seen = [];
  const original = globalThis.__recordTarget;
  globalThis.__recordTarget = seen.push.bind(seen);

  // Run one text file with the target set; the console line the module emits
  // carries the bytes it computed.
  const debug = [];
  const realDebug = console.debug;
  console.debug = (...args) => debug.push(args.join(' '));
  input.onchange({ target: { files: [textFile] } });
  await go.onclick();
  console.debug = realDebug;
  const line = debug.find(entry => entry.includes('target'));
  check(Boolean(line), 'the run logs the target it computed: ' + line);
  check(/target 46080 bytes/.test(line || ''), '45 KB becomes 46080 bytes and reaches shrinkFile: ' + line);
  globalThis.__recordTarget = original;
  targetInput.value = '';
  unitSelect.value = 'mb';
}

// The e2e suite greps the rendered row for these substrings. If the wording
// changes, that suite fails in a browser only; this catches it here instead.
check(/smaller/.test(okRows[0]?.textContent || ''), 'the success row contains "smaller", which the browser suite looks for');
check(/kept as it was/i.test(warnRows[0]?.textContent || ''),
  'a refused row reads "Kept as it was: …"');

// A second batch replaces the first rather than piling up.
input.onchange({ target: { files: [textFile] } });
await go.onclick();
check(list.querySelectorAll('.shrink-item').length === 1, 'a new batch replaces the previous queue');
check(list.querySelectorAll('.shrink-state-ok').length === 1, 'the second batch renders its own result');

// A run in which every file is refused must not show a summary or a download
// list: there is nothing to report and nothing to download.
input.onchange({ target: { files: [alreadyTiny] } });
await go.onclick();
check(list.querySelectorAll('.shrink-state-warn').length === 1, 'a refused file is explained, not silently dropped');
check(summary.hidden === true, 'a batch with no results shows no summary');
check(downloads.hidden === true, 'a batch with no results shows no download list');
check(list.querySelectorAll('.shrink-download').length === 0, 'a batch with no results offers no download');

// Removing a row takes its download with it.
input.onchange({ target: { files: [textFile] } });
await go.onclick();
check(downloads.hidden === false, 'a batch with a result shows the download list');
const removeButton = list.querySelector('.shrink-remove');
check(Boolean(removeButton?.onclick), 'each row has a working remove control');
removeButton.onclick();
check(list.querySelectorAll('.shrink-item').length === 0, 'removing the last row empties the queue');
check(downloads.hidden === true, 'removing the last result hides the download list');
check(summary.hidden === true, 'removing the last result hides the summary');

// The clear control empties the queue without leaving a stale summary.
nodeFor('#shrinkClear').onclick();
check(list.querySelectorAll('.shrink-item').length === 0, 'clearing removes every row');
check(summary.hidden === true, 'clearing hides the summary');

// The page must not offer a run with nothing chosen.
check(go.disabled === true, 'the run button is disabled while the queue is empty');

/* ------------------------------------------------------------- static page */

// The HTML and the module must agree on the ids, or the page renders controls
// that do nothing.
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const ui = readFileSync(new URL('../src/shrink/shrink-ui.js', import.meta.url), 'utf8');
for (const id of new Set([...ui.matchAll(/querySelector\('#([\w-]+)'\)/g)].map(match => match[1]))) {
  // An id the module renders itself (#shrinkDownloadAll is inside the markup it
  // writes into #shrinkDownloads) does not belong in index.html.
  if (ui.includes('id="' + id + '"')) continue;
  check(html.includes('id="' + id + '"'), 'index.html defines #' + id + ', which shrink-ui.js looks up');
}
check(/<script[^>]+src="\.\/shrink-ui\.js"/.test(html), 'index.html loads shrink-ui.js from the same directory');
check(/href="#shrink"/.test(html), 'the carousel links to the shrink workspace');

/* ---------------------------------------------------------------- report --- */

if (failures) {
  console.error('\n' + failures + ' of ' + checks + ' interface checks failed.');
  process.exit(1);
}
console.log('PASS: all ' + checks + ' shrink interface checks succeeded.');
