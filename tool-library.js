import { initCarousel } from './src/library/carousel.js';
import { icon } from './src/library/icons.js';

// Each tool belongs to one group. File tool ids are also the original workspace
// anchors; smaller utilities create their workspace on first use.
const groups = [
  {
    id: 'files', name: 'Files & media', icon: 'folder', tools: [
      {
        id: 'converter', name: 'Convert files', tone: 'violet',
        description: 'Change the format of images, audio, video and documents.',
        hint: 'Add files, choose an output format for each one, then download individually or together.',
        tags: 'file converter conversion batch spreadsheet presentation frames archive mp3 m4a aac wav flac ogg opus mp4 mov webm mkv avi gif jpg jpeg png webp bmp tiff svg pdf zip txt md html docx odt rtf xlsx xls csv ods pptx odp'
      },
      {
        id: 'combine', name: 'Combine images', tone: 'blue',
        description: 'Turn a sequence of images into a GIF or video.',
        hint: 'Add images in any order, arrange the frames and set their timing. Export as GIF, APNG, WebP, MP4 or WebM.',
        tags: 'gif maker animation slideshow frames apng webp mp4 webm heic avif'
      },
      {
        id: 'shrink', name: 'Shrink files', tone: 'green',
        description: 'Reduce file size with custom compression settings.',
        hint: 'Choose a compression level or a target size. Only files that get smaller are offered for download.',
        tags: 'file optimisation optimize compressor compress reduce target size image audio video pdf document office zip text jpeg jpg png webp gif mp3 wav mp4 docx xlsx pptx'
      },
      {
        id: 'artwork', name: 'Album artwork', tone: 'orange',
        description: 'Find and embed cover art in your audio files.',
        hint: 'Search for cover art using song details, then embed the artwork and fill in missing tags. Searches require an internet connection.',
        tags: 'music tags cover art metadata song artist mp3 m4a flac wav aiff ogg opus'
      }
    ]
  },
  {
    id: 'text', name: 'Text & numbers', icon: 'type', tools: [
      {
        id: 'word-counter', name: 'Word counter', tone: 'pink', run: wordCounter,
        description: 'Count words, characters, sentences and paragraphs.', tags: 'writing word count reading time'
      },
      {
        id: 'case-converter', name: 'Case converter', tone: 'indigo', run: caseConverter,
        description: 'Switch between upper, lower, title and sentence case.', tags: 'writing uppercase lowercase alternating capitalise'
      },
      {
        id: 'unit-converter', name: 'Unit converter', tone: 'gold', run: unitConverter,
        description: 'Convert units of length, mass and temperature.', tags: 'calculators conversion metric imperial weight celsius fahrenheit kg lb cm inch'
      },
      {
        id: 'percentage-calculator', name: 'Percentage calculator', tone: 'teal', run: percentageCalculator,
        description: 'Calculate percentages and percentage changes.', tags: 'calculators percent increase decrease maths'
      }
    ]
  },
  {
    id: 'web', name: 'Code & design', icon: 'code', tools: [
      {
        id: 'html-viewer', name: 'HTML viewer', tone: 'orange', run: htmlViewer,
        description: 'Preview HTML in an isolated, offline browser frame.', tags: 'developer inspect render source webpage sandbox'
      },
      {
        id: 'json-formatter', name: 'JSON formatter', tone: 'green', run: jsonFormatter,
        description: 'Format, minify and validate JSON with readable errors.', tags: 'developer pretty print'
      },
      {
        id: 'html-entities', name: 'HTML entity encoder', tone: 'blue', run: htmlEntities,
        description: 'Escape HTML characters or decode entities into text.', tags: 'developer unescape encode decode'
      },
      {
        id: 'color-converter', name: 'Colour converter', tone: 'pink', run: colorConverter,
        description: 'Convert HEX colours into RGB and HSL values.', tags: 'color palette'
      }
    ]
  },
  {
    id: 'encoding', name: 'Encoding & security', icon: 'lock', tools: [
      {
        id: 'base64', name: 'Base64 encoder & decoder', tone: 'indigo', run: base64Tool,
        description: 'Encode text to Base64 or decode it back to text.', tags: 'developer base 64'
      },
      {
        id: 'url-encoder', name: 'URL encoder & decoder', tone: 'teal', run: urlTool,
        description: 'Encode or decode special characters in URLs.', tags: 'developer uri percent components'
      },
      {
        id: 'uuid-generator', name: 'UUID generator', tone: 'violet', run: uuidTool,
        description: 'Generate random UUID v4 identifiers in batches.', tags: 'developer guid random id'
      },
      {
        id: 'sha256', name: 'SHA-256 hash', tone: 'gold', run: hashTool,
        description: 'Create a SHA-256 digest from text in your browser.', tags: 'privacy checksum sha256 crypto'
      }
    ]
  }
];

