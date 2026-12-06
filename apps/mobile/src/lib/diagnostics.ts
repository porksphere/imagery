import { Dimensions, Platform } from 'react-native'
import { initialWindowMetrics } from 'react-native-safe-area-context'
import { serverAbout } from '@/core/about'
import { APP_BUILD, APP_VERSION } from '@/core/app-version'
import { database } from '@/core/db'
import { placesVersion } from '@/lib/places'
import { type PhotoGridHandle, ImageryMedia } from '../../modules/imagery-media'

/** The grids on screen, by what they show, so a report can ask each for its geometry. */
const grids = new Map<string, PhotoGridHandle>()

/** The viewer's video players' last few states, with any error, for a video that won't play. */
const videoEvents: { at: string; id: string; status: string; error?: string }[] = []

export function noteVideo(id: string, status: string, error?: string): void {
  videoEvents.push({ at: new Date().toISOString(), id: id.slice(0, 48), status, ...(error ? { error } : {}) })
  if (videoEvents.length > 12) videoEvents.shift()
}

export function registerGrid(name: string, grid: PhotoGridHandle): () => void {
  grids.set(name, grid)
  return () => {
    if (grids.get(name) === grid) grids.delete(name)
  }
}

/**
 * A report of what a screen recording can't show, to paste into a bug report: the grids' insets,
 * bounds and offsets as UIKit has them, the last pinch's plan and every frame of it (each layer's
 * scale, offset and opacity, and the fingers), the app's version and its server's, where backup
 * stands, and any time the app stopped answering, with what it was doing then. It holds no photos,
 * names or addresses.
 */
export async function diagnosticsReport(): Promise<string> {
  const window = Dimensions.get('window')
  const report: Record<string, unknown> = {
    app: APP_VERSION,
    build: APP_BUILD,
    os: `${Platform.OS} ${String(Platform.Version)}`,
    window: [window.width, window.height, window.scale],
    safeArea: initialWindowMetrics?.insets ?? null,
    grids: {},
  }
  for (const [name, grid] of grids) {
    try {
      ;(report.grids as Record<string, unknown>)[name] = await grid.diagnostics()
    } catch (error) {
      ;(report.grids as Record<string, unknown>)[name] = { error: error instanceof Error ? error.message : String(error) }
    }
  }
  report.video = videoEvents
  report.places = { version: placesVersion() }
  try {
    report.hangs = ImageryMedia?.hangReport?.() ?? null
  } catch (error) {
    report.hangs = { error: error instanceof Error ? error.message : String(error) }
  }
  try {
    // Its version and what it can do, never its address.
    report.server = serverAbout()
    report.backupRunner = ImageryMedia?.backupStatus?.() ?? null
    report.localAssets = database().getAllSync('SELECT state, count(*) AS n FROM local_asset GROUP BY state')
    report.remoteAssets = database().getFirstSync('SELECT count(*) AS n FROM remote_asset')
  } catch (error) {
    report.backupError = error instanceof Error ? error.message : String(error)
  }
  // Compact: the pinch trace is hundreds of rows of numbers, one line each would bury the rest.
  return JSON.stringify(report)
}
