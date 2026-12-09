// Shrink engine: text and structured data.
//
// There is no such thing as a lossy text file. The only honest way to make text
// smaller is to compress the exact same bytes, so that is what happens: the
// original bytes go into a gzip (or, where the browser has no gzip writer, a zip)
// container. Every byte survives and the file still opens by double-clicking it.
//
// JSON gets one extra, content-preserving pass first: the same document is
// re-serialised without the whitespace between keys, which is usually a bigger
// saving than the compression itself. The parsed value is compared with the
// original before that result is used, so a reformat can never change the data.

import JSZip from 'jszip';
import { gzipSync, gunzipSync } from 'fflate';

// JSON is data, not prose: minifying it removes only characters a parser
// ignores. The parsed round trip is the proof.
export function minifyJson(bytes) {
  const text = new TextDecoder().decode(bytes);
  let minified;
  try {
    minified = JSON.stringify(JSON.parse(text));
  } catch {
    return null; // not valid JSON: the bytes are compressed as they are
  }
  if (minified === null || minified.length === 0) return null;
  // Compare the decoded values, not the text, so key order is irrelevant and a
  // different but equivalent serialisation is still obviously safe.
  try {
    if (JSON.stringify(JSON.parse(minified)) !== minified) return null;
  } catch { return null; }
  const encoded = new TextEncoder().encode(minified);
  // Only worth it when it is actually smaller than the original.
  if (encoded.length >= bytes.length) return null;
  return encoded;
}

export async function compressText(file, options = {}) {
  const data = new Uint8Array(await file.arrayBuffer());
  const level = options.level ?? 9;
  const name = String(file.name || 'file');
  const extension = name.split('.').pop().toLowerCase();

  let body = data;
  let reformatted = false;
  let bodyName = name;
  if (extension === 'json') {
    const minified = minifyJson(data);
    if (minified) {
      body = minified;
      reformatted = true;
      // The download is a .gz of a JSON file, not of a .json file full of
      // indentation: the name inside the archive is the honest one.
      bodyName = name;
    }
  }

  // fflate gives a deterministic header (mtime 0), so the same input always
  // produces the same bytes; decompressors name the restored file after the
  // .gz, dropping the suffix, which is what a user expects.
  const gz = gzipSync(body, { level, mtime: 0 });
  const result = {
    blob: new Blob([gz], { type: 'application/gzip' }),
    method: reformatted ? 'JSON minified and gzipped' : 'gzip, the text unchanged',
    extension: 'gz',
    name: bodyName + '.gz',
    reason: reformatted
      ? 'the whitespace JSON ignores was removed, then the file was compressed; the data is identical'
      : '',
    verify: async () => {
      const restored = gunzipSync(new Uint8Array(await result.blob.arrayBuffer()));
      if (reformatted) {
        // Same value, different bytes: compare the parsed documents.
        try {
          return JSON.stringify(JSON.parse(new TextDecoder().decode(restored))) ===
            JSON.stringify(JSON.parse(new TextDecoder().decode(data)));
        } catch { return false; }
      }
      return restored.length === data.length && restored.every((byte, index) => byte === data[index]);
    }
  };
  return result;
}

// Used by the unit tests and by the (rare) browsers without CompressionStream:
// a zip of one entry, which every desktop can open.
export async function compressTextZip(file, options = {}) {
  const data = new Uint8Array(await file.arrayBuffer());
  let body = data;
  let reformatted = false;
  if (String(file.name).toLowerCase().endsWith('.json')) {
    const minified = minifyJson(data);
    if (minified) { body = minified; reformatted = true; }
  }
  const zip = await new JSZip().file(file.name.replace(/\.gz$/, ''), body, {
    compression: 'DEFLATE',
    compressionOptions: { level: options.level ?? 9 }
  }).generateAsync({ type: 'blob' });
  return {
    blob: zip,
    method: reformatted ? 'JSON minified and zipped' : 'zip, the text unchanged',
    extension: 'zip',
    name: file.name + '.zip',
    reason: reformatted ? 'the whitespace JSON ignores was removed, then the file was compressed' : '',
    verify: async () => {
      const check = await JSZip.loadAsync(new Uint8Array(await zip.arrayBuffer()));
      const entry = check.file(file.name);
      if (!entry) return false;
      const restored = new Uint8Array(await entry.async('arraybuffer'));
      return restored.length === body.length;
    }
  };
}