const $ = (selector, root = document) => root.querySelector(selector);
const tools = groups.flatMap(group => group.tools);
const library = $('#toolLibrary');
const carousel = $('[data-carousel]');
const grid = $('#directoryGrid');
const search = $('#toolSearch');
const filters = $('#toolFilters');
const picker = $('#toolCategory');
const favouritesButton = $('#favourites');
const empty = $('#noResults');
const toolPage = $('#toolPage');
const panel = $('#utilityPanel');
const homeTitle = document.title;
let category = 'all';
let returnPosition;

// Only remember layout and starred ids. Storage can be unavailable in private
// windows or embedded previews; both controls still work for this visit.
function readPreference(key) {
  try { return JSON.parse(localStorage.getItem(`convert.${key}`)); } catch { return null; }
}
function savePreference(key, value) {
  try { localStorage.setItem(`convert.${key}`, JSON.stringify(value)); } catch { /* session only */ }
}
const saved = readPreference('favourites');
const favourites = new Set(Array.isArray(saved) ? saved : []);

function setLayout(layout) {
  grid.dataset.layout = layout;
  document.querySelectorAll('[data-view]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.view === layout));
  });
}

function toolIcon(tool) {
  return `<span class="tool-icon" data-tone="${tool.tone}">${icon(tool.id)}</span>`;
}

function toolCard(tool) {
  return `<div class="tool-entry">
    <a class="directory-card" data-tool="${tool.id}" href="#${tool.id}">
      ${toolIcon(tool)}
      <span class="card-copy"><strong>${tool.name}</strong><span>${tool.description}</span></span>
    </a>
    <button type="button" class="star-tool" data-favourite="${tool.id}" aria-pressed="${favourites.has(tool.id)}"
      aria-label="Favourite ${tool.name}" title="Toggle favourite">${icon('star')}</button>
  </div>`;
}

function renderTools() {
  const terms = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const starred = category === 'favourites';
  const matchingGroups = groups
    .filter(group => starred || category === 'all' || group.id === category)
    .map(group => ({
      name: group.name,
      tools: group.tools.filter(tool => {
        if (starred && !favourites.has(tool.id)) return false;
        const text = `${group.name} ${tool.name} ${tool.description} ${tool.tags}`.toLowerCase();
        return terms.every(term => text.includes(term));
      })
    }));
  const matches = matchingGroups.flatMap(group => group.tools);
  const count = matches.length;
  const sections = starred ? [{ name: 'Favourites', tools: matches }] : matchingGroups;
  grid.innerHTML = sections.filter(group => group.tools.length).map(group => `
    <details class="tool-group" open>
      <summary><h2>${group.name}<span class="tool-count">${group.tools.length}</span>${icon('chevron')}</h2></summary>
      <div class="tool-grid">${group.tools.map(toolCard).join('')}</div>
    </details>`).join('');

  picker.value = category;
  carousel.hidden = category !== 'all' || terms.length > 0;
  favouritesButton.setAttribute('aria-pressed', String(starred));
  for (const button of filters.children) {
    button.setAttribute('aria-pressed', String(button.dataset.category === category));
  }
  $('#resultStatus').textContent = `${count} ${starred ? 'favourite ' : ''}tool${count === 1 ? '' : 's'}`;
  empty.hidden = count !== 0;
  if (!count) {
    const noneSaved = starred && !favourites.size;
    $('h2', empty).textContent = noneSaved ? 'No favourites yet' : 'No matching tools';
    $('p', empty).textContent = noneSaved ? 'Select the star on a tool to save it here.' : 'Try another format, tool name or category.';
  }
}

