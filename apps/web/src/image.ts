export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // the media service's limit
const MAX_SIDE = 2000;

export function fitWithin(width: number, height: number, max: number): [number, number] {
  const scale = Math.min(1, max / Math.max(width, height));
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

/** Makes a phone photo small enough to upload. Every photo is redrawn, which also drops the location a phone stores in it. */
export async function shrinkPhoto(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('This photo cannot be opened. Use a JPEG, PNG or WebP photo.');
  });
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = fitWithin(bitmap.width, bitmap.height, MAX_SIDE);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff'; // JPEG has no transparency
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.88));
  canvas.width = canvas.height = 0; // frees the memory now, which matters on a phone with 8 photos
  if (!blob) throw new Error('This photo could not be prepared. Close other apps, then try again.');
  return new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
}

export const UPLOAD_ERRORS = {
  FILE_TOO_LARGE: 'This file is too big. Files can be up to 10 MB.',
  UNSUPPORTED_TYPE: 'This kind of file is not accepted. Use a JPEG, PNG or WebP photo.',
  STORAGE_FULL: 'Your file storage is full, so nothing more can be uploaded.',
};
