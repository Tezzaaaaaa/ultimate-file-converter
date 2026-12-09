// Album artwork engine.
//
// Reads the metadata already inside an audio or video file, finds the matching
// album cover, and writes that cover back into the file with the metadata
// intact. Everything runs in the browser: only the cover *search* leaves the
// device, and only the artist/album/title text is sent.
//
// Writers:
//   ID3v2.3  - MP3 (prepended), WAV ('id3 ' chunk), AIFF and DSF (appended)
//   MP4      - M4A, MP4, MOV, ALAC ('ilst' + 'covr' inside 'moov')
//   FLAC     - Vorbis comments + PICTURE metadata block
//   FFmpeg   - OGG, OPUS and other containers, via METADATA_BLOCK_PICTURE

const LOOKUP_TIMEOUT = 12000;
const ARTWORK_TIMEOUT = 20000;

/* ----------------------------------------------------------------- bytes */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');
const latinDecoder = new TextDecoder('windows-1252');

export function concatBytes(list) {
  let length = 0;
  for (const part of list) length += part.length;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of list) { out.set(part, offset); offset += part.length; }
  return out;
}

const be16 = value => new Uint8Array([(value >> 8) & 255, value & 255]);
const be32 = value => new Uint8Array([(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]);
const le32 = value => new Uint8Array([value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255]);
const be64 = value => concatBytes([be32(Math.floor(value / 4294967296)), be32(value % 4294967296)]);
const syncsafe = value => new Uint8Array([(value >>> 21) & 127, (value >>> 14) & 127, (value >>> 7) & 127, value & 127]);
const readSyncsafe = (data, at) => (data[at] << 21) | (data[at + 1] << 14) | (data[at + 2] << 7) | data[at + 3];
const readBe32 = (data, at) => ((data[at] << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3]) >>> 0;
const readLe32 = (data, at) => (data[at] | (data[at + 1] << 8) | (data[at + 2] << 16) | (data[at + 3] << 24)) >>> 0;
const readBe64 = (data, at) => readBe32(data, at) * 4294967296 + readBe32(data, at + 4);

const ascii = value => {
  const bytes = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) bytes[i] = value.charCodeAt(i) & 255;
  return bytes;
};

const latin = value => {
  const bytes = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    bytes[i] = code < 256 ? code : 63;
  }
  return bytes;
};

const startsWith = (data, bytes, at = 0) => {
  if (!data || data.length < at + bytes.length) return false;
  for (let i = 0; i < bytes.length; i++) if (data[at + i] !== bytes[i]) return false;
  return true;
};

const fourCC = (data, at) => String.fromCharCode(data[at], data[at + 1], data[at + 2], data[at + 3]);

/* ----------------------------------------------------------------- image */

// Browser image encoders differ by platform, so each one is probed once.
let encoderSupport = null;
function supportsEncoder(type) {
  encoderSupport = encoderSupport || {};
  if (type in encoderSupport) return encoderSupport[type];
  let ok = false;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 2;
    ok = canvas.toDataURL(type).startsWith('data:' + type);
  } catch { ok = false; }
  encoderSupport[type] = ok;
  return ok;
}

function loadImageElement(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('the artwork image could not be loaded'));
    img.src = url;
  });
}