// Keep each workspace mounted, including the converter queue and downloads, so
// visiting the library or another tool never clears work in progress.
function showRoute() {
  const tool = tools.find(item => location.hash === `#${item.id}`);
  if (!tool) {
    if (toolPage.hidden) return;
    document.title = homeTitle;
    toolPage.hidden = true;
    library.hidden = false;
    window.scrollTo({ top: returnPosition?.y || 0, behavior: 'instant' });
    returnPosition?.element.focus({ preventScroll: true });
    return;
  }

  library.hidden = true;
  toolPage.hidden = false;
  document.title = `${tool.name} — Ultimate Toolkit`;
  $('#toolTitle').textContent = tool.name;
  $('#toolDescription').textContent = tool.hint || tool.description;
  $('#toolIcon').innerHTML = toolIcon(tool);
  panel.hidden = !tool.run;
  if (tool.run && !document.getElementById(tool.id)) {
    const workspace = document.createElement('div');
    workspace.className = 'utility-workspace';
    workspace.id = tool.id;
    workspace.dataset.workspace = '';
    panel.append(workspace);
    tool.run(workspace);
  }
  for (const workspace of toolPage.querySelectorAll('[data-workspace]')) {
    workspace.hidden = workspace.id !== tool.id;
  }
  window.scrollTo({ top: 0, behavior: 'instant' });
  $('#toolTitle').focus({ preventScroll: true });
}

function browse(nextCategory) {
  category = nextCategory;
  search.value = '';
  returnPosition = null;
  renderTools();
  if (location.hash) location.hash = '';
  window.scrollTo({ top: 0, behavior: 'instant' });
}

// The carousel is a browsable featured-card view of the complete tool library,
// not just the handful of originally featured file utilities.
const carouselViewport = $('[data-carousel-viewport]', carousel);
carouselViewport.innerHTML = tools.map((tool, index) => `
  <article class="featured-slide" data-tone="${tool.tone}" aria-roledescription="slide"${index ? ' inert' : ''}>
    <div class="feature-copy">
      <span class="feature-label"><svg class="icon" aria-hidden="true"><use href="#i-feature"/></svg>${groups.find(group => group.tools.includes(tool))?.name || 'Featured tool'}</span>
      <h2>${tool.name}</h2>
      <p>${tool.description}</p>
      <a class="feature-action" href="#${tool.id}" draggable="false">Open ${tool.name} <svg class="icon" aria-hidden="true"><use href="#i-arrow"/></svg></a>
    </div>
    <div class="feature-art" aria-hidden="true"><svg><use href="#orbit"/></svg><span class="tool-icon" data-tone="${tool.tone}">${icon(tool.id)}</span></div>
  </article>`).join('');
