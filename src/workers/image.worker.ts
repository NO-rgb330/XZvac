/// <reference lib="webworker" />
/** Image worker: decode, resize, encode, rotate and ASCII conversion off the main/core threads. */

export type ImageRequest =
  | { op: 'encode'; source: Blob; type: 'image/webp' | 'image/jpeg' | 'image/png'; quality: number; maxDim: number }
  | { op: 'thumbnail'; source: Blob; size: number }
  | { op: 'rotate'; source: Blob; degrees: 90 | 180 | 270 }
  | { op: 'ascii'; source: Blob; cols: number }
  | { op: 'dimensions'; source: Blob };

export interface ImageDims {
  width: number;
  height: number;
}

async function encode(source: Blob, type: string, quality: number, maxDim: number): Promise<Blob> {
  const full = await createImageBitmap(source);
  try {
    const scale = Math.min(1, maxDim / Math.max(full.width, full.height));
    const w = Math.max(1, Math.round(full.width * scale));
    const h = Math.max(1, Math.round(full.height * scale));
    const canvas = new OffscreenCanvas(w, h);
    const g = canvas.getContext('2d');
    if (!g) throw new Error('This browser did not provide a 2D canvas.');
    if (type === 'image/jpeg') {
      // JPEG has no alpha: flatten onto white instead of black.
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, w, h);
    }
    g.imageSmoothingQuality = 'high';
    g.drawImage(full, 0, 0, w, h);
    const out = await canvas.convertToBlob({ type, quality });
    if (out.type !== type) throw new Error(`This browser can't write ${type}.`);
    return out;
  } finally {
    full.close();
  }
}

async function rotate(source: Blob, degrees: 90 | 180 | 270): Promise<Blob> {
  const bmp = await createImageBitmap(source);
  try {
    const swap = degrees === 90 || degrees === 270;
    const w = swap ? bmp.height : bmp.width;
    const h = swap ? bmp.width : bmp.height;
    const canvas = new OffscreenCanvas(w, h);
    const g = canvas.getContext('2d');
    if (!g) throw new Error('This browser did not provide a 2D canvas.');
    g.translate(w / 2, h / 2);
    g.rotate((degrees * Math.PI) / 180);
    g.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
    return await canvas.convertToBlob({ type: 'image/png' });
  } finally {
    bmp.close();
  }
}

async function toAscii(source: Blob, cols: number): Promise<string> {
  const img = await createImageBitmap(source);
  try {
    const c = Math.max(8, Math.min(240, Math.round(cols)));
    const rows = Math.max(1, Math.round((img.height / img.width) * c * 0.5));
    const canvas = new OffscreenCanvas(c, rows);
    const g = canvas.getContext('2d', { willReadFrequently: true });
    if (!g) throw new Error('This browser did not provide a 2D canvas.');
    g.drawImage(img, 0, 0, c, rows);
    const { data } = g.getImageData(0, 0, c, rows);
    const ramp = ' .:-=+*#%$';
    let out = '';
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < c; x++) {
        const i = (y * c + x) * 4;
        const lum = (0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!) / 255;
        out += ramp[Math.round(lum * (ramp.length - 1) * (data[i + 3]! / 255))] ?? ' ';
      }
      out += '\n';
    }
    return out;
  } finally {
    img.close();
  }
}

self.onmessage = async (e: MessageEvent<ImageRequest>) => {
  const req = e.data;
  try {
    let value: unknown;
    switch (req.op) {
      case 'encode':
        value = await encode(req.source, req.type, req.quality, req.maxDim);
        break;
      case 'thumbnail':
        value = await encode(req.source, 'image/jpeg', 0.8, req.size);
        break;
      case 'rotate':
        value = await rotate(req.source, req.degrees);
        break;
      case 'ascii':
        value = await toAscii(req.source, req.cols);
        break;
      case 'dimensions': {
        const bmp = await createImageBitmap(req.source);
        value = { width: bmp.width, height: bmp.height } satisfies ImageDims;
        bmp.close();
        break;
      }
    }
    (self as unknown as Worker).postMessage({ ok: true, value });
  } catch (err) {
    const error = err as { name?: string; message?: string };
    (self as unknown as Worker).postMessage({
      ok: false,
      error: { name: error?.name ?? 'Error', message: error?.message ?? String(err) },
    });
  }
};