// Some image hosts do not answer a scripted fetch, so an <img> is the fallback.
async function decodeArtwork(url) {
  try {
    const response = await fetch(url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const blob = await response.blob();
    if (!blob.type.startsWith('image/')) throw new Error('not an image');
    return await createImageBitmap(blob);
  } catch {
    return await loadImageElement(url);
  }
}

async function canvasBytes(canvas, type, quality) {
  const blob = await new Promise(resolve => canvas.toBlob(resolve, type, quality));
  if (!blob) throw new Error('this browser could not encode the artwork image');
  return new Uint8Array(await blob.arrayBuffer());
}

// Cover art is normalised to a square, sensibly sized square JPEG (or PNG from
// browsers without a JPEG encoder) so every container can carry it.
export async function prepareArtworkImage(bitmap, options = {}) {
  const maxSize = options.maxSize || 1000;
  const width = bitmap.width || bitmap.naturalWidth || 1;
  const height = bitmap.height || bitmap.naturalHeight || 1;
  const side = Math.max(1, Math.round(Math.min(maxSize, Math.max(width, height))));
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = side;
  const context = canvas.getContext('2d');
  context.imageSmoothingQuality = 'high';
  const crop = Math.min(width, height);
  context.drawImage(bitmap, (width - crop) / 2, (height - crop) / 2, crop, crop, 0, 0, side, side);

  if (supportsEncoder('image/jpeg')) {
    return { data: await canvasBytes(canvas, 'image/jpeg', 0.9), mime: 'image/jpeg', extension: 'jpg', width: side, height: side };
  }
  if (supportsEncoder('image/png')) {
    return { data: await canvasBytes(canvas, 'image/png'), mime: 'image/png', extension: 'png', width: side, height: side };
  }
  return { data: await canvasBytes(canvas, 'image/webp', 0.9), mime: 'image/webp', extension: 'webp', width: side, height: side };
}

// Embedded pictures are often labelled with the wrong MIME type, which makes
// players reject them. The real format is sniffed from the bytes.
export function imageMimeFromBytes(data) {
  if (!data || !data.length) return '';
  if (startsWith(data, [0xFF, 0xD8, 0xFF])) return 'image/jpeg';
  if (startsWith(data, [0x89, 0x50, 0x4E, 0x47])) return 'image/png';
  if (startsWith(data, ascii('GIF8'))) return 'image/gif';
  if (startsWith(data, ascii('RIFF')) && startsWith(data, ascii('WEBP'), 8)) return 'image/webp';
  if (startsWith(data, ascii('BM'))) return 'image/bmp';
  return '';
}

/* -------------------------------------------------------------- ID3v2.x */

// ID3v2.3 is written because every player reads it. Sizes are plain big-endian
// in v2.3 and syncsafe in v2.4; both are read here.
const ID3_TEXT = { title: 'TIT2', artist: 'TPE1', album: 'TALB', albumartist: 'TPE2', date: 'TYER', genre: 'TCON', composer: 'TCOM', track: 'TRCK', disc: 'TPOS' };
const ID3_REVERSE = Object.fromEntries(Object.entries(ID3_TEXT).map(([key, id]) => [id, key]));

function firstNull(data, from) {
  for (let i = from; i < data.length; i++) if (data[i] === 0) return i;
  return data.length;
}

function firstDoubleNull(data, from) {
  for (let i = from; i + 1 < data.length; i += 2) if (data[i] === 0 && data[i + 1] === 0) return i;
  return Math.max(from, data.length - 1);
}

function decodeId3Text(body) {
  if (!body.length) return '';
  const encoding = body[0];
  const payload = body.subarray(1);
  if (encoding === 1 && payload.length >= 2) {
    const bomBE = payload[0] === 0xFE && payload[1] === 0xFF;
    const bomLE = payload[0] === 0xFF && payload[1] === 0xFE;
    const start = bomBE || bomLE ? 2 : 0;
    const swapped = new Uint8Array(Math.max(0, payload.length - start));
    for (let i = 0; i + 1 < swapped.length; i += 2) {
      swapped[i] = payload[start + i + 1];
      swapped[i + 1] = payload[start + i];
    }
    if (bomLE && !bomBE) return textDecoder.decode(payload.subarray(start)).replace(/\0+$/, '');
    return textDecoder.decode(swapped).replace(/\0+$/, '');
  }
  if (encoding === 2) {
    const swapped = new Uint8Array(payload.length + (payload.length % 2));
    for (let i = 0; i + 1 < payload.length; i += 2) { swapped[i] = payload[i + 1]; swapped[i + 1] = payload[i]; }
    return textDecoder.decode(swapped).replace(/\0+$/, '');
  }
  if (encoding === 3) return textDecoder.decode(payload).replace(/\0+$/, '');
  return latinDecoder.decode(payload).replace(/\0+$/, '');
}

function parseApic(body) {
  if (body.length < 4) return null;
  const encoding = body[0];
  const mimeEnd = firstNull(body, 1);
  let mime = latinDecoder.decode(body.subarray(1, mimeEnd)).trim();
  const type = body[mimeEnd + 1];
  const descriptionStart = mimeEnd + 2;
  const wide = encoding === 1 || encoding === 2;
  const descriptionEnd = wide ? firstDoubleNull(body, descriptionStart) : firstNull(body, descriptionStart);
  const description = decodeId3Text(new Uint8Array([encoding, ...body.subarray(descriptionStart, descriptionEnd)]));
  const dataStart = descriptionEnd + (wide ? 2 : 1);
  const picture = body.subarray(dataStart);
  if (!picture.length || picture.length < 4) return null;
  const sniffed = imageMimeFromBytes(picture);
  if (!sniffed && !/^image\//.test(mime)) return null;
  return { data: picture, mime: sniffed || mime, type: type || 0, description };
}

export function readId3(data) {
  const result = { present: false, version: 0, tags: {}, artwork: null, totalSize: 0, frames: [] };
  if (!startsWith(data, ascii('ID3'))) return result;
  const version = data[3];
  if (version < 2 || version > 4) return result;
  result.present = true;
  result.version = version;
  const flags = data[5];
  const bodySize = readSyncsafe(data, 6);
  const end = Math.min(data.length, 10 + bodySize);
  const footer = flags & 0x10 ? 10 : 0;
  result.totalSize = Math.min(data.length, 10 + bodySize + footer);

  let at = 10;
  if (flags & 0x40) at += version >= 4 ? readSyncsafe(data, at) : readBe32(data, at) + 4;

  while (at + 10 <= end) {
    if (data[at] === 0) break;
    const id = fourCC(data, at);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const size = version >= 4 ? readSyncsafe(data, at + 4) : readBe32(data, at + 4);
    if (!size || at + 10 + size > end) break;
    const body = data.subarray(at + 10, at + 10 + size);
    result.frames.push({ id, bytes: data.slice(at, at + 10 + size) });

    const key = ID3_REVERSE[id];
    if (key && result.tags[key] === undefined) result.tags[key] = decodeId3Text(body).trim();
    else if (id === 'COMM' && result.tags.comment === undefined) {
      const encoding = body[0];
      const wide = encoding === 1 || encoding === 2;
      const separator = wide ? firstDoubleNull(body, 4) : firstNull(body, 4);
      const value = body.subarray(separator + (wide ? 2 : 1));
      if (value.length) result.tags.comment = decodeId3Text(new Uint8Array([encoding, ...value])).trim();
    } else if (id === 'TXXX') {
      const encoding = body[0];
      const wide = encoding === 1 || encoding === 2;
      const separator = wide ? firstDoubleNull(body, 1) : firstNull(body, 1);
      const description = decodeId3Text(new Uint8Array([encoding, ...body.subarray(1, separator)])).toLowerCase();
      if (!result.tags[description] && description.length < 40) {
        result.tags[description] = decodeId3Text(new Uint8Array([encoding, ...body.subarray(separator + (wide ? 2 : 1))])).trim();
      }
    } else if (id === 'APIC') {
      const picture = parseApic(body);
      if (picture && (!result.artwork || (picture.type === 3 && result.artwork.type !== 3))) result.artwork = picture;
    }
    at += 10 + size;
  }

  // A trailing ID3v1 tag duplicates title/artist/album for older players.
  if (data.length > 128 && fourCC(data, data.length - 128) === 'TAG') {
    const v1 = data.subarray(data.length - 125);
    const read = (offset, length) => latinDecoder.decode(v1.subarray(offset, offset + length)).replace(/\0.*$/, '').trim();
    result.tags.title = result.tags.title || read(0, 30);
    result.tags.artist = result.tags.artist || read(30, 30);
    result.tags.album = result.tags.album || read(60, 30);
    result.tags.date = result.tags.date || read(90, 4);
  }
  for (const key of Object.keys(result.tags)) if (!result.tags[key]) delete result.tags[key];
  return result;
}

// WAV files written by other tools keep their tags in a RIFF LIST/INFO chunk
// rather than in ID3. Both are read so a file's metadata is never missed.
const RIFF_INFO = { INAM: 'title', IART: 'artist', IPRD: 'album', ICRD: 'date', IGNR: 'genre', ITRK: 'track', ICMT: 'comment', ICOP: 'copyright' };

export function readRiffInfo(data) {
  const tags = {};
  if (!(startsWith(data, ascii('RIFF')) && startsWith(data, ascii('WAVE'), 8))) return tags;
  let at = 12;
  while (at + 8 <= data.length) {
    const id = fourCC(data, at);
    const size = readLe32(data, at + 4);
    if (at + 8 + size > data.length) break;
    if (id === 'LIST' && startsWith(data, ascii('INFO'), at + 8)) {
      let cursor = at + 12;
      while (cursor + 8 <= at + 8 + size) {
        const key = fourCC(data, cursor);
        const length = readLe32(data, cursor + 4);
        if (cursor + 8 + length > at + 8 + size) break;
        const value = latinDecoder.decode(data.subarray(cursor + 8, cursor + 8 + length)).replace(/\0+$/, '').trim();
        const tag = RIFF_INFO[key];
        if (tag && value && !tags[tag]) tags[tag] = value;
        cursor += 8 + length + (length % 2);
      }
    }
    at += 8 + size + (size % 2);
  }
  return tags;
}

function id3Frame(id, payload) {
  return concatBytes([ascii(id), be32(payload.length), new Uint8Array([0, 0]), payload]);
}

function id3TextFrame(id, value) {
  // Encoding 3 is UTF-8: keeps non-Latin titles readable when players honour it.
  const utf8 = id3Frame(id, concatBytes([new Uint8Array([3]), textEncoder.encode(value)]));
  const plain = latinDecoder.decode(textEncoder.encode(value));
  // Fall back to ISO-8859-1 when the value is pure ASCII anyway.
  if (plain === value) return id3Frame(id, concatBytes([new Uint8Array([0]), latin(value)]));
  return utf8;
}

function id3ApicFrame(artwork) {
  const mime = /^image\/(jpeg|png|gif|webp)$/.test(artwork.mime) ? artwork.mime : 'image/jpeg';
  const body = concatBytes([
    new Uint8Array([0]),                 // ISO-8859-1 description
    latin(mime), new Uint8Array([0]),
    new Uint8Array([3]),                 // front cover
    latin('Album cover'), new Uint8Array([0]),
    artwork.data
  ]);
  return id3Frame('APIC', body);
}

// Frames that are replaced when the matching tag is edited. Everything else is
// copied through byte for byte, so ratings, replay gain and lyrics survive.
const ID3_REPLACEABLE = new Set([...Object.values(ID3_TEXT), 'APIC', 'COMM']);
const TAG_TO_ID3 = [
  ['title', 'TIT2'], ['artist', 'TPE1'], ['album', 'TALB'], ['albumartist', 'TPE2'],
  ['date', 'TYER'], ['genre', 'TCON'], ['composer', 'TCOM'], ['track', 'TRCK'], ['disc', 'TPOS']
];

export function buildId3({ tags = {}, artwork = null, existingFrames = [] }) {
  const editing = new Set(TAG_TO_ID3.filter(([key]) => tags[key] !== undefined && tags[key] !== '').map(([, id]) => id));
  const replacing = new Set(editing);
  if (artwork) replacing.add('APIC');
  // Editing one text field does not throw away the other text frames.
  const frames = existingFrames.filter(frame => !replacing.has(frame.id) && !(artwork && frame.id === 'APIC'));
  const ordered = [];
  for (const [key, id] of TAG_TO_ID3) {
    if (!editing.has(id)) continue;
    ordered.push({ id, bytes: id3TextFrame(id, String(tags[key])) });
  }
  if (artwork) ordered.push({ id: 'APIC', bytes: id3ApicFrame(artwork) });
  const body = concatBytes([...frames.map(frame => frame.bytes), ...ordered.map(frame => frame.bytes)]);
  const padding = new Uint8Array(body.length % 1024 === 0 ? 0 : 1024 - (body.length % 1024));
  return concatBytes([ascii('ID3'), new Uint8Array([3, 0, 0]), syncsafe(body.length), body, padding]);
}

// Replaces (or adds) the ID3 tag that belongs to a file's audio payload.
export function withId3Tag(payload, tag, options = {}) {
  const existing = readId3(payload);
  const audio = existing.present ? payload.subarray(existing.totalSize) : payload;
  return concatBytes([tag, audio]);
}

/* ---------------------------------------------------------- FLAC blocks */

const FLAC_STREAMINFO = 0;
const FLAC_VORBIS_COMMENT = 4;
const FLAC_PICTURE = 6;

export function readFlacBlocks(data) {
  const empty = { blocks: [], tags: {}, entries: [], artwork: null, audioOffset: 0, valid: false };
  if (!startsWith(data, ascii('fLaC'))) return empty;
  const blocks = [];
  let at = 4;
  while (at + 4 <= data.length) {
    const header = data[at];
    const last = (header & 0x80) !== 0;
    const type = header & 0x7F;
    const length = (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3];
    if (at + 4 + length > data.length) break;
    blocks.push({ type, last, length, start: at, data: data.subarray(at + 4, at + 4 + length) });
    at += 4 + length;
    if (last) break;
  }
  const comment = blocks.find(block => block.type === FLAC_VORBIS_COMMENT);
  const entries = comment ? parseVorbisEntries(comment.data) : [];
  const pictures = blocks.filter(block => block.type === FLAC_PICTURE).map(block => parseFlacPicture(block.data)).filter(Boolean);
  const tags = {};
  const map = { TITLE: 'title', ARTIST: 'artist', ALBUM: 'album', ALBUMARTIST: 'albumartist', DATE: 'date', YEAR: 'date', GENRE: 'genre', TRACKNUMBER: 'track', ISRC: 'isrc', DESCRIPTION: 'comment', COMMENT: 'comment' };
  for (const entry of entries) {
    const key = map[entry.key];
    if (key && tags[key] === undefined) tags[key] = entry.value;
  }
  return {
    blocks,
    tags,
    entries,
    artwork: pictures.find(picture => picture.type === 3) || pictures[0] || null,
    audioOffset: at,
    valid: blocks.some(block => block.type === FLAC_STREAMINFO)
  };
}

function parseVorbisEntries(block) {
  const entries = [];
  if (block.length < 8) return entries;
  let at = 0;
  const vendorLength = readLe32(block, at); at += 4 + vendorLength;
  if (at + 4 > block.length) return entries;
  const count = readLe32(block, at); at += 4;
  for (let i = 0; i < count && at + 4 <= block.length; i++) {
    const length = readLe32(block, at); at += 4;
    if (at + length > block.length) break;
    const raw = textDecoder.decode(block.subarray(at, at + length));
    at += length;
    const split = raw.indexOf('=');
    if (split < 1) continue;
    entries.push({ key: raw.slice(0, split).toUpperCase(), raw, value: raw.slice(split + 1) });
  }
  return entries;
}

function parseFlacPicture(block) {
  try {
    let at = 0;
    const type = readBe32(block, at); at += 4;
    const mimeLength = readBe32(block, at); at += 4;
    const mime = latinDecoder.decode(block.subarray(at, at + mimeLength)); at += mimeLength;
    const descriptionLength = readBe32(block, at); at += 4;
    const description = textDecoder.decode(block.subarray(at, at + descriptionLength)); at += descriptionLength;
    at += 16; // width, height, colour depth, palette colours
    if (at + 4 > block.length) return null;
    const dataLength = readBe32(block, at); at += 4;
    const picture = block.subarray(at, at + dataLength);
    if (!picture.length) return null;
    return { data: picture, mime: imageMimeFromBytes(picture) || mime || 'image/jpeg', type: type || 3, description };
  } catch { return null; }
}

function buildVorbisComments(entries, tags = {}) {
  const map = { title: 'TITLE', artist: 'ARTIST', album: 'ALBUM', albumartist: 'ALBUMARTIST', date: 'DATE', genre: 'GENRE', track: 'TRACKNUMBER', isrc: 'ISRC', comment: 'COMMENT' };
  const editing = new Map();
  for (const [key, field] of Object.entries(map)) {
    if (tags[key]) editing.set(field, String(tags[key]));
  }
  // Unknown comments (replay gain, ISRC, catalogue numbers) are kept.
  const kept = entries
    .filter(entry => !editing.has(entry.key) && !(entry.key === 'YEAR' && editing.has('DATE')))
    .map(entry => entry.raw);
  const added = [...editing.entries()].map(([field, value]) => field + '=' + value);
  const all = [...kept, ...added].map(entry => textEncoder.encode(entry));
  const vendor = textEncoder.encode('Convert artwork tool');
  return concatBytes([le32(vendor.length), vendor, le32(all.length), ...all.map(entry => concatBytes([le32(entry.length), entry]))]);
}

function buildFlacPicture(artwork) {
  const mime = latin(artwork.mime || 'image/jpeg');
  return concatBytes([
    be32(3), be32(mime.length), mime,
    be32(0),                          // empty description
    be32(artwork.width || 0), be32(artwork.height || 0), be32(24), be32(0),
    be32(artwork.data.length), artwork.data
  ]);
}

export function writeFlac(data, { tags = {}, artwork = null }) {
  const parsed = readFlacBlocks(data);
  if (!parsed.valid) throw new Error('this FLAC file has no readable metadata blocks');
  const audio = data.subarray(parsed.audioOffset);
  const keep = parsed.blocks.filter(block => block.type !== FLAC_VORBIS_COMMENT && block.type !== FLAC_PICTURE);
  const blocks = keep.map(block => ({ type: block.type, data: block.data }));
  blocks.push({ type: FLAC_VORBIS_COMMENT, data: buildVorbisComments(parsed.entries, tags) });
  if (artwork) blocks.push({ type: FLAC_PICTURE, data: buildFlacPicture(artwork) });
  const headers = blocks.map((block, index) => concatBytes([
    new Uint8Array([(index === blocks.length - 1 ? 0x80 : 0) | block.type]),
    new Uint8Array([(block.data.length >> 16) & 255, (block.data.length >> 8) & 255, block.data.length & 255]),
    block.data
  ]));
  return concatBytes([ascii('fLaC'), ...headers, audio]);
}

/* ------------------------------------------------------------- MP4 atoms */

function readAtoms(data, start, end) {
  const atoms = [];
  let at = start;
  while (at + 8 <= end) {
    let size = readBe32(data, at);
    const type = fourCC(data, at + 4);
    let headerSize = 8;
    if (size === 1) {
      if (at + 16 > end) break;
      size = readBe64(data, at + 8);
      headerSize = 16;
    } else if (size === 0) {
      size = end - at;
    }
    if (size < headerSize || at + size > end) break;
    atoms.push({ type, start: at, end: at + size, headerSize, bodyStart: at + headerSize, bodyEnd: at + size });
    at += size;
  }
  return atoms;
}

function childAtoms(data, atom) {
  // 'meta' is a full atom: version/flags precede its children.
  const offset = atom.type === 'meta' ? 4 : 0;
  return readAtoms(data, atom.bodyStart + offset, atom.bodyEnd);
}

function findAtom(data, start, end, path) {
  let atoms = readAtoms(data, start, end);
  let current = null;
  for (const name of path) {
    current = atoms.find(atom => atom.type === name);
    if (!current) return null;
    atoms = childAtoms(data, current);
  }
  return current;
}

function mp4DataValue(body) {
  if (body.length < 9) return '';
  const kind = readBe32(body, 0) & 0xFFFFFF;
  const value = body.subarray(8);
  // 'trkn'/'disk' store track and total as 16-bit numbers.
  if (kind === 0 && body.length === 16) return String((value[2] << 8) | value[3]);
  return textDecoder.decode(value);
}

const MP4_KEY_TO_TAG = { '\u00A9nam': 'title', '\u00A9ART': 'artist', '\u00A9alb': 'album', 'aART': 'albumartist', '\u00A9day': 'date', '\u00A9gen': 'genre', '\u00A9wrt': 'composer', '\u00A9cmt': 'comment', 'trkn': 'track', 'disk': 'disc', '\u00A9too': 'encoder' };

export function readMp4(data) {
  const result = { tags: {}, artwork: null, moov: null };
  const moov = findAtom(data, 0, data.length, ['moov']);
  if (!moov) return result;
  result.moov = moov;
  const meta = findAtom(data, moov.bodyStart, moov.bodyEnd, ['udta', 'meta']) ||
    findAtom(data, moov.bodyStart, moov.bodyEnd, ['meta']);
  const ilst = meta ? findAtom(data, meta.bodyStart + 4, meta.bodyEnd, ['ilst']) : null;
  if (!ilst) return result;
  for (const item of readAtoms(data, ilst.bodyStart, ilst.bodyEnd)) {
    const child = readAtoms(data, item.bodyStart, item.bodyEnd).find(atom => atom.type === 'data');
    if (!child) continue;
    const body = data.subarray(child.bodyStart, child.bodyEnd);
    if (item.type === 'covr') {
      if (!result.artwork) {
        const picture = data.subarray(child.bodyStart + 8, child.bodyEnd);
        const mime = imageMimeFromBytes(picture);
        if (mime) result.artwork = { data: picture, mime, type: 3, description: '' };
      }
      continue;
    }
    const key = MP4_KEY_TO_TAG[item.type];
    if (key && result.tags[key] === undefined) result.tags[key] = mp4DataValue(body).trim();
  }
  for (const key of Object.keys(result.tags)) if (!result.tags[key]) delete result.tags[key];
  return result;
}

function atom(type, ...parts) {
  const body = concatBytes(parts);
  return concatBytes([be32(body.length + 8), ascii(type), body]);
}

function mp4TextItem(type, value) {
  return atom(type, atom('data', be32(1), be32(0), textEncoder.encode(String(value))));
}

function mp4NumberItem(type, value) {
  const number = Number(value) || 0;
  return atom(type, atom('data', be32(0), be32(0), be16(0), be16(number), be16(0), be16(0)));
}

function mp4CoverItem(artwork) {
  const kind = artwork.mime === 'image/png' ? 14 : 13; // 13 = JPEG, 14 = PNG
  return atom('covr', atom('data', be32(kind), be32(0), artwork.data));
}

// Splices a rebuilt udta/meta/ilst into moov, leaving every other atom (audio,
// chapters, video tracks) byte-identical. The moov size header is rebuilt too.
export function writeMp4(data, { tags = {}, artwork = null }) {
  const moov = findAtom(data, 0, data.length, ['moov']);
  if (!moov) throw new Error('this file has no moov atom, so artwork cannot be attached');
  const meta = findAtom(data, moov.bodyStart, moov.bodyEnd, ['udta', 'meta']);
  const items = new Map();

  if (meta) {
    const ilst = findAtom(data, meta.bodyStart + 4, meta.bodyEnd, ['ilst']);
    if (ilst) {
      for (const item of readAtoms(data, ilst.bodyStart, ilst.bodyEnd)) items.set(item.type, data.slice(item.start, item.end));
    }
  }

  for (const [key, type] of [['title', '\u00A9nam'], ['artist', '\u00A9ART'], ['album', '\u00A9alb'], ['albumartist', 'aART'], ['date', '\u00A9day'], ['genre', '\u00A9gen'], ['composer', '\u00A9wrt'], ['comment', '\u00A9cmt']]) {
    if (tags[key] === undefined || tags[key] === '') continue;
    items.set(type, mp4TextItem(type, tags[key]));
  }
  if (tags.track) items.set('trkn', mp4NumberItem('trkn', tags.track));
  if (tags.disc) items.set('disk', mp4NumberItem('disk', tags.disc));
  if (artwork) items.set('covr', mp4CoverItem(artwork));

  const ilst = atom('ilst', ...items.values());
  // 'meta' must keep its handler (hdlr) atom; some parsers ignore an ilst
  // inside a meta that has none.
  const metaExtras = [];
  if (meta) {
    for (const child of readAtoms(data, meta.bodyStart + 4, meta.bodyEnd)) {
      if (child.type === 'hdlr' || child.type === 'keys') metaExtras.push(data.slice(child.start, child.end));
    }
  }
  if (!metaExtras.length) metaExtras.push(atom('hdlr', be32(0), be32(0), ascii('mdir'), ascii('appl'), new Uint8Array(9)));
  const metaAtom = atom('meta', be32(0), ...metaExtras, ilst);

  const moovChildren = readAtoms(data, moov.bodyStart, moov.bodyEnd);
  if (!moovChildren.some(child => ['mvhd', 'trak'].includes(child.type))) {
    throw new Error('this file is not a valid MP4/M4A container');
  }
  const oldUdta = moovChildren.find(child => child.type === 'udta');
  // Any non-metadata children of the old udta (copyright, custom keys) survive.
  const extras = oldUdta
    ? readAtoms(data, oldUdta.bodyStart, oldUdta.bodyEnd).filter(child => child.type !== 'meta').map(child => data.subarray(child.start, child.end))
    : [];
  const udta = atom('udta', ...extras, metaAtom);

  const children = [];
  for (const child of moovChildren) {
    if (child.type === 'udta') { children.push(udta); continue; }
    children.push(data.subarray(child.start, child.end));
  }
  if (!oldUdta) children.push(udta);

  const body = concatBytes(children);
  const header = moov.headerSize === 16
    ? concatBytes([be32(1), ascii('moov'), be64(body.length + 16)])
    : concatBytes([be32(body.length + 8), ascii('moov')]);
  return concatBytes([data.subarray(0, moov.start), header, body, data.subarray(moov.end)]);
}

/* ------------------------------------------------------- apple music store */

// The Apple Music Artwork Finder (bendodson.com) browses Apple's store catalogue
// for artwork. The same catalogue answers here through Apple's keyless store
// API, so no token is needed: search or look up an ID, then request the store
// image at its largest size instead of the 100 px thumbnail the API returns.
const APPLE_STORE = 'https://itunes.apple.com/';
const APPLE_COUNTRIES = ['', 'au', 'gb', 'ca', 'nz', 'de', 'fr', 'jp', 'br'];
// 3000 px is the biggest size the store image service reliably serves.
const APPLE_ART_SIZE = '3000x3000bb';
const APPLE_ART_PATTERN = /\/\d+x\d+(bb|cc|sc|sr|dw)?\.(jpg|jpeg|png|webp)$/i;

// Turns a 100 px thumbnail into the full-size store artwork. Anything that is
// not a store image URL is left alone.
export function appleArtworkUrl(template) {
  const url = clean(template);
  if (!url) return '';
  if (!APPLE_ART_PATTERN.test(url)) return url;
  const extension = /\.(png|webp)$/i.exec(url)?.[1]?.toLowerCase() || 'jpg';
  return url.replace(APPLE_ART_PATTERN, '/' + APPLE_ART_SIZE + '.' + extension);
}

function appleCandidate(row, entity) {
  const album = clean(row.collectionName);
  return {
    source: 'Apple Music',
    provider: 'apple',
    title: entity === 'song' ? clean(row.trackName) : '',
    artist: clean(row.artistName),
    album: album || clean(row.trackName),
    date: String(row.releaseDate || '').slice(0, 4),
    artworkUrl: appleArtworkUrl(row.artworkUrl100 || row.artworkUrl60 || row.artworkUrl30)
  };
}

// A storefront can list a release another one does not carry, so the searches
// try the default store first and then a few English-language ones.
async function appleStore(path, params) {
  for (const country of ['', 'au', 'gb', 'us']) {
    const base = country ? 'https://' + country + '.itunes.apple.com/' : APPLE_STORE;
    const query = new URLSearchParams(params);
    const json = await fetchJsonEither(base + path + '?' + query.toString()).catch(() => null);
    const results = json?.results;
    if (Array.isArray(results) && results.length) return results;
  }
  return [];
}

// Reads the ID and media type out of an Apple Music share link, the way the
// Artwork Finder accepts a URL. Returns null when the link is not one.
export function parseAppleMusicUrl(value) {
  let url;
  try { url = new URL(clean(value)); } catch { return null; }
  const host = url.hostname.toLowerCase();
  if (!/(^|\.)(music|itunes)\.apple\.com$/.test(host)) return null;
  const kind = url.pathname.match(/\/(album|song|artist|music-video|playlist|station|curator)\//)?.[1];
  if (!kind) return null;
  // A track inside an album link is selected with ?i=NNN; that track is the more
  // precise search, so it wins over the album ID.
  const trackId = url.searchParams.get('i');
  const pathId = url.pathname.match(/\/(?:id)?(\d{6,})$/)?.[1] || url.pathname.match(/\/(\d{6,})(?:\/|$)/)?.[1];
  const id = trackId || pathId;
  if (!id) return null;
  return { kind, id, country: url.pathname.split('/')[1] || '' };
}

export async function appleMusicFromUrl(value) {
  const link = parseAppleMusicUrl(value);
  if (!link) return { link: null, candidates: [] };
  const candidates = await appleFromUrl(link).catch(() => []);
  return { link, candidates: candidates.filter(candidate => candidate.artworkUrl) };
}

async function appleFromUrl(link) {
  const lookup = async (id, entity) => appleStore('lookup', { id, entity, limit: '12' });
  const rows = await lookup(link.id, link.kind === 'artist' ? 'album' : link.kind === 'album' || link.kind === 'song' ? 'song' : 'song');
  const entity = rows.some(row => row.collectionName) ? 'song' : 'album';
  const out = rows.map(row => appleCandidate(row, entity));
  if (!out.length && link.kind !== 'album') out.push(...(await lookup(link.id, 'album')).map(row => appleCandidate(row, 'album')));
  return out.filter(candidate => candidate.artworkUrl);
}

/* -------------------------------------------------------------- searching */

const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();

// Names such as "01 - Artist - Title (Official Audio).mp3" are the last resort
// when a file carries no tags at all.
export function guessFromFileName(name) {
  const base = clean(String(name || '').replace(/\.[^.]+$/, '').replace(/[_]+/g, ' '));
  const withoutBrackets = clean(base.replace(/[[(][^\])]*[\])]/g, ' '));
  const withoutNoise = clean(withoutBrackets
    .replace(/\b(official|lyrics?|audio|video|visualiser|visualizer|hd|hq|remaster|remastered|clip|music video)\b/gi, ' ')
    .replace(/\b\d{3,4}p\b/gi, ' ')
    .replace(/\b(free )?download\b/gi, ' '));
  // "01. Artist - Title", "01 - Artist - Title" and "Artist - Title" all have to
  // split the same way, so a leading track number is dropped before splitting.
  const withoutTrackNumber = clean(withoutNoise.replace(/^(?:\d{1,3}|[A-Za-z]\d)[\s._)\]]*[-.)]?\s+(?=\S)/, ''));
  const parts = (withoutTrackNumber || withoutNoise).split(/\s+[-–—]\s+|\s+-\s+/).map(clean).filter(Boolean);
  if (parts.length >= 2 && isSearchable(parts[0])) {
    return { artist: clean(parts[0].replace(/^\[?\d+[\])]?[\s._-]*/, '')), title: parts.slice(1).join(' - ') };
  }
  // "audio_2024_05_01" and "track 3" carry no song name, so nothing is guessed.
  const title = withoutTrackNumber || withoutNoise || base;
  return { artist: '', title: isSearchable(title) ? title : '' };
}

