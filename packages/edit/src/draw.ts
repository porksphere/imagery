import { colorPlan, colorRows, colors, type Pixels } from './color.ts'
import { detailOf, refine } from './detail.ts'
import type { Tones } from './tones.ts'

const ROWS = 128

/**
 * Draws an edit's adjustments on a picture, in place: the photo as the edit crops it, at any size.
 * `perPixel` is how many of the picture's pixels one of the whole photo's is drawn on (1 for the
 * photo itself), `longSide` the whole turned photo's longer side, and `tones` the photo's own
 * curves where its bytes are not on sRGB's (`profile.ts`).
 *
 * It gives way after every few rows: a server lets other work in between them, and a caller with
 * nothing else to do runs it through.
 */
export function* draw(pixels: Pixels, width: number, height: number, channels: number, adjust: Record<string, number>, perPixel: number, longSide: number, tones: Tones | null = null): Generator<void> {
  if (colors(adjust)) {
    const plan = colorPlan(adjust, tones)
    for (let y = 0; y < height; y += ROWS) {
      colorRows(pixels, width, height, channels, plan, y, Math.min(height, y + ROWS))
      yield
    }
  }
  const detail = detailOf(adjust)
  if (detail) yield* refine(pixels, width, height, channels, detail, perPixel, longSide)
}

/** Runs work that gives way between its steps straight through, and hands back what it made. */
export function finish<T>(steps: Generator<void, T>): T {
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}
