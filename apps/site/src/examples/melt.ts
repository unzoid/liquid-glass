/** How often the picture is halved: the last copy is 32 times smaller, a blur of some 26 px. */
const STEPS = 5;

interface Scratch {
  readonly canvas: HTMLCanvasElement;
  readonly pen: CanvasRenderingContext2D;
}

const levelPool: Scratch[] = [];
const overPool: Scratch[] = [];

const acquire = (pool: Scratch[], index: number, width: number, height: number): Scratch => {
  let slot = pool[index];
  if (!slot) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    slot = { canvas, pen: canvas.getContext("2d")! };
    pool[index] = slot;
    return slot;
  }
  const { canvas, pen } = slot;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  } else {
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.globalCompositeOperation = "source-over";
    pen.clearRect(0, 0, width, height);
  }
  return slot;
};

/**
 * Paint the lower part of `image` onto `canvas`, blurring more and more toward the bottom edge and
 * gone at the top one. The two lie over each other, the image filling its box as with
 * `object-fit: cover`.
 *
 * It looks as `ProgressiveBlur` does, but is painted once. A live blur is made again for every
 * frame in which anything under it moves: over a cover that plays, that leaves a phone no time
 * for the rest. Halving a picture again and again blurs it, and drawing the small copies back
 * up over each other, each only as far as it reaches, turns the steps into one slope.
 *
 * @param hold How much of the height keeps the full blur, %.
 */
export function paintMelt(canvas: HTMLCanvasElement, image: HTMLImageElement, hold: number): void {
  const box = { width: image.offsetWidth, height: image.offsetHeight };
  const tall = canvas.offsetHeight;
  const context = canvas.getContext("2d");
  if (!context || !image.naturalWidth || !box.width || !tall) return;
  // Sides that halve evenly.
  const even = 2 ** STEPS;
  const width = Math.ceil(box.width / even) * even;
  const height = Math.ceil(tall / even) * even;

  const levels: Scratch[] = [];
  for (let i = 0; i <= STEPS; i++) levels.push(acquire(levelPool, i, width >> i, height >> i));

  const fit = Math.max(box.width / image.naturalWidth, box.height / image.naturalHeight);
  const size = { width: image.naturalWidth * fit, height: image.naturalHeight * fit };
  levels[0]!.pen.setTransform(width / box.width, 0, 0, height / tall, 0, 0);
  levels[0]!.pen.drawImage(
    image,
    (box.width - size.width) / 2,
    (box.height - size.height) / 2 - (box.height - tall),
    size.width,
    size.height,
  );
  for (let i = 1; i <= STEPS; i++)
    levels[i]!.pen.drawImage(levels[i - 1]!.canvas, 0, 0, width >> i, height >> i);

  /** Keep what `pen` has up to `n` steps from the bottom, fading out over the next one. */
  const step = (1 - hold / 100) / (STEPS + 1);
  const keep = (pen: CanvasRenderingContext2D, n: number) => {
    const { width: w, height: h } = pen.canvas;
    const slope = pen.createLinearGradient(0, h, 0, 0);
    slope.addColorStop(hold / 100 + n * step, "#000");
    slope.addColorStop(hold / 100 + (n + 1) * step, "transparent");
    pen.globalCompositeOperation = "destination-in";
    pen.fillStyle = slope;
    pen.fillRect(0, 0, w, h);
  };
  for (let i = STEPS - 1; i >= 0; i--) {
    const over = acquire(overPool, i, width >> i, height >> i);
    over.pen.drawImage(levels[i + 1]!.canvas, 0, 0, width >> i, height >> i);
    keep(over.pen, STEPS - 1 - i);
    levels[i]!.pen.setTransform(1, 0, 0, 1, 0, 0);
    levels[i]!.pen.drawImage(over.canvas, 0, 0);
  }
  keep(levels[0]!.pen, STEPS);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  } else {
    context.clearRect(0, 0, width, height);
  }
  context.drawImage(levels[0]!.canvas, 0, 0);
}