initCarousel(carousel);
setLayout(readPreference('layout') === 'list' ? 'list' : 'grid');
const categories = [{ id: 'all', name: 'All tools', icon: 'grid' }, ...groups];
filters.innerHTML = categories.map(group =>
  `<button class="directory-filter" type="button" data-category="${group.id}">${icon(group.icon)}${group.name}</button>`
).join('');
for (const group of categories) picker.add(new Option(group.name, group.id));
picker.add(new Option('Favourites', 'favourites'));
picker.addEventListener('change', () => {
  category = picker.value;
  renderTools();
});
filters.addEventListener('click', event => {
  const button = event.target.closest('[data-category]');
  if (!button) return;
  category = button.dataset.category;
  renderTools();
  button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
});
$('.view-switch').addEventListener('click', event => {
  const button = event.target.closest('[data-view]');
  if (!button) return;
  setLayout(button.dataset.view);
  savePreference('layout', button.dataset.view);
});
grid.addEventListener('click', event => {
  const button = event.target.closest('[data-favourite]');
  if (!button) return;
  const id = button.dataset.favourite;
  if (favourites.has(id)) favourites.delete(id);
  else favourites.add(id);
  savePreference('favourites', [...favourites]);
  button.setAttribute('aria-pressed', String(favourites.has(id)));
  if (category === 'favourites') {
    const index = [...grid.querySelectorAll('.star-tool')].indexOf(button);
    renderTools();
    const remaining = grid.querySelectorAll('.star-tool');
    (remaining[Math.min(index, remaining.length - 1)] || $('button', empty)).focus();
  }
});
// Capture the originating link before the browser follows the fragment and
// moves focus. Returning to the directory restores both focus and scroll.
library.addEventListener('click', event => {
  const link = event.target.closest('a');
  if (link && !event.defaultPrevented) returnPosition = { element: link, y: window.scrollY };
});
$('.skip-link').addEventListener('click', event => {
  event.preventDefault();
  $('#main').focus();
  window.scrollTo({ top: 0, behavior: 'instant' });
});
favouritesButton.addEventListener('click', () => browse(category === 'favourites' && !library.hidden ? 'all' : 'favourites'));
$('.brand').addEventListener('click', () => browse('all'));
$('button', empty).addEventListener('click', () => { browse('all'); search.focus(); });
search.addEventListener('input', () => {
  if (library.hidden) {
    returnPosition = null;
    category = 'all';
    location.hash = '';
  }
  renderTools();
  window.scrollTo({ top: 0, behavior: 'instant' });
});
search.addEventListener('keydown', event => {
  if (event.key === 'Enter' && search.value.trim()) $('.directory-card', grid)?.click();
});
document.addEventListener('keydown', event => {
  if (event.key !== '/' || event.ctrlKey || event.altKey || event.metaKey || event.target.matches('input, textarea, select, [contenteditable]')) return;
  event.preventDefault();
  search.focus();
  search.select();
});
panel.addEventListener('click', async event => {
  const button = event.target.closest('[data-copy]');
  if (!button) return;
  const text = $('[data-output]', button.closest('.utility-workspace')).textContent;
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
    setTimeout(() => button.textContent = 'Copy', 1200);
  } catch { button.textContent = 'Select result to copy'; }
});
window.addEventListener('hashchange', showRoute);
renderTools();
showRoute();

