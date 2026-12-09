// The PDF path, executed end to end.
//
// PDF shrinking was the least verifiable part of the feature: it depends on
// pdf-lib, on the internal stream layout PDFs actually use, and on a canvas for
// the re-encode. The unit suite checks the pixel decoder and the size maths in
// isolation; this suite builds a real PDF with a Flate-compressed photo, runs the
// real shrinker over it with the canvas shimmed by FFmpeg, and reopens the result
// to confirm the page, its size, and the replaced image stream.

import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { deflateSync } from 'fflate';
import { installCanvasShim } from './support/canvas-node.mjs';

let checks = 0;
let failures = 0;
function check(ok, label) {
  checks++;
  if (ok) return;
  failures++;
  console.error('FAIL: ' + label);
}

installCanvasShim();
const { shrinkPdf } = await import('../src/shrink/shrink-pdf.js');

/* ------------------------------------------------------------- fixtures --- */

// A page holding one Flate-compressed 1200x900 RGB photograph, which is how
// scanners and "print to PDF" tools store a picture. Hand-built so the stream
// layout is exactly known.
function buildPhotoPdf({ width = 1200, height = 900, filter = 'FlateDecode' } = {}) {
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      rgb[i] = Math.min(255, (x * 0.15 + 40 * Math.sin(y / 40) + 20) | 0);
      rgb[i + 1] = Math.min(255, (y * 0.18 + 40 * Math.sin(x / 60) + 30) | 0);
      rgb[i + 2] = Math.min(255, ((x + y) * 0.07 + 60) | 0);
    }
  }
  const image = Buffer.from(deflateSync(new Uint8Array(rgb), { level: 6 }));
  const content = 'q 595 0 0 842 0 0 cm /Im0 Do Q';
  let out = '%PDF-1.4\n';
  const offsets = [];
  const add = (id, body) => {
    offsets.push([id, out.length]);
    out += id + ' 0 obj\n' + body + '\nendobj\n';
  };
  add(1, '<< /Type /Catalog /Pages 2 0 R >>');
  add(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  add(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>');
  offsets.push([4, out.length]);
  out += '4 0 obj\n<< /Type /XObject /Subtype /Image /Width ' + width + ' /Height ' + height +
    ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /' + filter + ' /Length ' + image.length + ' >>\nstream\n';
  out += image.toString('latin1') + '\nendstream\nendobj\n';
  add(5, '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream');
  const xref = out.length;
  out += 'xref\n0 6\n0000000000 65535 f \n' + offsets.map(([, offset]) => String(offset).padStart(10, '0') + ' 00000 n \n').join('');
  out += 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return new Uint8Array(Buffer.from(out, 'latin1'));
}

async function imageStreams(doc) {
  const found = [];
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    const dict = object.dict;
    if (String(dict.get(PDFName.of('Subtype'))) !== '/Image') continue;
    found.push({
      filter: String(dict.get(PDFName.of('Filter'))),
      width: dict.get(PDFName.of('Width'))?.asNumber?.(),
      height: dict.get(PDFName.of('Height'))?.asNumber?.(),
      bytes: object.getContents()
    });
  }
  return found;
}

/* ---------------------------------------------------------------- shrink --- */

const sourceBytes = buildPhotoPdf();
const source = new File([sourceBytes], 'scanned-photo.pdf', { type: 'application/pdf' });
const statuses = [];
const result = await shrinkPdf(source, { preset: 'balanced', onStatus: message => statuses.push(message) });

check(Boolean(result.blob), 'a PDF holding a photo is shrunk' + (result.blob ? '' : ' (' + result.reason + ')'));
check(result.images === 1 && result.reencoded === 1, 'the one page image is found and recompressed');
check(result.skipped === 0, 'nothing is skipped when the image is a plain RGB photo');
check(result.blob.size < sourceBytes.length, 'the result is smaller (' + sourceBytes.length + ' to ' + result.blob?.size + ' bytes)');
check(statuses.some(line => /Recompressing/.test(line)), 'the status names the step it is on');
check(statuses[statuses.length - 1] === 'Saving the recompressed PDF…', 'the last status is the save, in the order a user sees');

const output = new Uint8Array(await result.blob.arrayBuffer());
const reopened = await PDFDocument.load(output);
check(reopened.getPages().length === 1, 'the result reopens with its page');
check(Math.round(reopened.getPage(0).getSize().width) === 595 && Math.round(reopened.getPage(0).getSize().height) === 842,
  'the page keeps its 595x842 pt size');

const images = await imageStreams(reopened);
check(images.length === 1, 'the page still has exactly one image');
const image = images[0];
check(image.filter === '/DCTDecode', 'the image is now a JPEG stream, which every reader decodes');
check(image.bytes[0] === 0xff && image.bytes[1] === 0xd8, 'the replacement stream really starts like a JPEG');
check(image.width < 1200 && image.height < 900, 'the image was downsampled to ' + image.width + 'x' + image.height);
check(image.width / image.height > 1.2 && image.width / image.height < 1.5, 'the image keeps its 4:3 shape');
check(image.bytes.length < sourceBytes.length / 2, 'the replacement stream is far smaller than the original pixels');

/* ------------------------------------------------------- refusals and taps --- */

// A PDF whose only content is text has nothing to recompress, and must say so
// rather than silently returning the same file.
const textOnly = await PDFDocument.create();
const textPage = textOnly.addPage([595, 842]);
textPage.drawText('A page of text only, with no images to recompress.', { x: 60, y: 760, size: 14 });
const textBytes = await textOnly.save();
const textResult = await shrinkPdf(new File([textBytes], 'letter.pdf', { type: 'application/pdf' }));
check(textResult.blob === null && /no page images/.test(textResult.reason), 'a text-only PDF is refused with a reason, not returned unchanged');

// Not a PDF at all: the header check must catch it before pdf-lib runs.
const notPdf = await shrinkPdf(new File([new TextEncoder().encode('just some bytes')], 'fake.pdf'));
check(notPdf.blob === null && /does not start like a PDF/.test(notPdf.reason), 'a file that is not a PDF is refused by its header');

// A predictor-encoded image cannot be decoded by this code, so it must be left
// alone (the PDF is refused) rather than re-encoded wrongly.
const predicted = buildPhotoPdf({ width: 300, height: 200 });
// Rebuild with a DecodeParms entry that declares a PNG predictor.
const predictedDoc = await PDFDocument.load(predicted, { updateMetadata: false });
for (const [, object] of predictedDoc.context.enumerateIndirectObjects()) {
  if (object instanceof PDFRawStream && String(object.dict.get(PDFName.of('Subtype'))) === '/Image') {
    object.dict.set(PDFName.of('DecodeParms'), predictedDoc.context.obj({ Predictor: 12, Columns: 300, Colors: 3, BitsPerComponent: 8 }));
  }
}
const predictedBytes = await predictedDoc.save();
const predictedResult = await shrinkPdf(new File([predictedBytes], 'predicted.pdf', { type: 'application/pdf' }));
check(predictedResult.blob === null && predictedResult.skipped === 1, 'an image with a predictor is left alone instead of being decoded wrongly');
check(/predictor/.test(predictedResult.reason || ''), 'the refusal names the reason it could not decode: ' + predictedResult.reason);

/* --------------------------------------------------------------- report --- */

if (failures) {
  console.error('\n' + failures + ' of ' + checks + ' PDF checks failed.');
  process.exit(1);
}
console.log('PASS: all ' + checks + ' PDF checks succeeded.');
