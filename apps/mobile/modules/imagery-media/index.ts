import { requireNativeView, requireOptionalNativeModule } from 'expo'
import type { ComponentType, Ref } from 'react'
import type { NativeSyntheticEvent, ViewProps } from 'react-native'

/** The background runner's state: what it is doing, and how much of its queue is where. */
export interface BackupRunnerStatus {
  state: 'idle' | 'running' | 'off' | 'signed-out' | 'offline'
  running: boolean
  /** Queued, or failed with attempts left. */
  waiting: number
  /** Being exported, uploading, or being completed. */
  active: number
  done: number
  /** Failed with no attempts left. */
  failed: number
  message?: string
}

/** An asset the runner finished with since it was last asked. */
export interface BackupResult {
  id: string
  state: 'done' | 'skipped' | 'failed'
  checksum?: string
  error?: string
  attempts: number
}

type ImageryMediaEvents = {
  onBackupChange: (status: BackupRunnerStatus) => void
}

/** What changed in the photo library since a token, as columns: one entry per asset in each. */
export interface LibraryChanges {
  /** Everything, rather than what changed: no token was given, or PhotoKit had let it go. */
  reset: boolean
  /** The token to ask with next time. */
  token?: string
  ids: string[]
  created: number[]
  modified: number[]
  widths: number[]
  heights: number[]
  videos: boolean[]
  lives: boolean[]
  screenshots: boolean[]
  /** Milliseconds; 0 for a photo. */
  durations: number[]
  favorites: boolean[]
  deleted: string[]
}

interface ImageryMediaModule {
  /** The photo library's changes since `token`, from PhotoKit's persistent change history. */
  libraryChanges(token: string | null): Promise<LibraryChanges>
  /** What the runner needs to reach the server with no JavaScript running; the token is kept in
   *  the Keychain. Turning backup off drops the uploads under way. */
  configureBackup(url: string | null, token: string | null, enabled: boolean, deviceName: string | null): void
  /** Assets to back up, by local identifier, with their creation times (ms); one already queued
   *  keeps its state. */
  enqueueBackup(ids: string[], created: number[]): void
  startBackup(): void
  backupStatus(): BackupRunnerStatus
  takeBackupResults(): BackupResult[]
  retryFailedBackups(): void
  /** Signed out, or another server: the queue and its files are dropped. */
  forgetBackup(): void
  /** The installed build's version and build number, as CI stamped them. */
  bundleVersion(): { version: string; build: string }
  addListener<E extends keyof ImageryMediaEvents>(event: E, listener: ImageryMediaEvents[E]): { remove(): void }
}

/** The media kit's library access and the background backup runner. Null where it isn't in the build. */
export const ImageryMedia = requireOptionalNativeModule<ImageryMediaModule>('ImageryMedia')

export interface TileRect {
  x: number
  y: number
  width: number
  height: number
}

export type GridMenuAction = 'copy' | 'duplicate' | 'share' | 'favorite' | 'unfavorite' | 'album' | 'delete' | 'recover'

export interface PhotoGridHandle {
  /** The tile's rect in the window, scrolled into view first if it is out of sight. */
  tileRect(id: string): Promise<TileRect | null>
  /** The grid's geometry as UIKit has it, and what the last pinch planned. */
  diagnostics(): Promise<Record<string, unknown>>
}

export interface PhotoGridProps extends ViewProps {
  ref?: Ref<PhotoGridHandle>
  /** The assets in order, as `ph://` ids, with their badges alongside: for an album. The timeline's
   *  scopes are read by the grid itself (`query`). */
  ids?: string[]
  favorites?: boolean[]
  /** A video's duration as shown on its tile, empty for a photo. */
  durations?: string[]
  /** The app's database and the query the grid reads its photos with (columns: id, favorite,
   *  video, duration_ms, thumbhash), read again whenever `generation` changes. */
  databasePath: string | null
  query: string | null
  generation: number
  /** The densities a pinch moves between, sparsest first: columns, gaps and corner radii in points. */
  columns: number[]
  gaps: number[]
  radii: number[]
  level: number
  aspectFit: boolean
  selecting: boolean
  selectedIds: string[]
  /** The tile whose photo is out in the viewer, not drawn in the grid. */
  hiddenId: string | null
  albumIds: string[]
  albumTitles: string[]
  /** The list's identity: a new one opens at its newest. */
  listKey: string
  /** Where `imagery://` tiles, photos only on the server, are fetched from, with the session's token. */
  serverUrl: string | null
  serverToken: string | null
  /** The server's trash: a tile's long press offers Recover alone. */
  trash: boolean
  onOpen?: (event: NativeSyntheticEvent<{ id: string } & Partial<TileRect>>) => void
  onToggle?: (event: NativeSyntheticEvent<{ id: string }>) => void
  onMenu?: (event: NativeSyntheticEvent<{ id: string; action: GridMenuAction; album?: string }>) => void
  onLevel?: (event: NativeSyntheticEvent<{ level: number }>) => void
}

/** The media kit's grid: PhotoKit's thumbnails in a collection view, pinched between densities. */
export const PhotoGridView: ComponentType<PhotoGridProps> | null = ImageryMedia
  ? requireNativeView<PhotoGridProps>('ImageryMedia')
  : null
