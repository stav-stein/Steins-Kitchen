// Phone photos and screenshots are often several MB each, but the server (Vercel) accepts
// about 4.5 MB per request. Shrink images in the browser before uploading: smaller files
// also upload faster and are plenty for reading a recipe.

/** Total bytes allowed in one upload, leaving room for the form's own overhead. */
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;

/** Each pass shrinks harder, until all files together fit. */
const PASSES = [
  { maxSide: 2000, quality: 0.85 },
  { maxSide: 1600, quality: 0.8 },
  { maxSide: 1280, quality: 0.72 },
  { maxSide: 1024, quality: 0.65 },
  { maxSide: 800, quality: 0.6 },
];

async function loadBitmap(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if ('createImageBitmap' in window) {
    try {
      return await createImageBitmap(file);
    } catch {
      // fall through to <img>, which handles some formats createImageBitmap doesn't
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function shrinkOne(file: File, maxSide: number, quality: number): Promise<File> {
  const source = await loadBitmap(file);
  const width = 'naturalWidth' in source ? source.naturalWidth : source.width;
  const height = 'naturalHeight' in source ? source.naturalHeight : source.height;
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas unavailable');
  ctx.fillStyle = '#fff'; // transparent PNG areas become white, not black
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  if ('close' in source) source.close();
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', quality)
  );
  if (!blob) throw new Error('could not encode image');
  const name = file.name.replace(/\.[^.]+$/, '') + '.jpg';
  return new File([blob], name, { type: 'image/jpeg', lastModified: file.lastModified });
}

/**
 * Return the images resized so that together they fit in one upload. Files that are
 * already small enough are kept as they are. If the browser can't read a file (rare
 * formats), the original is kept.
 */
export async function shrinkImagesForUpload(files: File[]): Promise<File[]> {
  const total = (list: File[]) => list.reduce((sum, f) => sum + f.size, 0);
  if (total(files) <= MAX_TOTAL_BYTES && files.every((f) => f.type !== 'image/heic')) {
    return files;
  }
  let result = files;
  for (const { maxSide, quality } of PASSES) {
    const perFile = MAX_TOTAL_BYTES / files.length;
    result = await Promise.all(
      files.map(async (file) => {
        if (file.size <= perFile && file.type !== 'image/heic') return file;
        try {
          const small = await shrinkOne(file, maxSide, quality);
          return small.size < file.size ? small : file;
        } catch {
          return file;
        }
      })
    );
    if (total(result) <= MAX_TOTAL_BYTES) break;
  }
  return result;
}
