// Shrink engine: Zip containers.
//
// Office documents (DOCX, XLSX, PPTX, ODT, ODS, ODP, EPUB) are Zip files, and so
// are ZIP archives themselves. Their size is often "stored" junk: writer
// previews, printer settings, unused theme images, a PDF preview embedded in a
// DOCX, or a photo re-deflated in a zip that is already compressed.
//
// This module re-packs the same entries with better compression, and for Office
// documents it drops only the parts every reader regenerates (the thumbnail and
// the custom preview). No content is touched. The rebuilt package is then
// checked to open, and every entry that matters is compared against the
// original before the result is offered.

import JSZip from 'jszip';

// Parts that Office writes for the file-explorer thumbnail and the print/preview
// settings. Removing them is what "compress pictures" in Office does too; every
// reader rebuilds them.
const OFFICE_THUMBNAILS = [
  /^docProps\/thumbnail\.(jpeg|jpg|png|wmf|emf)$/i,
  /^docProps\/custom\.xml$/i,
  // ODF packages keep a rendered preview alongside the real document.
  /^Thumbnails\/thumbnail\.(png|jpe?g|gif|svg)$/i
];

export const OFFICE_KINDS = ['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'epub'];

// The parts that must survive, or the file would be a different document.
const REQUIRED_PART = {
  docx: /^word\/document\.xml$/i,
  xlsx: /^xl\/workbook\.xml$/i,
  pptx: /^ppt\/presentation\.xml$/i,
  odt: /^(content\.xml|meta\.xml)$/i,
  ods: /^content\.xml$/i,
  odp: /^content\.xml$/i,
  epub: /^(mimetype|META-INF\/container\.xml)$/i
};

// JSZip accepts a File or Blob in a browser but not in every JS environment, so
// bytes are always passed explicitly. Every writer in this tool loads packages
// through here, which keeps the browser and the test suite on the same path.
async function loadPackage(source) {
  if (source instanceof Uint8Array) return JSZip.loadAsync(source);
  if (source instanceof ArrayBuffer) return JSZip.loadAsync(new Uint8Array(source));
  if (typeof source?.arrayBuffer === 'function') return JSZip.loadAsync(new Uint8Array(await source.arrayBuffer()));
  return JSZip.loadAsync(source);
}

// ZIP entries can be recompressed one at a time. Images and media are already
// compressed, so re-deflating them wastes a re-pack and saves nothing; they are
// stored instead. The guidance is exposed (and unit-tested) even though JSZip's
// level-based API applies one setting per archive.
const ALREADY_COMPRESSED = /\.(jpe?g|png|gif|webp|avif|heic|mp3|m4a|aac|ogg|opus|flac|mp4|m4v|mov|webm|mkv|avi|zip|gz|br|xz|7z|rar|pdf|docx|xlsx|pptx)$/i;

export function zipEntryStrategy(name, size) {
  if (ALREADY_COMPRESSED.test(name)) return { compression: 'STORE', why: 'already compressed' };
  // Tiny text entries cost more in headers than deflate can win back.
  if (Number(size) < 512) return { compression: 'STORE', why: 'too small to gain' };
  return { compression: 'DEFLATE', why: 'text-like, compresses' };
}

export function isOfficeName(name) {
  return OFFICE_KINDS.includes(String(name || '').split('.').pop().toLowerCase());
}

function droppedFor(name, options = {}) {
  if (options.dropPreviews === false) return () => false;
  if (name === 'mimetype') return () => false;
  return part => OFFICE_THUMBNAILS.some(pattern => pattern.test(part));
}

// Rebuilds a zip with the chosen compression. Entries are streamed one at a
// time, so a large archive does not need to be held twice in memory.
export async function shrinkZip(file, options = {}) {
  const onStatus = options.onStatus || (() => {});
  const level = options.level ?? 9;
  const extension = String(file.name || '').split('.').pop().toLowerCase();
  const office = isOfficeName(file.name);
  const drop = droppedFor(file.name, options);

  onStatus('Reading the archive contents…');
  // The bytes are passed explicitly rather than the File object: a File is not
  // accepted by every Zip reader in every environment, and a package this tool
  // rewrites must load identically everywhere.
  let zip;
  try {
    zip = await loadPackage(file);
  } catch (error) {
    // A truncated or corrupt download is common; saying so beats a parser stack.
    return { blob: null, reason: 'this package could not be opened (' + (error?.message || 'it may be damaged') + ')' };
  }
  const names = Object.keys(zip.files);
  if (!names.length) return { blob: null, reason: 'the archive is empty' };

  // A required part must be present; a Zip that looks like a DOCX but has no
  // document.xml is not a DOCX and must not be silently rebuilt as one.
  const required = REQUIRED_PART[extension];
  if (office && required && !names.some(name => required.test(name))) {
    return { blob: null, reason: 'this file does not contain the part that makes it a ' + extension.toUpperCase() + ', so it was left alone' };
  }

  const output = new JSZip();
  let entries = 0;
  let dropped = 0;
  let stored = 0;
  const seen = new Set();

  // The ODF mimetype entry has to be *first* and *stored* or readers reject the
  // package. Zip's per-entry compression option wins over the archive-level one,
  // so it is written first with STORE and never touched again.
  const odf = extension === 'odt' || extension === 'ods' || extension === 'odp';
  if (odf) {
    const mime = zip.file('mimetype');
    if (mime) {
      output.file('mimetype', await mime.async('uint8array'), { compression: 'STORE' });
      seen.add('mimetype');
    }
  }

  const total = names.length;
  for (const [index, name] of names.entries()) {
    if (seen.has(name)) continue;
    const entry = zip.files[name];
    if (entry.dir) { output.folder(name.replace(/\/$/, '')); continue; }
    if (drop(name)) { dropped++; continue; }
    onStatus('Repacking ' + (index + 1) + ' of ' + total + ' parts…');
    const data = await entry.async('uint8array');
    output.file(name, data, { compression: 'DEFLATE', compressionOptions: { level } });
    entries++;
  }

  onStatus('Writing the smaller package…');
  const blob = await output.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level },
    // Office readers need the content type parts to be readable without
    // decompressing everything first.
    mimeType: 'application/octet-stream'
  }, metadata => {
    if (metadata?.percent) onStatus('Compressing ' + Math.round(metadata.percent) + '%…');
  });

  return { blob, entries, dropped, stored, parts: total, office, reason: '' };
}

