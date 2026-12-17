/**
 * A photo made small enough to send: the long side at most `maxSide` pixels, as a JPEG, base64 without the
 * data: prefix. Phone photos are several MB; this brings them to a few hundred KB, which a vision model reads
 * just as well. The photo is turned the way the camera held it (EXIF orientation), so text isn't sideways.
 */
export async function shrinkImage(file: Blob, maxSide = 1280, quality = 0.85): Promise<string> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error("That file couldn't be opened as a picture. Try a JPEG or PNG photo.");
  }
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error("This browser can't prepare the photo.");
  // A transparent PNG would turn black as a JPEG
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', quality).split(',')[1];
}
