/**
 * Bitmaps taken from a 2D canvas with `transferToImageBitmap`. WebKit uploads these to WebGL
 * with straight alpha while other engines premultiply them, so the worker is told which bitmaps
 * came this way and premultiplies them itself where the engine doesn't.
 */
const snapshots = new WeakSet<ImageBitmap>();
/** Scratch canvases larger than this are shrunk to 0×0 after snapshotting to avoid pinning large mobile buffers. */
const SCRATCH_KEEP_PIXELS = 256 * 256;

export function snapshot(canvas: OffscreenCanvas): ImageBitmap {
  const image = canvas.transferToImageBitmap();
  snapshots.add(image);
  if (canvas.width * canvas.height > SCRATCH_KEEP_PIXELS) {
    canvas.width = 0;
    canvas.height = 0;
  }
  return image;
}

export function isSnapshot(image: ImageBitmap): boolean {
  return snapshots.has(image);
}