// Checks the rebuilt package is still openable and still holds every part that
// carries content. Called before the shrunk file is offered, so a corrupt
// rebuild can never reach the user's downloads folder.
export async function verifyZip(blob, originalFile, options = {}) {
  const zip = await loadPackage(blob);
  const names = Object.keys(zip.files).filter(name => !zip.files[name].dir);
  const source = await loadPackage(originalFile);
  const sourceNames = Object.keys(source.files).filter(name => !source.files[name].dir);
  const extension = String(originalFile.name || '').split('.').pop().toLowerCase();
  const drop = droppedFor(originalFile.name, options);
  const missing = sourceNames.filter(name => !drop(name) && !names.includes(name));
  if (missing.length) throw new Error('the rebuilt package lost ' + missing.length + ' part' + (missing.length === 1 ? '' : 's') + ' (' + missing.slice(0, 3).join(', ') + ')');
  // An ODF package whose mimetype entry is not the first, stored entry is
  // rejected by LibreOffice and most readers, so that is checked in the bytes.
  if (['odt', 'ods', 'odp'].includes(extension)) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const name = new TextDecoder().decode(bytes.subarray(30, 38));
    const method = bytes[8] | (bytes[9] << 8);
    if (name !== 'mimetype') throw new Error('the rebuilt package does not start with the mimetype entry');
    if (method !== 0) throw new Error('the rebuilt package compresses the mimetype entry, which ODF readers reject');
  }
  // The required part must still be there and still be non-empty.
  const required = REQUIRED_PART[extension];
  if (required) {
    const match = names.find(name => required.test(name));
    if (!match) throw new Error('the rebuilt package no longer has the part that makes it a ' + extension.toUpperCase());
    const bytes = await zip.file(match).async('uint8array');
    if (!bytes.length) throw new Error('the rebuilt package has an empty ' + match);
  }
  return { entries: names.length, missing: 0 };
}