function field(label,placeholder="Enter or paste text…",value=""){return '<label class="utility-field"><span>'+label+'</span><textarea data-input placeholder="'+placeholder+'">'+value+'</textarea></label>';}
function output(label="Result"){return '<div class="utility-output"><div class="utility-output-head"><strong>'+label+'</strong><button type="button" class="utility-copy" data-copy>Copy</button></div><pre data-output aria-live="polite"></pre></div>';}
function wordCounter(root){root.innerHTML=field("Your text")+'<div class="utility-stats" data-stats><div><strong>0</strong><span>Words</span></div><div><strong>0</strong><span>Characters</span></div><div><strong>0</strong><span>Sentences</span></div><div><strong>0</strong><span>Paragraphs</span></div></div><p class="utility-hint" data-reading>Reading time: less than a minute</p>';const input=$("[data-input]",root);input.addEventListener("input",()=>{const v=input.value.trim(),words=v?v.match(/\S+/g)||[]:[],chars=input.value.length,sentences=v?(v.match(/[.!?]+(?=\s|$)/g)||[]).length:0,paragraphs=v?v.split(/\n\s*\n/).filter(x=>x.trim()).length:0;const vals=[words.length,chars,sentences,paragraphs];$("[data-stats]",root).innerHTML=vals.map((n,i)=>'<div><strong>'+n+'</strong><span>'+["Words","Characters","Sentences","Paragraphs"][i]+'</span></div>').join("");$("[data-reading]",root).textContent="Reading time: "+(words.length?Math.max(1,Math.ceil(words.length/200))+" min":"less than a minute");});}
function caseConverter(root){root.innerHTML=field("Text to convert")+'<div class="utility-actions"><button data-case="upper">UPPERCASE</button><button data-case="lower">lowercase</button><button data-case="title">Title Case</button><button data-case="sentence">Sentence case</button><button data-case="alternating">aLtErNaTiNg</button></div>'+output();root.addEventListener("click",e=>{const b=e.target.closest("[data-case]");if(!b)return;const v=$("[data-input]",root).value;let result=v;if(b.dataset.case==="upper")result=v.toUpperCase();if(b.dataset.case==="lower")result=v.toLowerCase();if(b.dataset.case==="title")result=v.toLowerCase().replace(/\b([\p{L}\p{N}])/gu,m=>m.toUpperCase());if(b.dataset.case==="sentence")result=v.toLowerCase().replace(/(^\s*[\p{L}]|[.!?]\s+[\p{L}])/gu,m=>m.toUpperCase());if(b.dataset.case==="alternating")result=[...v].map((c,i)=>i%2?c.toLowerCase():c.toUpperCase()).join("");$("[data-output]",root).textContent=result;});}
function jsonFormatter(root){root.innerHTML=field("JSON input")+'<div class="utility-actions"><button data-json="pretty">Format JSON</button><button data-json="minify">Minify JSON</button><button data-json="validate">Validate</button></div>'+output("Formatted JSON")+'<p class="utility-hint" data-status role="status">Paste JSON to get started.</p>';root.addEventListener("click",e=>{const b=e.target.closest("[data-json]");if(!b)return;const status=$("[data-status]",root),out=$("[data-output]",root);try{const parsed=JSON.parse($("[data-input]",root).value);out.textContent=b.dataset.json==="minify"?JSON.stringify(parsed):JSON.stringify(parsed,null,2);status.textContent="Valid JSON.";status.dataset.state="success";}catch(err){out.textContent="";status.textContent="Invalid JSON: "+err.message;status.dataset.state="error";}});}
function base64Tool(root){root.innerHTML=field("Input text or Base64")+'<div class="utility-actions"><button data-b64="encode">Encode to Base64</button><button data-b64="decode">Decode Base64</button></div>'+output();root.addEventListener("click",e=>{const b=e.target.closest("[data-b64]");if(!b)return;const v=$("[data-input]",root).value;try{$("[data-output]",root).textContent=b.dataset.b64==="encode"?btoa(unescape(encodeURIComponent(v))):decodeURIComponent(escape(atob(v.trim())));}catch{$("[data-output]",root).textContent="Unable to decode. Check that the input is valid Base64.";}});}
function urlTool(root){root.innerHTML=field("Text or URL component")+'<div class="utility-actions"><button data-url="encode">Encode</button><button data-url="decode">Decode</button></div>'+output();root.addEventListener("click",e=>{const b=e.target.closest("[data-url]");if(!b)return;try{$("[data-output]",root).textContent=b.dataset.url==="encode"?encodeURIComponent($("[data-input]",root).value):decodeURIComponent($("[data-input]",root).value);}catch{$("[data-output]",root).textContent="Invalid encoded input.";}});}
function uuidTool(root){root.innerHTML='<p class="utility-hint">Generate one or more random UUID version 4 identifiers.</p><label class="utility-field"><span>Quantity</span><input type="number" min="1" max="100" value="5" data-quantity></label><div class="utility-actions"><button data-generate>Generate UUIDs</button></div>'+output("Generated UUIDs");root.addEventListener("click",e=>{if(!e.target.closest("[data-generate]"))return;const n=Math.max(1,Math.min(100,Number($("[data-quantity]",root).value)||1));$("[data-output]",root).textContent=Array.from({length:n},()=>crypto.randomUUID()).join("\n");});}
function hashTool(root){root.innerHTML=field("Text to hash")+'<div class="utility-actions"><button data-hash>Generate SHA-256</button></div>'+output("SHA-256 digest")+'<p class="utility-hint">Hashing runs locally with the browser Web Crypto API.</p>';root.addEventListener("click",async e=>{if(!e.target.closest("[data-hash]"))return;const bytes=new TextEncoder().encode($("[data-input]",root).value),digest=await crypto.subtle.digest("SHA-256",bytes);$("[data-output]",root).textContent=[...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,"0")).join("");});}