// A filename like "audio_2024_05_01.mp3" or "recording 3" produces a search
// term that matches thousands of unrelated releases. Anything without a real
// word in it is not searched.
export function isSearchable(value) {
  const text = clean(value);
  if (text.length < 2) return false;
  // Needs at least two letters in a row: "2024 05 01", "03" and "x" all fail.
  if (!/[a-z]{2,}/i.test(normalise(text))) return false;
  // Pure timestamps and camera-style names are not track titles.
  if (/^\d{1,4}([\s._-]\d{1,4}){1,5}$/.test(text)) return false;
  return true;
}

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeout || LOOKUP_TIMEOUT);
  try {
    return await fetch(url, {
      mode: 'cors',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: options.headers || {},
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url, options) {
  const response = await fetchWithTimeout(url, options);
  if (!response.ok) throw new Error('service responded ' + response.status);
  return await response.json();
}

// Apple's store API is JSONP-first and does not always allow cross-origin reads,
// so a blocked fetch falls back to loading it as a script with a callback. This
// is the transport the Apple Music Artwork Finder itself relies on.
let jsonpCounter = 0;
export function fetchJsonp(url, { timeout = LOOKUP_TIMEOUT, param = 'callback' } = {}) {
  return new Promise((resolve, reject) => {
    if (typeof document === 'undefined') { reject(new Error('JSONP needs a browser')); return; }
    const name = '__artworkLookup' + (++jsonpCounter) + '_' + Date.now();
    const script = document.createElement('script');
    const timer = setTimeout(() => { finish(); reject(new Error('the lookup timed out')); }, timeout);
    function finish() {
      clearTimeout(timer);
      delete window[name];
      script.remove();
    }
    window[name] = data => { finish(); resolve(data); };
    script.onerror = () => { finish(); reject(new Error('the lookup could not be loaded')); };
    script.src = url + (url.includes('?') ? '&' : '?') + param + '=' + name;
    script.async = true;
    document.head.append(script);
  });
}

// Tries a cross-origin read, then retries the same URL as JSONP. Apple's store
// answers both; the other services are plain CORS. The callback parameter is
// stripped from the JSONP attempt so the request is never wrapped twice.
async function fetchJsonEither(url, options) {
  try {
    return await fetchJson(url, options);
  } catch (error) {
    if (typeof document === 'undefined') throw error;
    const bare = url.replace(/([?&])callback=[^&]*/g, '$1').replace(/[?&]$/, '').replace('?&', '?');
    return await fetchJsonp(bare);
  }
}

export function normalise(value) {
  return clean(value).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/['’`"]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

// Words that change a release but not the track it came from. They are ignored
// when deciding whether two titles are "the same song", and punished when they
// differ (a different artist on a collaboration is not the same release).
const VERSION_WORDS = new Set(['live', 'remaster', 'remastered', 'remasterd', 'deluxe', 'edition', 'expanded',
  'anniversary', 'acoustic', 'instrumental', 'mono', 'stereo', 'demo', 'radio', 'edit', 'version', 'mix',
  'remix', 'reprise', 'bonus', 'single', 'ep', 'explicit', 'clean', 'original', 'soundtrack', 'ost']);

function wordSet(value) {
  return normalise(value).split(' ').filter(word => word && !VERSION_WORDS.has(word));
}

// Word overlap in both directions, ignoring release qualifiers. Symmetric, so
// "Demo Album" matches "Demo Album Live" but not "Totally Different Album"
// (which merely contains the word "Album").
function sharedWords(a, b) {
  const left = wordSet(a);
  const right = wordSet(b);
  if (!left.length || !right.length) return 0;
  const rightSet = new Set(right);
  const leftSet = new Set(left);
  const forward = left.filter(word => rightSet.has(word)).length / left.length;
  const backward = right.filter(word => leftSet.has(word)).length / right.length;
  return Math.min(forward, backward);
}

// Similarity of two tag strings: exact, contained, or longest common subsequence,
// never allowing a short string to score highly against a long unrelated one.
export function similarity(a, b) {
  const left = normalise(a);
  const right = normalise(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  const shorter = left.length <= right.length ? left : right;
  const longer = shorter === left ? right : left;
  // "The" matches "The Dark Side of the Moon" by substring; that is not a match.
  if (shorter.length < 4 && shorter !== longer) return 0;
  let same;
  if (longer.includes(shorter)) same = shorter.length;
  else {
    const row = new Array(shorter.length + 1).fill(0);
    for (let i = 1; i <= longer.length; i++) {
      let diagonal = 0;
      for (let j = 1; j <= shorter.length; j++) {
        const temp = row[j];
        row[j] = longer[i - 1] === shorter[j - 1] ? diagonal + 1 : Math.max(row[j], row[j - 1]);
        diagonal = temp;
      }
    }
    same = row[shorter.length];
  }
  return same / Math.max(left.length, right.length);
}

// How close one field is: the better of plain similarity and shared words, so
// "Demo Album" / "Demo Album (Deluxe Edition)" counts as a match while
// "Demo Album" / "Totally Different Album" does not.
export function closeness(a, b) {
  return Math.max(similarity(a, b), sharedWords(a, b) * 0.95);
}

// Accepting a candidate needs strong agreement on the fields we know about.
// Anything less is noise: a search for one word matches hundreds of releases.
export function isConfidentCandidate(candidate, tags, minimum = 0.82) {
  let agree = 0;
  let total = 0;
  let compared = 0;
  const weigh = (candidateValue, tagValue, weight) => {
    if (!clean(tagValue) || !clean(candidateValue)) return;
    const close = closeness(candidateValue, tagValue);
    agree += weight * close;
    total += weight;
    compared += 1;
  };
  const artistClose = clean(tags.artist) && clean(candidate.artist) ? closeness(candidate.artist, tags.artist) : 0;
  weigh(candidate.artist, tags.artist, 2);
  weigh(candidate.album, tags.album, 1.5);
  weigh(candidate.title, tags.title, 1.5);
  if (!compared) return false;
  // An album lookup returns the artist but no track title, so a single compared
  // field is fine when it is the artist and it matches exactly.
  if (compared === 1) {
    if (artistClose >= 0.98) return true;
    // Otherwise the one field has to be a distinctive album name ("Demo Album",
    // not "Greatest Hits") matching almost exactly.
    return Boolean(clean(candidate.album) && clean(tags.album)) && wordSet(tags.album).length >= 2 && closeness(candidate.album, tags.album) >= 0.95;
  }
  return total > 0 && agree / total >= minimum;
}

// Whether the artist field is worth a discography lookup on its own.
function likelyArtist(tags) {
  return isSearchable(tags.artist) && wordSet(tags.artist).length >= 1;
}

// Browsing is the flip side of matching: the user is asking "show me this
// artist's albums", so a candidate only has to be by that artist (or contain
// that title). Disagreement on album or track is the point, not a flaw.
export function isRelevantCandidate(candidate, tags) {
  const artist = clean(tags.artist);
  const title = clean(tags.title);
  const album = clean(tags.album);
  const hasArtist = Boolean(clean(candidate.artist));
  const artistClose = hasArtist && artist ? closeness(candidate.artist, artist) : 0;
  const titleClose = clean(candidate.title) && title ? closeness(candidate.title, title) : 0;
  const albumClose = clean(candidate.album) && album ? closeness(candidate.album, album) : 0;

  if (artist) {
    // The artist has to match: "show every album by this artist" must not
    // include other artists, or browsing turns into the noise problem again.
    // Album and track names are then unconstrained — listing the discography is
    // the whole point — and only affect the order.
    return hasArtist && artistClose >= 0.8;
  }
  if (title) return titleClose >= 0.6 || albumClose >= 0.6;
  if (album) return albumClose >= 0.6;
  return false;
}

// Ranking for browse results: the artist first, then how well the album or
// track matches what was typed. Stable and simple so the grid keeps a sensible
// order without hiding anything.
export function scoreBrowsedCandidate(candidate, tags) {
  const artistClose = clean(tags.artist) && clean(candidate.artist) ? closeness(candidate.artist, tags.artist) : 0;
  const albumClose = clean(tags.album) && clean(candidate.album) ? closeness(candidate.album, tags.album) : 0;
  const titleClose = clean(tags.title) && clean(candidate.title) ? closeness(candidate.title, tags.title) : 0;
  let score = artistClose * 2;
  if (clean(tags.album)) score += albumClose * 1.5;
  if (clean(tags.title)) score += Math.max(titleClose, albumClose) * 1.5;
  // Prefer results that name the release over bare track hits, so the grid
  // reads like a discography.
  if (clean(candidate.album)) score += 0.4;
  return score;
}

export function scoreCandidate(candidate, tags) {
  let score = 0;
  if (tags.album) score += 3 * closeness(candidate.album, tags.album);
  if (tags.title) score += 1.6 * closeness(candidate.title, tags.title);
  if (tags.artist) score += 2 * closeness(candidate.artist, tags.artist);
  // An unknown artist is only fine when the album or track matched exactly.
  if (!clean(candidate.artist) && tags.artist) score -= 1.6;
  if (clean(tags.artist) && clean(candidate.artist) && closeness(candidate.artist, tags.artist) < 0.5) {
    // A different artist with a different album is a different record; do not
    // let a shared word or two push it up the list.
    if (!clean(candidate.album) || closeness(candidate.album, tags.album || '') < 0.5) score -= 3;
  }
  if (!candidate.artworkUrl) score -= 5;
  if (!candidate.album) score -= 0.8;
  if (candidate.date && tags.date) score += 0.5 * (String(candidate.date).slice(0, 4) === String(tags.date).slice(0, 4) ? 1 : 0);
  return score;
}

const searches = {
  async musicbrainz(tags, options = {}) {
    const query = [];
    if (isSearchable(tags.title)) query.push('recording:"' + tags.title.replace(/"/g, '') + '"');
    if (isSearchable(tags.artist)) query.push('artist:"' + tags.artist.replace(/"/g, '') + '"');
    if (isSearchable(tags.album)) query.push('release:"' + tags.album.replace(/"/g, '') + '"');
    if (!query.length) return [];
    // Browsing: ask for the artist's releases rather than matching a recording,
    // which returns the discography instead of one track's album.
    if (options.browse && !clean(tags.album) && likelyArtist(tags)) {
      const json = await fetchJson('https://musicbrainz.org/ws/2/release/?fmt=json&limit=40&query=' + encodeURIComponent('artist:"' + tags.artist.replace(/"/g, '') + '"'), { headers: { Accept: 'application/json' } });
      const rows = (json.releases || []).map(release => ({
        source: 'MusicBrainz',
        provider: 'musicbrainz',
        title: '',
        artist: release.artistCredit?.[0]?.name || clean(tags.artist),
        album: release.title || '',
        date: (release.date || '').slice(0, 4),
        artworkUrl: release.id ? 'https://coverartarchive.org/release/' + release.id + '/front-1000' : ''
      }));
      if (rows.length) return rows.filter(row => row.artworkUrl);
    }
    const entity = tags.title ? 'recording' : 'release';
    const json = await fetchJson('https://musicbrainz.org/ws/2/' + entity + '/?fmt=json&limit=8&query=' + encodeURIComponent(query.join(' AND ')), { headers: { Accept: 'application/json' } });
    const rows = entity === 'recording' ? (json.recordings || []) : (json.releases || []);
    const out = [];
    for (const row of rows) {
      const release = entity === 'recording'
        ? ((row.releases || []).slice().sort((a, b) => similarity(b.title, tags.album) - similarity(a.title, tags.album))[0])
        : row;
      if (!release || !release.id) continue;
      out.push({
        source: 'MusicBrainz',
        provider: 'musicbrainz',
        title: entity === 'recording' ? row.title || '' : '',
        artist: row.artistCredit?.[0]?.name || release.artistCredit?.[0]?.name || '',
        album: release.title || '',
        date: (release.date || '').slice(0, 4),
        artworkUrl: 'https://coverartarchive.org/release/' + release.id + '/front-1000'
      });
    }
    return out;
  },

  // Apple Music's store catalogue, as browsed by the Apple Music Artwork Finder.
  // Songs are searched first because a track pins down the exact release it came
  // from, then albums, then the artist alone for a file with only a name.
  async apple(tags, options = {}) {
    // Each field is only used when it actually looks like a name, so a file
    // called "recording 3" does not send "recording 3" to Apple.
    const artist = isSearchable(tags.artist) ? clean(tags.artist) : '';
    const album = isSearchable(tags.album) ? clean(tags.album) : '';
    const title = isSearchable(tags.title) ? clean(tags.title) : '';
    if (!artist && !album && !title) return [];
    const ask = async (params, entity) => (await appleStore('search', { ...params, media: 'music', entity, limit: options.browse ? '50' : '10' }).catch(() => [])).map(row => appleCandidate(row, entity === 'song' ? 'song' : 'album'));

    if (options.browse) {
      // Browsing: the album catalogue for that artist is the discography, and a
      // track search adds the releases only the song carries. Duplicates are
      // removed later, so asking for both is cheap and gives fuller cover art.
      const out = [];
      if (artist) out.push(...await ask({ term: artist }, 'album'));
      if (title) out.push(...await ask({ term: [artist, title].filter(Boolean).join(' ') }, 'album'));
      if (title) out.push(...await ask({ term: [artist, title].filter(Boolean).join(' ') }, 'song'));
      if (album) out.push(...await ask({ term: [artist, album].filter(Boolean).join(' ') }, 'album'));
      return out.filter(candidate => candidate.artworkUrl);
    }

    const out = [];
    if (title) out.push(...await ask({ term: [artist, title].filter(Boolean).join(' ') }, 'song'));
    if (album) out.push(...await ask({ term: [artist, album].filter(Boolean).join(' ') }, 'album'));
    if (title && !album) out.push(...await ask({ term: [artist, title].filter(Boolean).join(' ') }, 'album'));
    // Deliberately no "search the artist alone" fallback when matching a file:
    // it fills the grid with every other release by that artist, which is not
    // this song's cover. Browsing (above) asks for exactly that.
    return out.filter(candidate => candidate.artworkUrl);
  },

  async deezer(tags, options = {}) {
    // Deezer has a real artist endpoint, so browsing an artist is exact and can
    // list the whole catalogue rather than a text match.
    if (options.browse && isSearchable(tags.artist)) {
      const found = await fetchJson('https://api.deezer.com/search/artist?limit=1&q=' + encodeURIComponent(clean(tags.artist))).catch(() => null);
      const id = found?.data?.[0]?.id;
      if (id) {
        const albums = await fetchJson('https://api.deezer.com/artist/' + id + '/albums?limit=50').catch(() => null);
        const rows = (albums?.data || []).map(item => ({
          source: 'Deezer',
          provider: 'deezer',
          title: '',
          artist: found.data[0].name || clean(tags.artist),
          album: item.title || '',
          artworkUrl: item.cover_xl || item.cover_big || ''
        }));
        if (rows.length) return rows.filter(row => row.artworkUrl);
      }
    }
    const term = clean([isSearchable(tags.artist) ? tags.artist : '', isSearchable(tags.album) ? tags.album : isSearchable(tags.title) ? tags.title : ''].filter(Boolean).join(' '));
    // One vague word searches half the catalogue, so a single short word is not
    // sent on its own.
    if (!term || (term.split(' ').length === 1 && !isSearchable(tags.artist))) return [];
    const json = await fetchJson('https://api.deezer.com/search/album?limit=10&q=' + encodeURIComponent(term));
    return (json.data || []).map(item => ({
      source: 'Deezer',
      provider: 'deezer',
      title: '',
      artist: item.artist?.name || '',
      album: item.title || '',
      artworkUrl: item.cover_xl || item.cover_big || ''
    }));
  },

  async fanart(tags) {
    // Wikipedia's lead image is often the album cover; useful for obscure acts
    // that streaming catalogues miss. It is only useful with a real album name:
    // a bare track title matches articles about the phrase, not the record.
    const term = isSearchable(tags.album) ? clean(tags.album) : '';
    if (!term) return [];
    const json = await fetchJson('https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*&prop=pageimages&piprop=thumbnail&pithumbsize=1000&generator=search&gsrlimit=6&gsrsearch=' +
      encodeURIComponent(term.includes('(album)') ? term : term + ' album'));
    return Object.values(json.query?.pages || {}).map(page => ({
      source: 'Wikipedia',
      provider: 'wikipedia',
      title: '',
      artist: '',
      album: page.title || '',
      artworkUrl: page.thumbnail?.source || ''
    })).filter(candidate => candidate.artworkUrl);
  },

};

// Apple is searched first: its catalogue is the largest of the free ones and its
// artwork is already store-resolution, so a hit there rarely needs the others.
export const artworkProviders = ['apple', 'musicbrainz', 'deezer', 'fanart'];

// Which services answered at all. A completely silent result set (every request
// blocked or offline) is a different situation from "the catalogues do not know
// this release", and the interface says so.
export async function artworkProvidersStatus() {
  const out = {};
  const probes = {
    apple: 'https://itunes.apple.com/search?term=test&media=music&limit=1',
    deezer: 'https://api.deezer.com/search/album?limit=1&q=test',
    musicbrainz: 'https://musicbrainz.org/ws/2/recording/?fmt=json&limit=1&query=recording:test',
    fanart: 'https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*&meta=siteinfo'
  };
  await Promise.all(Object.entries(probes).map(async ([name, url]) => {
    const load = name === 'apple' ? fetchJsonEither : fetchJson;
    out[name] = await load(url, { headers: { Accept: 'application/json' } }).then(() => true).catch(() => false);
  }));
  return out;
}

// Finds cover candidates for the tags read from a file. Tagged metadata is
// preferred and the filename is only a fallback, so a badly tagged file still
// produces a sensible search.
export async function findArtworkCandidates(tags, options = {}) {
  const used = { ...guessFromFileName(tags.fileName || ''), ...Object.fromEntries(Object.entries(tags).filter(([, value]) => clean(value))) };
  // Two jobs with different rules:
  //  - matching a file ("find this track's cover"): needs strong agreement, and
  //    shows nothing rather than guessing;
  //  - browsing ("show me this artist's albums"): the artist or title is the
  //    subject, so every release that matches it is listed.
  const browse = options.mode === 'browse';
  const providers = options.providers && options.providers.length ? options.providers : artworkProviders;
  const batches = await Promise.allSettled(providers.map(name => searches[name]?.(used, { browse }) || []));
  const candidates = [];
  for (const batch of batches) if (batch.status === 'fulfilled' && Array.isArray(batch.value)) candidates.push(...batch.value);

  if (browse) {
    // Browsing only needs something to browse: an artist, a title or an album.
    if (!['title', 'artist', 'album'].some(key => isSearchable(used[key]))) {
      return { query: used, candidates: [], searched: false, reason: 'no-search-text', mode: 'browse' };
    }
    const scored = candidates
      .filter(candidate => candidate && candidate.artworkUrl)
      .filter(candidate => isRelevantCandidate(candidate, used))
      .map(candidate => ({ ...candidate, score: scoreBrowsedCandidate(candidate, used) }))
      .sort((a, b) => b.score - a.score);
    return { query: used, searched: true, mode: 'browse', candidates: uniqueReleases(scored, 40) };
  }

  // A search only makes sense with at least two of title/artist/album, or one
  // distinctive album name. Anything less matches hundreds of unrelated releases
  // and the grid fills with noise.
  const fields = ['title', 'artist', 'album'].filter(key => isSearchable(used[key]));
  const usable = fields.length >= 2 || (fields.length === 1 && fields[0] === 'album' && wordSet(used.album).length >= 2);
  if (!usable) return { query: used, candidates: [], searched: false, reason: 'no-search-text', mode: 'match' };

  const scored = candidates
    .filter(candidate => candidate && candidate.artworkUrl)
    // Only keep results that actually agree with the file. This is what stops a
    // one-word query from producing a page of random covers.
    .filter(candidate => isConfidentCandidate(candidate, used))
    .map(candidate => ({ ...candidate, score: scoreCandidate(candidate, used) }))
    .sort((a, b) => b.score - a.score);
  return { query: used, searched: true, mode: 'match', candidates: uniqueReleases(scored, 12) };
}

// One card per release: several providers return the same album, and a track
// search returns several tracks from it. Deduping by artwork URL alone would
// keep the same album three times when each source hosts a different image.
function uniqueReleases(candidates, limit) {
  const seen = new Set();
  const out = [];
  for (const candidate of candidates) {
    const release = (normalise(candidate.album || '') + '|' + normalise(candidate.artist || '')).trim();
    const key = release === '|' ? candidate.artworkUrl.replace(/^https?:/, '') : release;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(candidate);
    if (out.length >= limit) break;
  }
  return out;
}

export async function downloadArtwork(url, options = {}) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('artwork download timed out')), options.timeout || ARTWORK_TIMEOUT); });
  try {
    const bitmap = await Promise.race([decodeArtwork(url), timeout]);
    return await prepareArtworkImage(bitmap, { maxSize: options.maxSize || 1000 });
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------- containers */

const AUDIO_EXTENSIONS = ['mp3', 'm4a', 'm4b', 'mp4', 'mov', 'alac', 'aac', 'flac', 'wav', 'wave', 'aiff', 'aif', 'aifc', 'ogg', 'oga', 'opus', 'wma', 'asf', 'dsf', 'mka', 'webm'];

// The output a format needs so the artwork can live inside it. Raw AAC has no
// metadata slot, so it becomes M4A; WMA has no portable art slot, so it is
// remuxed with its tags. Everything else keeps its own container.
export function artworkOutput(name, container) {
  const extension = String(name.split('.').pop() || '').toLowerCase();
  if (container === 'aac' || (container === 'unknown' && extension === 'aac')) return { extension: 'm4a', name: name.replace(/\.[^.]+$/, '') + '.m4a', reason: 'AAC has no artwork slot, so the file is saved as M4A' };
  if ((container === 'unknown' || container === 'asf') && extension === 'wma') return { extension: 'mka', name: name.replace(/\.[^.]+$/, '') + '.mka', reason: 'WMA has no portable artwork slot, so the file is saved as MKA' };
  return { extension, name, reason: '' };
}

export function isAudioExtension(extension) {
  return AUDIO_EXTENSIONS.includes(String(extension || '').toLowerCase());
}

// The container is detected from the bytes, not the filename: files renamed to
// .mp3 that are really FLAC or M4A are common and must still embed correctly.
export function detectContainer(data, extension) {
  const ext = String(extension || '').toLowerCase();
  if (startsWith(data, ascii('fLaC'))) return 'flac';
  if (startsWith(data, ascii('OggS'))) return 'ogg';
  if (startsWith(data, ascii('RIFF')) && startsWith(data, ascii('WAVE'), 8)) return 'wav';
  if (startsWith(data, ascii('FORM')) && (startsWith(data, ascii('AIFF'), 8) || startsWith(data, ascii('AIFC'), 8))) return 'aiff';
  if (startsWith(data, ascii('DSD '))) return 'dsf';
  if (startsWith(data, ascii('ID3'))) {
    const id3 = readId3(data);
    const audio = data.subarray(id3.totalSize);
    if (startsWith(audio, ascii('fLaC'))) return 'flac';
    if (startsWith(audio, ascii('OggS'))) return 'ogg';
    return 'mp3';
  }
  if (data.length > 12 && fourCC(data, 4) === 'ftyp') return 'mp4';
  if (startsWith(data, [0xFF, 0xFB]) || startsWith(data, [0xFF, 0xF3]) || startsWith(data, [0xFF, 0xF2]) || startsWith(data, [0xFF, 0xFA])) return 'mp3';
  if (startsWith(data, [0xFF, 0xF1]) || startsWith(data, [0xFF, 0xF9])) return 'aac';
  if (startsWith(data, [0x30, 0x26, 0xB2, 0x75])) return 'asf';
  if (data[0] === 0x1A && data[1] === 0x45 && data[2] === 0xDF && data[3] === 0xA3) return 'mka';
  if (startsWith(data, ascii('MAC '))) return 'ape';
  if (startswithSafe(data, ascii('1A45DFA3'))) return 'mka';
  if (startsWith(data, ascii('wvpk'))) return 'wv';
  if (ext === 'm4a' || ext === 'mp4' || ext === 'mov' || ext === 'm4b') return 'mp4';
  if (ext === 'flac') return 'flac';
  if (ext === 'ogg' || ext === 'oga' || ext === 'opus') return 'ogg';
  if (ext === 'wav' || ext === 'wave') return 'wav';
  if (ext === 'aiff' || ext === 'aif' || ext === 'aifc') return 'aiff';
  if (ext === 'dsf') return 'dsf';
  if (ext === 'wma' || ext === 'asf') return 'asf';
  if (ext === 'aac') return 'aac';
  if (ext === 'mp3') return 'mp3';
  return 'unknown';
}

function startswithSafe(data, bytes) {
  return startsWith(data, bytes);
}

export const containerWriters = {
  mp3: 'ID3v2.3 tag',
  flac: 'FLAC picture block',
  mp4: 'MP4 cover atom',
  wav: 'ID3 chunk inside the WAV',
  aiff: 'ID3 chunk inside the AIFF',
  dsf: 'appended ID3 tag with DSF pointer',
  ogg: 'Ogg picture comment, via FFmpeg',
  opus: 'Ogg picture comment, via FFmpeg',
  aac: 'remuxed to M4A, via FFmpeg',
  unknown: 're-containerised, via FFmpeg',
  asf: 're-containerised, via FFmpeg',
  mka: 'attached picture, via FFmpeg'
};

/* ---------------------------------------------------------------- reading */

// Finds an ID3 tag inside a chunk-based container. WAV keeps it in an 'id3 '
// chunk, AIFF in an 'ID3 ' chunk, and DSF stores the tag's offset in its header.
export function locateId3Payload(data, container) {
  if (container === 'wav' || container === 'aiff') {
    const littleEndian = container === 'wav';
    const sizeAt = at => littleEndian ? readLe32(data, at) : readBe32(data, at);
    let at = 12;
    while (at + 8 <= data.length) {
      const id = fourCC(data, at);
      const size = sizeAt(at + 4);
      if (!Number.isFinite(size) || size < 0 || at + 8 + size > data.length) break;
      if (id === 'id3 ' || id === 'ID3 ') return data.subarray(at + 8, at + 8 + size);
      at += 8 + size + (size % 2);
    }
    return null;
  }
  if (container === 'dsf') {
    if (!startsWith(data, ascii('DSD ')) || data.length < 28) return null;
    const offset = readBe64(data, 20);
    if (offset <= 28 || offset >= data.length) return null;
    return data.subarray(offset);
  }
  return null;
}

export async function readTagsFromBuffer(data, { extension = '', fileName = '' } = {}) {
  const container = detectContainer(data, extension);
  const tags = {};
  let artwork = null;
  if (container === 'mp3') {
    const id3 = readId3(data);
    Object.assign(tags, id3.tags);
    artwork = id3.artwork;
  } else if (container === 'wav' || container === 'aiff' || container === 'dsf') {
    if (container === 'wav') Object.assign(tags, readRiffInfo(data));
    const id3 = readId3(locateId3Payload(data, container) || new Uint8Array(0));
    // ID3 is the richer tag and wins over a LIST/INFO chunk.
    Object.assign(tags, id3.tags);
    artwork = id3.artwork;
  } else if (container === 'flac') {
    const flac = readFlacBlocks(data);
    Object.assign(tags, flac.tags);
    artwork = flac.artwork;
  } else if (container === 'mp4') {
    const mp4 = readMp4(data);
    Object.assign(tags, mp4.tags);
    artwork = mp4.artwork;
  } else if (container === 'ogg') {
    const ogg = readOggComments(data);
    Object.assign(tags, ogg.tags);
    artwork = ogg.artwork;
  } else if (container === 'asf' || container === 'unknown') {
    Object.assign(tags, readAsfTags(data));
    artwork = readMatroskaPicture(data);
  } else if (container === 'mka') {
    artwork = readMatroskaPicture(data);
  }
  for (const key of Object.keys(tags)) if (!clean(tags[key])) delete tags[key];
  return { container, tags, artwork, fileName, extension };
}

// Windows Media (ASF) files keep their tags in a header object as UTF-16LE
// name/value pairs. Only the descriptive fields are read.
const ASF_FIELDS = {
  'author': 'artist', 'wm/albumartist': 'albumartist', 'wm/albumtitle': 'album',
  'wm/year': 'date', 'date': 'date', 'wm/originalreleaseyear': 'date', 'wm/genre': 'genre', 'wm/tracknumber': 'track', 'description': 'comment'
};

export function readAsfTags(data) {
  const tags = {};
  if (!startsWith(data, [0x30, 0x26, 0xB2, 0x75, 0x8E, 0x66, 0xCF, 0x11])) return tags;
  // ASF stores GUIDs little-endian in their first three fields; the raw byte
  // order is used here so the constants below match the file bytes.
  const guidAt = at => [...data.subarray(at, at + 16)].map(b => b.toString(16).padStart(2, '0')).join('');
  const headerSize = readLe32(data, 16) + 24;
  const decodeUtf16 = (start, length) => {
    let value = '';
    for (let i = 0; i + 1 < length; i += 2) {
      const code = data[start + i] | (data[start + i + 1] << 8);
      if (!code) break;
      value += String.fromCharCode(code);
    }
    return value.trim();
  };

  // Children of the header object are found by scanning for their GUIDs, which
  // is robust against the header's own 64-bit size field.
  const children = [];
  for (const [prefix, name] of [['3326b2758e66cf11', 'content'], ['40a4d0d207e3d211', 'extended'], ['8cabdca1a9b3cf118ee400c00c205365', 'fileproperties']]) {
    const needle = [];
    for (let i = 0; i < prefix.length; i += 2) needle.push(parseInt(prefix.slice(i, i + 2), 16));
    for (let at = 24; at + 24 <= Math.min(data.length, headerSize); at++) {
      if (!startsWith(data, needle, at)) continue;
      const size = readLe32(data, at + 16);
      if (!size || size < 24 || at + size > data.length) continue;
      children.push({ name, bodyStart: at + 24, bodyEnd: at + size });
      break;
    }
  }

  for (const object of children) {
    if (object.name === 'content') {
      // Content Description Object: title, author, copyright, description, rating.
      let cursor = object.bodyStart;
      const lengths = [];
      for (let i = 0; i < 5; i++) { lengths.push(data[cursor] | (data[cursor + 1] << 8)); cursor += 2; }
      const keys = ['title', 'artist', '', 'comment', ''];
      lengths.forEach((length, index) => {
        if (!length || !keys[index]) return;
        const value = decodeUtf16(cursor, length);
        cursor += length;
        if (value && !tags[keys[index]]) tags[keys[index]] = value;
      });
      continue;
    }
    if (object.name === 'extended') {
      // Extended Content Description Object: pairs of UTF-16LE name/value.
      // libFuzzer-shaped files carry junk sizes, so every read is bounds-checked.
      const pairs = data[object.bodyStart] | (data[object.bodyStart + 1] << 8);
      let cursor = object.bodyStart + 2;
      for (let i = 0; i < pairs && i < 256 && cursor + 2 <= object.bodyEnd; i++) {
        const nameLength = data[cursor] | (data[cursor + 1] << 8);
        cursor += 2;
        if (cursor + nameLength + 4 > object.bodyEnd) break;
        const name = decodeUtf16(cursor, nameLength);
        cursor += nameLength;
        // Data type (2 bytes) and data length (2 bytes) precede the value.
        const valueType = data[cursor] | (data[cursor + 1] << 8);
        const valueLength = data[cursor + 2] | (data[cursor + 3] << 8);
        cursor += 4;
        if (valueLength > object.bodyEnd - cursor) break;
        const value = valueType === 0 ? decodeUtf16(cursor, valueLength) : '';
        cursor += valueLength;
        const key = ASF_FIELDS[name.toLowerCase()];
        if (key && value && !tags[key]) tags[key] = value;
      }
    }
  }

  // Anything that is not printable text is a parsing artefact, not a tag.
  for (const key of Object.keys(tags)) {
    const value = clean(tags[key]);
    if (!value || value.length > 300 || /[\u0000-\u0008\u000e-\u001f]/.test(value)) delete tags[key];
    else tags[key] = value;
  }
  return tags;
}

// Ogg comments live in the second packet of the first logical stream. The
// packet can span pages, so it is reassembled across page boundaries.
export function readOggComments(data) {
  const tags = {};
  let artwork = null;
  try {
    if (!startsWith(data, ascii('OggS'))) return { tags, artwork };
    let at = 0;
    let current = [];
    let packets = [];
    while (at + 27 <= data.length && packets.length < 2) {
      if (!startsWith(data, ascii('OggS'), at)) break;
      const segments = data[at + 26];
      let cursor = at + 27;
      const table = data.subarray(cursor, cursor + segments);
      cursor += segments;
      for (const length of table) {
        if (cursor + length > data.length) break;
        current.push(data.subarray(cursor, cursor + length));
        cursor += length;
        // A lacing value below 255 ends the packet.
        if (length < 255) {
          packets.push(current);
          current = [];
          if (packets.length === 2) break;
        }
      }
      at = cursor;
    }
    if (packets.length < 2) return { tags, artwork };
    const body = concatBytes(packets[1]);
    // The comment packet begins with '\x03vorbis' or 'OpusTags'.
    let start = -1;
    if (body.length > 8 && startsWith(body, ascii('OpusTags'))) start = 8;
    else if (body.length > 7 && body[0] === 3 && startsWith(body, ascii('vorbis'), 1)) start = 7;
    if (start < 0 || start + 8 > body.length) return { tags, artwork };
    let cursor = start;
    const vendorLength = readLe32(body, cursor);
    if (vendorLength > body.length) return { tags, artwork };
    cursor += 4 + vendorLength;
    const count = readLe32(body, cursor);
    cursor += 4;
    if (count > 512) return { tags, artwork };
    const map = { TITLE: 'title', ARTIST: 'artist', ALBUM: 'album', ALBUMARTIST: 'albumartist', DATE: 'date', YEAR: 'date', GENRE: 'genre', TRACKNUMBER: 'track' };
    for (let i = 0; i < count && cursor + 4 <= body.length; i++) {
      const length = readLe32(body, cursor);
      cursor += 4;
      if (cursor + length > body.length) break;
      const entry = textDecoder.decode(body.subarray(cursor, cursor + length));
      cursor += length;
      const split = entry.indexOf('=');
      if (split < 1) continue;
      const key = entry.slice(0, split).toUpperCase();
      if (key === 'METADATA_BLOCK_PICTURE' && !artwork) {
        try {
          const raw = atob(entry.slice(split + 1));
          const bytes = new Uint8Array(raw.length);
          for (let j = 0; j < raw.length; j++) bytes[j] = raw.charCodeAt(j);
          const picture = parseFlacPicture(bytes);
          if (picture) artwork = picture;
        } catch { /* a broken picture comment is skipped */ }
      } else if (map[key] && !tags[map[key]]) tags[map[key]] = entry.slice(split + 1);
    }
  } catch { /* malformed comments leave the tag map empty */ }
  return { tags, artwork };
}

// Matroska attachments store the picture as a Tag with a filename. Only the
// picture payload is needed, so the tags are scanned for image signatures.
export function readMatroskaPicture(data) {
  if (!(data[0] === 0x1A && data[1] === 0x45 && data[2] === 0xDF && data[3] === 0xA3)) return null;
  const signatures = [[0xFF, 0xD8, 0xFF], [0x89, 0x50, 0x4E, 0x47], [0x47, 0x49, 0x46, 0x38], [0x52, 0x49, 0x46, 0x46]];
  for (let at = 0; at + 4 < data.length; at++) {
    for (const signature of signatures) {
      if (!startsWith(data, signature, at)) continue;
      const mime = imageMimeFromBytes(data.subarray(at));
      if (!mime) continue;
      if (mime === 'image/jpeg') {
        // Scan to the JPEG end marker so the picture is not the rest of the file.
        for (let end = at + 2; end + 1 < data.length; end++) {
          if (data[end] === 0xFF && data[end + 1] === 0xD9) {
            return { data: data.subarray(at, end + 2), mime, type: 3, description: '' };
          }
        }
      }
      return { data: data.subarray(at), mime, type: 3, description: '' };
    }
  }
  return null;
}

/* ---------------------------------------------------------------- writing */

// Base64 of a FLAC PICTURE block, which is how Vorbis-family containers carry
// artwork. FFmpeg accepts it as METADATA_BLOCK_PICTURE.
export function pictureBlockBase64(artwork) {
  const bytes = buildFlacPicture(artwork);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

// Writes an ID3v2 tag into a chunk-based container (RIFF/WAV or AIFF/FORM).
// An existing ID3 chunk is replaced so tags never accumulate.
function writeChunkTag(data, tag, { littleEndian, type }) {
  const sizeAt = at => littleEndian ? readLe32(data, at) : readBe32(data, at);
  const sizeBytes = value => littleEndian ? le32(value) : be32(value);
  const chunks = [];
  let at = 12;
  while (at + 8 <= data.length) {
    const id = fourCC(data, at);
    const size = sizeAt(at + 4);
    const total = 8 + size + (size % 2);
    if (size < 0 || at + 8 + size > data.length) break;
    if (id === 'id3 ' || id === 'ID3 ') { at += total; continue; }
    chunks.push(data.subarray(at, Math.min(data.length, at + total)));
    at += total;
  }
  if (!chunks.length) return null;
  chunks.push(concatBytes([ascii(type === 'wav' ? 'id3 ' : 'ID3 '), sizeBytes(tag.length), tag, new Uint8Array(tag.length % 2)]));
  const body = concatBytes(chunks);
  const formType = type === 'wav' ? ascii('WAVE') : ascii(fourCC(data, 8));
  return { bytes: concatBytes([ascii(type === 'wav' ? 'RIFF' : 'FORM'), sizeBytes(body.length + 4), formType, body]), method: containerWriters[type] };
}

// DSF stores the absolute offset of its ID3 tag in the DSD chunk header.
function writeDsfTag(data, tag) {
  if (!startsWith(data, ascii('DSD ')) || data.length < 28) return null;
  const existing = readBe64(data, 20);
  const base = existing > 28 && existing < data.length ? data.subarray(0, existing) : data;
  // Any old metadata is dropped before the new tag is appended.
  const trimmed = base.length > 28 ? stripTrailingId3(base) : base;
  const bytes = concatBytes([trimmed, tag]);
  bytes.set(be64(trimmed.length), 20);
  return { bytes, method: containerWriters.dsf };
}

// Writes artwork and tags into a file without FFmpeg. Returns null for formats
// that need the FFmpeg path (Ogg, raw AAC, unrecognised containers).
export function embedWithoutFFmpeg(data, { tags = {}, artwork = null, fileName = '' }) {
  const extension = String(fileName.split('.').pop() || '').toLowerCase();
  const container = detectContainer(data, extension);

  if (container === 'mp3') {
    const source = readId3(data);
    const tag = buildId3({ tags, artwork, existingFrames: source.frames });
    const audio = source.present ? data.subarray(source.totalSize) : data;
    // A stale ID3v1 tag at the end would override the new title in old players.
    const trimmed = audio.length > 128 && fourCC(audio, audio.length - 128) === 'TAG' ? audio.subarray(0, audio.length - 128) : audio;
    return { bytes: concatBytes([tag, trimmed]), container, method: containerWriters.mp3 };
  }

  if (container === 'flac') return { bytes: writeFlac(data, { tags, artwork }), container, method: containerWriters.flac };

  if (container === 'mp4') return { bytes: writeMp4(data, { tags, artwork }), container, method: containerWriters.mp4 };

  if (container === 'wav' || container === 'aiff') {
    const source = readId3(locateId3Payload(data, container) || new Uint8Array(0));
    // A WAV's LIST/INFO tags are carried into the new ID3 tag so the file keeps
    // every field it had, whichever chunk held it.
    const carried = container === 'wav' ? readRiffInfo(data) : {};
    const merged = { ...carried, ...source.tags, ...Object.fromEntries(Object.entries(tags).filter(([, value]) => value !== undefined && value !== '')) };
    const tag = buildId3({ tags: merged, artwork, existingFrames: source.frames });
    const written = writeChunkTag(data, tag, { littleEndian: container === 'wav', type: container });
    if (!written) return null;
    return { bytes: written.bytes, container, method: written.method };
  }

  if (container === 'dsf') {
    const tag = buildId3({ tags, artwork, existingFrames: [] });
    const written = writeDsfTag(data, tag);
    if (!written) return null;
    return { bytes: written.bytes, container, method: written.method };
  }

  return null;
}

/* --------------------------------------------------------------- analysis */

// Reads a File (or Blob) and reports what the artwork tool found, without
// changing anything. Used to show detected metadata before embedding.
export async function analyseFile(file) {
  const extension = String(file.name.split('.').pop() || '').toLowerCase();
  const data = new Uint8Array(await file.arrayBuffer());
  const { container, tags, artwork } = await readTagsFromBuffer(data, { extension, fileName: file.name });
  const guess = guessFromFileName(file.name);
  const hasTags = Boolean(clean(tags.title) || clean(tags.artist) || clean(tags.album));
  const canEmbedNatively = ['mp3', 'flac', 'mp4', 'wav', 'aiff', 'dsf'].includes(container);
  return {
    fileName: file.name,
    extension,
    container,
    size: file.size,
    tags,
    guess,
    search: { title: tags.title || guess.title, artist: tags.artist || guess.artist, album: tags.album || '' },
    hasTags,
    hasArtwork: Boolean(artwork),
    artwork: artwork ? { mime: artwork.mime, bytes: artwork.data.length,
      // The data is kept so a file's own cover can be reused instead of replaced
      // by whatever a search returns.
      data: artwork.data || null } : null,
    native: canEmbedNatively,
    method: containerWriters[container] || containerWriters.unknown
  };
}

export async function readFileTags(file) {
  return await analyseFile(file);
}

// Writes the artwork into the file. Formats without a native writer return
// null so the caller can use the FFmpeg path in app.js.
export async function embedArtwork(file, artwork, { tags = {} } = {}) {
  const data = new Uint8Array(await file.arrayBuffer());
  const result = embedWithoutFFmpeg(data, { tags, artwork, fileName: file.name });
  if (!result) return null;
  const base = file.name.replace(/\.[^.]+$/, '');
  return { blob: new Blob([result.bytes], { type: file.type || 'application/octet-stream' }), name: base + '.' + (file.name.split('.').pop() || ''), method: result.method, container: result.container, bytes: result.bytes.length };
}

// Used by the regression suite and by callers that already hold a buffer.
export const artworkInternals = {
  isConfidentCandidate, isRelevantCandidate, scoreBrowsedCandidate, closeness, isSearchable, sharedWords,
  buildId3, buildFlacPicture, buildVorbisComments, buildMp4: writeMp4,
  readId3, readFlacBlocks, readMp4, readOggComments, readAsfTags, readRiffInfo, readMatroskaPicture, detectContainer, locateId3Payload, artworkOutput,
  similarity, scoreCandidate, guessFromFileName, pictureBlockBase64
};
