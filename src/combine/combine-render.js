// Browser-side frame rendering for Combine: decode any image the app accepts and
// draw it onto a canvas of the output size, as PNG bytes.

import { decodeForShrink } from '../shrink/shrink-image.js';

export async function measureImage(file) {
  const bitmap = await decodeForShrink(file);
  try { return { width: bitmap.width, height: bitmap.height }; } finally { bitmap.close?.(); }
}

// Where an image of (sw, sh) lands inside (dw, dh) for each fit mode. Pure.
export function placeImage(sw, sh, dw, dh, fit) {
  if (fit === 'stretch') return { x: 0, y: 0, w: dw, h: dh };
  const scale = fit === 'cover' ? Math.max(dw / sw, dh / sh) : Math.min(dw / sw, dh / sh);
  const w = sw * scale;
  const h = sh * scale;
  return { x: (dw - w) / 2, y: (dh - h) / 2, w, h };
}

export async function renderFrameInBrowser(file, plan) {
  const bitmap = await decodeForShrink(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = plan.width;
    canvas.height = plan.height;
    const ctx = canvas.getContext('2d');
    if (!plan.transparent) {
      ctx.fillStyle = plan.background;
      ctx.fillRect(0, 0, plan.width, plan.height);
    }
    ctx.imageSmoothingQuality = 'high';
    const at = placeImage(bitmap.width, bitmap.height, plan.width, plan.height, plan.fit);
    ctx.drawImage(bitmap, at.x, at.y, at.w, at.h);
    const blob = await new Promise((resolve, reject) =>
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('A frame could not be rendered.'))), 'image/png'));
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    bitmap.close?.();
  }
}
