import { ImageryMedia } from '../../modules/imagery-media'

/** One line of what the app is doing, kept natively with the last few dozen, so the report of a
 *  hang says what led up to it. */
export function trace(text: string): void {
  ImageryMedia?.note?.(text)
}

let beating = false

/** Tells the native watchdog, once a second, that JavaScript is still running: silence while the
 *  app is in front is a hang it records. */
export function installWatchdog(): void {
  if (beating || !ImageryMedia?.beat) return
  beating = true
  ImageryMedia.beat()
  setInterval(() => ImageryMedia?.beat?.(), 1000)
}