function unitConverter(root){
 const groups={Length:{m:1,km:1000,cm:.01,mm:.001,mi:1609.344,yd:.9144,ft:.3048,in:.0254},Mass:{kg:1,g:.001,mg:.000001,lb:.45359237,oz:.028349523125,t:1000},Temperature:{C:"C",F:"F",K:"K"}};
 root.innerHTML='<div class="utility-fields-row"><label class="utility-field"><span>Quantity</span><input type="number" step="any" data-value value="1"></label><label class="utility-field"><span>Measure</span><select data-group><option>Length</option><option>Mass</option><option>Temperature</option></select></label></div><div class="utility-fields-row"><label class="utility-field"><span>From</span><select data-from></select></label><label class="utility-field"><span>To</span><select data-to></select></label></div><div class="utility-actions"><button data-convert>Convert</button></div>'+output("Converted value");
 const group=$("[data-group]",root),from=$("[data-from]",root),to=$("[data-to]",root);
 function options(){const keys=Object.keys(groups[group.value]);from.innerHTML=keys.map(k=>'<option>'+k+'</option>').join("");to.innerHTML=keys.map(k=>'<option>'+k+'</option>').join("");to.selectedIndex=Math.min(1,keys.length-1);}
 group.addEventListener("change",options);options();
 root.addEventListener("click",e=>{if(!e.target.closest("[data-convert]"))return;const n=Number($("[data-value]",root).value),a=from.value,b=to.value;let result;if(!Number.isFinite(n))result="Enter a valid number.";else if(group.value==="Temperature"){const c=a==="C"?n:a==="F"?(n-32)*5/9:n-273.15;result=b==="C"?c:b==="F"?c*9/5+32:c+273.15;}else result=n*groups[group.value][a]/groups[group.value][b];$("[data-output]",root).textContent=typeof result==="number"?Number(result.toPrecision(10))+" "+b:result;});
}
function colorConverter(root){
 root.innerHTML='<label class="utility-field"><span>HEX colour</span><input data-hex value="#6366f1" placeholder="#6366f1"></label><div class="utility-actions"><button data-color>Convert colour</button></div><div class="color-preview" data-preview></div>'+output("Colour values");
 root.addEventListener("click",e=>{if(!e.target.closest("[data-color]"))return;let h=$("[data-hex]",root).value.trim().replace(/^#/,"");if(/^[0-9a-f]{3}$/i.test(h))h=[...h].map(x=>x+x).join("");if(!/^[0-9a-f]{6}$/i.test(h)){$("[data-output]",root).textContent="Enter a valid 3- or 6-digit HEX colour.";return;}const n=parseInt(h,16),r=n>>16,g=n>>8&255,b=n&255;const rr=r/255,gg=g/255,bb=b/255,max=Math.max(rr,gg,bb),min=Math.min(rr,gg,bb),d=max-min;let hue=0,s=0,l=(max+min)/2;if(d){s=d/(1-Math.abs(2*l-1));switch(max){case rr:hue=60*(((gg-bb)/d)%6);break;case gg:hue=60*((bb-rr)/d+2);break;default:hue=60*((rr-gg)/d+4);}}hue=(hue+360)%360;const hex="#"+h.toUpperCase();$("[data-output]",root).textContent=hex+"\nRGB: "+r+", "+g+", "+b+"\nHSL: "+Math.round(hue)+"°, "+Math.round(s*100)+"%, "+Math.round(l*100)+"%";$("[data-preview]",root).style.background=hex;});
}
function percentageCalculator(root){
 root.innerHTML='<div class="utility-fields-row"><label class="utility-field"><span>Percentage (%)</span><input type="number" step="any" data-percent value="15"></label><label class="utility-field"><span>Value</span><input type="number" step="any" data-amount value="200"></label></div><div class="utility-actions"><button data-percent-of>Calculate percentage</button></div><div class="utility-fields-row"><label class="utility-field"><span>Original value</span><input type="number" step="any" data-old value="100"></label><label class="utility-field"><span>New value</span><input type="number" step="any" data-new value="125"></label></div><div class="utility-actions"><button data-change>Calculate percentage change</button></div>'+output("Calculation");
 root.addEventListener("click",e=>{const out=$("[data-output]",root);if(e.target.closest("[data-percent-of]")){const p=Number($("[data-percent]",root).value),v=Number($("[data-amount]",root).value);out.textContent=Number.isFinite(p*v/100)?(p*v/100).toString():"Enter valid numbers.";}if(e.target.closest("[data-change]")){const old=Number($("[data-old]",root).value),next=Number($("[data-new]",root).value);out.textContent=!Number.isFinite(old)||!Number.isFinite(next)?"Enter valid numbers.":old===0?"Original value cannot be zero.":(((next-old)/Math.abs(old))*100).toFixed(4).replace(/\\.0+$/,"")+"%";}});
}
function htmlViewer(root){
  root.innerHTML=field("HTML source")+
   '<div class="utility-actions html-viewer-actions">'+
   '<button type="button" data-html-upload>Upload HTML</button><button type="button" data-html-clear>Clear</button><button type="button" data-html-copy>Copy source</button><button type="button" data-html-paste>Paste</button><button type="button" data-html-render>Refresh preview</button><button type="button" data-html-download>Download HTML</button>'+
   '<input type="file" data-html-file accept=".html,.htm,text/html" hidden></div>'+
   '<div class="html-viewer-toolbar"><label><input type="checkbox" data-html-live checked> Live preview</label><label>Viewport <select data-html-viewport><option value="100%">Responsive</option><option value="1440px">Desktop · 1440px</option><option value="1024px">Laptop · 1024px</option><option value="768px">Tablet · 768px</option><option value="390px">Mobile · 390px</option><option value="375px">Small mobile · 375px</option></select></label><div class="html-viewer-zoom"><button type="button" data-html-zoom="-">−</button><output data-html-zoom-value>100%</output><button type="button" data-html-zoom="+">+</button></div></div>'+
   '<div class="html-viewer-frame" data-html-frame><div class="html-viewer-label"><span>LIVE PREVIEW</span><span data-html-size>Responsive · 100%</span><button type="button" data-html-fullscreen aria-pressed="false">⛶ Fullscreen</button></div><div class="html-viewer-canvas"><iframe title="HTML preview" sandbox="" referrerpolicy="no-referrer"></iframe></div></div>'+
   '<p class="utility-hint" role="status" aria-live="polite" data-html-status>Upload an HTML file or paste source. Previewing is local; scripts and external network requests are disabled.</p>';
  const input=$("[data-input]",root),frame=$("iframe",root),status=$("[data-html-status]",root),fileInput=$("[data-html-file]",root);
  const viewport=$("[data-html-viewport]",root),zoomOutput=$("[data-html-zoom-value]",root),frameWrap=$("[data-html-frame]",root),canvas=$(".html-viewer-canvas",root),sizeLabel=$("[data-html-size]",root),live=$("[data-html-live]",root),fullscreen=$("[data-html-fullscreen]",root);
  let zoom=100,fullscreenActive=false;
  input.placeholder="Paste a complete HTML document or an HTML fragment…";
  input.value='<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>My page</title>\n<style>body{font:16px system-ui;padding:2rem;color:#202433}h1{color:#6258d9}</style>\n</head>\n<body>\n<h1>Hello, world!</h1>\n<p>Your HTML preview appears here.</p>\n</body>\n</html>';
  function safeDocument(source){
    const policy='<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data: blob:; style-src \'unsafe-inline\'; font-src data:; media-src data: blob:\">';
    if(/<head\b[^>]*>/i.test(source))return source.replace(/<head\b[^>]*>/i,match=>match+policy);
    if(/<html\b[^>]*>/i.test(source))return source.replace(/<html\b[^>]*>/i,match=>match+'<head>'+policy+'</head>');
    return '<!doctype html><html><head>'+policy+'</head><body>'+source+'</body></html>';
  }
  function renderPreview(){frame.srcdoc=safeDocument(input.value);status.textContent="Preview refreshed. Scripts and external network requests remain disabled.";}
  function applyViewport(){
    const width=viewport.value;frame.style.width=width;frame.style.maxWidth="none";frame.style.transform="scale("+zoom/100+")";frame.style.transformOrigin="top left";
    canvas.style.minHeight=(420*100/zoom)+"px";canvas.style.overflow="auto";
    sizeLabel.textContent=(width==="100%"?"Responsive":width)+" · "+zoom+"%";zoomOutput.textContent=zoom+"%";
  }
  function setFullscreen(value){
    fullscreenActive=value;frameWrap.classList.toggle("is-fullscreen",value);fullscreen.setAttribute("aria-pressed",String(value));fullscreen.textContent=value?"✕ Exit fullscreen":"⛶ Fullscreen";
    document.body.classList.toggle("html-viewer-fullscreen-open",value);
    if(value)frameWrap.scrollTop=0;
  }
  async function toggleFullscreen(){
    if(!fullscreenActive){
      setFullscreen(true);
      if(frameWrap.requestFullscreen){try{await frameWrap.requestFullscreen();}catch{/* CSS fullscreen fallback remains active. */}}
    }else{
      setFullscreen(false);
      if(document.fullscreenElement&&document.exitFullscreen){try{await document.exitFullscreen();}catch{/* CSS fallback already closed. */}}
    }
  }
  root.addEventListener("click",async e=>{
   if(e.target.closest("[data-html-upload]")){fileInput.click();return;}
   if(e.target.closest("[data-html-clear]")){input.value="";fileInput.value="";renderPreview();status.textContent="Source and preview cleared.";return;}
   if(e.target.closest("[data-html-copy]")){try{await navigator.clipboard.writeText(input.value);status.textContent="HTML source copied.";}catch{input.focus();input.select();status.textContent="Clipboard unavailable. Select the source and copy it manually.";}return;}
   if(e.target.closest("[data-html-paste]")){try{const pasted=await navigator.clipboard.readText();if(!pasted){status.textContent="Clipboard is empty.";return;}input.value=pasted;renderPreview();status.textContent="HTML source pasted and preview refreshed.";}catch{status.textContent="Clipboard access denied. Use your device’s Paste command in the source field.";input.focus();}return;}
   if(e.target.closest("[data-html-render]")){renderPreview();return;}
   if(e.target.closest("[data-html-fullscreen]")){await toggleFullscreen();return;}
   const zoomButton=e.target.closest("[data-html-zoom]");
   if(zoomButton){zoom=Math.max(50,Math.min(150,zoom+(zoomButton.dataset.htmlZoom==="+"?10:-10)));applyViewport();return;}
   if(e.target.closest("[data-html-download]")){const blob=new Blob([input.value],{type:"text/html;charset=utf-8"}),url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download="preview.html";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);status.textContent="HTML file downloaded.";}
  });
  viewport.addEventListener("change",applyViewport);
  live.addEventListener("change",()=>{if(live.checked)renderPreview();});
  input.addEventListener("input",()=>{status.textContent=live.checked?"Source changed. Updating preview…":"Source changed. Refresh preview when ready.";if(live.checked){clearTimeout(input._htmlPreviewTimer);input._htmlPreviewTimer=setTimeout(renderPreview,350);}});
  fileInput.addEventListener("change",async()=>{const file=fileInput.files?.[0];if(!file)return;if(!/\\.html?$/i.test(file.name)&&file.type!=="text/html"){status.textContent="Choose an .html or .htm file.";fileInput.value="";return;}try{input.value=await file.text();renderPreview();status.textContent="Loaded "+file.name+"."; }catch{status.textContent="Could not read that HTML file."; }});
  frameWrap.addEventListener("fullscreenchange",()=>{if(!document.fullscreenElement&&fullscreenActive)setFullscreen(false);});
  document.addEventListener("fullscreenchange",()=>{if(!document.fullscreenElement&&fullscreenActive)setFullscreen(false);});
  document.addEventListener("keydown",e=>{if(e.key==="Escape"&&fullscreenActive)setFullscreen(false);});
  window.addEventListener('hashchange', () => {
    if (location.hash !== '#html-viewer' && fullscreenActive) toggleFullscreen();
  });
  applyViewport();renderPreview();
}
function htmlEntities(root){
 root.innerHTML=field("Text or HTML entities")+'<div class="utility-actions"><button data-entity="encode">Escape HTML</button><button data-entity="decode">Decode entities</button></div>'+output();
 root.addEventListener("click",e=>{const b=e.target.closest("[data-entity]");if(!b)return;let v=$("[data-input]",root).value;if(b.dataset.entity==="encode")v=v.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");else v=v.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|#39);/gi,(all,code)=>{if(code[0]==="#"){const n=code[1].toLowerCase()==="x"?parseInt(code.slice(2),16):parseInt(code.slice(1),10);return Number.isInteger(n)&&n>=0&&n<=0x10FFFF&&!(n>=0xD800&&n<=0xDFFF)?String.fromCodePoint(n):all;}return ({amp:"&",lt:"<",gt:">",quot:'"',apos:"'","#39":"'"}[code.toLowerCase()]||all);});$("[data-output]",root).textContent=v;});
}
