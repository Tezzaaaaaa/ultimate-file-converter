// All directory icons use the same 24px outline as the controls in index.html.
const paths = {
  folder: '<path d="M3 18.5V5.6A1.6 1.6 0 0 1 4.6 4H10l2.3 2.7h7.1a1.6 1.6 0 0 1 1.6 1.6v10.2a1.6 1.6 0 0 1-1.6 1.6H4.6A1.6 1.6 0 0 1 3 18.5Z"/>',
  type: '<path d="M4 7V4h16v3m-8-3v16M8 20h8"/>',
  code: '<path d="M7 6.5 1.5 12 7 17.5m10-11 5.5 5.5-5.5 5.5M14 4l-4 16"/>',
  lock: '<rect x="4.5" y="10" width="15" height="11" rx="2.5"/><path d="M7.5 10V7a4.5 4.5 0 0 1 9 0v3M12 14.5v2"/>',
  converter: '<path d="M3 7h17l-4-4m5 14H4l4 4"/>',
  combine: '<rect x="6.5" y="2.5" width="15" height="15" rx="2.5"/><path d="M2.5 7v12a2.5 2.5 0 0 0 2.5 2.5h12m-10.5-8 3-3a1.4 1.4 0 0 1 2 0l1.7 1.7 3.2-3.2a1.4 1.4 0 0 1 2 0l3.1 3.1"/><circle cx="11" cy="7" r="1.25" fill="currentColor" stroke="none"/>',
  shrink: '<path d="m3 3 6.2 6.2M9.2 4v5.2H4M21 3l-6.2 6.2m0-5.2v5.2H20m1 11.8-6.2-6.2m0 5.2v-5.2H20M3 21l6.2-6.2m0 5.2v-5.2H4"/>',
  artwork: '<circle cx="12" cy="12" r="9.5"/><circle cx="12" cy="12" r="2.7"/><path d="M5.9 11A6.3 6.3 0 0 1 11 5.9M18.1 13a6.3 6.3 0 0 1-5.1 5.1"/>',
  'word-counter': '<path d="M3 7V4h10v3M8 4v16m-3 0h6m3-8h7m-7 4h7m-7 4h7"/>',
  'case-converter': '<path d="M2 18.5 7 5l5 13.5m-8.3-4.6h6.6m11.2 4.6v-5.4c0-3.4-3.5-4.1-6.1-2.4m6 3c-3.6-1-6.6-.1-6.6 2.4 0 2.9 4 3.5 6.6.5"/>',
  'unit-converter': '<rect x="2" y="7.5" width="20" height="9" rx="2" transform="rotate(-45 12 12)"/><path d="m5 12 2 2m1-5 2 2m1-5 2 2m1-5 2 2"/>',
  'percentage-calculator': '<path d="M20 4 4 20"/><circle cx="6.5" cy="6.5" r="2.8"/><circle cx="17.5" cy="17.5" r="2.8"/>',
  'html-viewer': '<rect x="2.5" y="3.5" width="19" height="17" rx="2.5"/><path d="M3 8h18M6 5.8h.1m3 0h.1m1.1 5.8L7.5 14l2.8 2.4m3.4-4.8 2.8 2.4-2.8 2.4"/>',
  'html-entities': '<path d="m5 8-3 4 3 4m14-8 3 4-3 4m-6-1.5c-4.5-1-6.2 4-2.4 4 2.8 0 4.8-3.4 4.8-6.9 0-3.1-1.1-5.4-3.3-5.4-3.6 0-4.4 5.8.9 10.3l2.2 2.4"/>',
  'json-formatter': '<path d="M8.5 2.5C6 2.5 5 4 5 6v3c0 1.5-.7 3-3 3 2.3 0 3 1.5 3 3v3c0 2 1 3.5 3.5 3.5m7-19C18 2.5 19 4 19 6v3c0 1.5.7 3 3 3-2.3 0-3 1.5-3 3v3c0 2-1 3.5-3.5 3.5"/>',
  'color-converter': '<path d="M12 2a10 10 0 0 0 0 20c1.1 0 2-.9 2-2 0-1.3-1.5-1.9-1.5-3.5 0-1.3 1-2.5 2.5-2.5h2c2.8 0 5-2 5-4C22 6 17.5 2 12 2Z"/><path d="M6.2 12h.1m1.5-4.2h.1m4.1-1.6h.1m4 1.6h.1" stroke-width="2.8"/>',
  base64: '<path d="M4 4h2v6m-2 0h4m8 4h2v6m-2 0h4"/><rect x="14" y="4" width="6" height="6" rx="2"/><rect x="4" y="14" width="6" height="6" rx="2"/>',
  'url-encoder': '<path d="M10 13.8a4.7 4.7 0 0 0 6.8-.4l3.3-3.3a4.7 4.7 0 0 0-6.6-6.6l-2.1 2.1m2.6 4.6a4.7 4.7 0 0 0-6.8.4l-3.3 3.3a4.7 4.7 0 0 0 6.6 6.6l2.1-2.1"/>',
  'uuid-generator': '<path d="M2.8 12a9.2 9.2 0 1 1 18.4 0M3 16c1.3-1.4 1.6-2.6 1.6-4.2M6 19c1.2-2 2-4.6 2-7a4 4 0 1 1 8 0 26 26 0 0 1-1.7 9.5m4-2.4c.6-2.3 1.1-4.6 1.1-7m-7.5 0c0 2.9-.6 5.9-2 8.8"/>',
  sha256: '<path d="M10 3 6.5 21M17.5 3 14 21M3.5 9H21M3 15h17.5"/>'
};

export function icon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${paths[name] || `<use href="#i-${name}"/>`}</svg>`;
}
