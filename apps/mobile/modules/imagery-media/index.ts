import { requireNativeView, requireOptionalNativeModule } from 'expo'
import type { ComponentType, Ref } from 'react'
import type { NativeSyntheticEvent, ViewProps } from 'react-native'
import type { CropFrame, PhotoEdit } from '../../src/core/edit'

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
  /** The edit the server now has of it from this iPhone, by the checksum of its adjustments; empty
   *  for none. With `modified`, when the photo had last changed (ms) as that was read. */
  edit?: string
  modified?: number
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
  /** Shown as an edit of its original; absent from a build that doesn't say. */
  edited?: boolean[]
  /** Where each was taken, in degrees; NaN where it doesn't say. */
  latitudes: number[]
  longitudes: number[]
  deleted: string[]
}

/** A thread that stopped answering while the app was in front, and what the app was doing. */
export interface HangRecord {
  thread: 'main' | 'js'
  at: string
  seconds: number
  notes: string[]
  /** Still going when the report was made. */
  ongoing?: boolean
  /** It never ended: the app was closed during it. */
  endedBy?: 'app closed'
}

interface ImageryMediaModule {
  /** JavaScript is still running: the watchdog records a hang when this stops while in front. */
  beat(): void
  /** One line of what the app is doing, kept with the last few dozen for a hang's report. */
  note(text: string): void
  /** The hangs on record, and MetricKit's own hang and crash reports as the system delivered them. */
  hangReport(): { hangs: HangRecord[]; system: unknown[] }
  /** The photo library's changes since `token`, from PhotoKit's persistent change history. */
  libraryChanges(token: string | null): Promise<LibraryChanges>
  /** What the runner needs to reach the server with no JavaScript running; the token is kept in
   *  the Keychain. Turning backup off drops the uploads under way. */
  configureBackup(url: string | null, token: string | null, enabled: boolean, deviceName: string | null, automatic: boolean): void
  /** Assets to back up, by local identifier, with their creation times (ms); one already queued
   *  keeps its state, unless it is in `again`: one that went up and has changed since, which is
   *  looked at once more for an edit to send. */
  enqueueBackup(ids: string[], created: number[], again?: string[]): void
  startBackup(): void
  backupStatus(): BackupRunnerStatus
  takeBackupResults(): BackupResult[]
  retryFailedBackups(): void
  /** Signed out, or another server: the queue and its files are dropped. */
  forgetBackup(): void
  /** Where a photo is on its way to the server: waiting, going up, or failed for good; null when
   *  it isn't in the queue. */
  backupState(localId: string): 'queued' | 'uploading' | 'failed' | null
  /** What the info panel says about a photo on this iPhone; with `exif`, what the camera recorded
   *  too, read from the original (left out for one only in iCloud). Null for an unknown asset. */
  assetDetails(localId: string, exif: boolean): Promise<AssetDetails | null>
  /** A small map of a place with a pin on it, as a file URL. */
  mapSnapshot(latitude: number, longitude: number, width: number, height: number, scale: number, dark: boolean, meters?: number): Promise<string | null>
  /** Saves a photo from the server into the photo library: its original, a Live Photo's video
   *  with it, dated `created` (ms). Resolves with the new asset's local identifier. */
  saveToLibrary(originalUrl: string, pairedUrl: string | null, token: string, created: number, video: boolean): Promise<string | null>
  /** The installed build's version and build number, as CI stamped them. */
  bundleVersion(): { version: string; build: string }
  addListener<E extends keyof ImageryMediaEvents>(event: E, listener: ImageryMediaEvents[E]): { remove(): void }
}

export interface AssetDetails {
  width: number
  height: number
  video: boolean
  live: boolean
  portrait: boolean
  hdr: boolean
  panorama: boolean
  screenshot: boolean
  /** Milliseconds. */
  duration: number
  created?: number
  latitude?: number
  longitude?: number
  filename?: string
  format?: string
  /** Bytes. */
  size?: number
  make?: string
  model?: string
  lens?: string
  iso?: number
  aperture?: number
  /** Seconds. */
  exposure?: number
  focalLength?: number
  focalLength35?: number
  exposureBias?: number
}

/** The media kit's library access and the background backup runner. Null where it isn't in the build. */
export const ImageryMedia = requireOptionalNativeModule<ImageryMediaModule>('ImageryMedia')

export interface TileRect {
  x: number
  y: number
  width: number
  height: number
}

export type GridMenuAction =
  | 'copy'
  | 'duplicate'
  | 'share'
  | 'favorite'
  | 'unfavorite'
  | 'album'
  | 'delete'
  | 'recover'
  | 'backup'
  | 'removeLocal'
  | 'download'
  | 'archive'
  | 'unarchive'
  | 'deleteForever'
  | 'save'
  | 'removeFromAlbum'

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
  /** When each was taken (ms), for an album; the timeline's come with its rows. */
  dates?: number[]
  /** Whether each is safely on the server, for an album; the timeline's come with its rows. */
  backed?: boolean[]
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
  /** The server's trash: a tile's long press offers Recover and Delete Permanently. */
  trash: boolean
  /** The archive: a tile's long press offers Unarchive in place of Archive. */
  archived?: boolean
  /** Someone else's photos, seen through a shared album: a long press offers Save to Library, and
   *  Remove from Album where `removesTheirs` says the account may take them out. */
  theirIds?: string[]
  removesTheirs?: boolean
  onOpen?: (event: NativeSyntheticEvent<{ id: string } & Partial<TileRect>>) => void
  onToggle?: (event: NativeSyntheticEvent<{ id: string }>) => void
  onMenu?: (event: NativeSyntheticEvent<{ id: string; action: GridMenuAction; album?: string }>) => void
  onLevel?: (event: NativeSyntheticEvent<{ level: number }>) => void
  /** The dates of the photos in view, oldest and newest, sent as they change by a day, and whether
   *  the newest photo is in view. */
  onVisibleDates?: (event: NativeSyntheticEvent<VisibleDates>) => void
}

export interface VisibleDates {
  first: number
  last: number
  newest: boolean
}

/** The media kit's grid: PhotoKit's thumbnails in a collection view, pinched between densities. */
export const PhotoGridView: ComponentType<PhotoGridProps> | null = ImageryMedia
  ? requireNativeView<PhotoGridProps>('ImageryMedia')
  : null

export interface LivePhotoProps extends ViewProps {
  /** The Live Photo's local identifier (no `ph://`). */
  assetId: string
  /** On screen in the viewer: a moment of it plays as it arrives. */
  active: boolean
  /** Raised to play it whole. */
  playToken: number
  onReady?: () => void
}

/** PhotoKit's Live Photo player: it plays while held. Null where it isn't in the build. */
export const LivePhotoView: ComponentType<LivePhotoProps> | null = requireOptionalNativeModule('ImageryLivePhoto')
  ? requireNativeView<LivePhotoProps>('ImageryLivePhoto')
  : null

export interface ScrollTickerProps extends ViewProps {
  /** How far apart the ticks are along the way the scroll view scrolls, in points. */
  step: number
  /** Tick as each multiple of `step` goes by, a ruler's marks under its line; otherwise as the
   *  nearest multiple becomes another, a strip's choice moving on. */
  marks?: boolean
}

/** A zero-size view in a scroll view that ticks, from the UI thread, for every step the reader
 *  scrolls it past. Null where it isn't in the build. */
export const ScrollTicker: ComponentType<ScrollTickerProps> | null = requireOptionalNativeModule('ImageryScrollTicker')
  ? requireNativeView<ScrollTickerProps>('ImageryScrollTicker')
  : null

export interface PhotoMapProps extends ViewProps {
  /** The photos to place, `ph://` or `imagery://` ids, newest first, with where each was taken. */
  ids: string[]
  latitudes: number[]
  longitudes: number[]
  serverUrl: string | null
  serverToken: string | null
  /** One photo tapped. */
  onOpen?: (event: NativeSyntheticEvent<{ id: string }>) => void
  /** A cluster tapped: the area its photos cover, its centre, and how many it holds. */
  onArea?: (
    event: NativeSyntheticEvent<{ south: number; west: number; north: number; east: number; latitude: number; longitude: number; count: number }>,
  ) => void
}

/** Photos' Places: the photos on the system's map, clustered as it zooms out. Null off iOS. */
export const PhotoMapView: ComponentType<PhotoMapProps> | null = requireOptionalNativeModule('ImageryPhotoMap')
  ? requireNativeView<PhotoMapProps>('ImageryPhotoMap')
  : null

interface ImageryEditorModule {
  /** Saves the edit as the photo's picture, the original kept under it, as Photos keeps its own.
   *  iOS asks the person first, each time: false when they said no. */
  saveEdit(localId: string, edit: PhotoEdit): Promise<boolean>
  /** Takes every edit off the photo, whoever made it. iOS asks first: false when the answer was no. */
  revertEdit(localId: string): Promise<boolean>
}

/** The editor's saving. Null where it isn't in the build. */
export const ImageryEditor = requireOptionalNativeModule<ImageryEditorModule>('ImageryEditor')

/** What the canvas says of a photo once it is open. */
export interface EditCanvasReady {
  /** The size of the copy it draws from, upright. */
  width: number
  height: number
  /** Already edited, by Imagery or not: there is an original to go back to. */
  edited: boolean
  /** The edit is another app's, and what is edited here is that edit as a picture. */
  over: boolean
  /** The edit it was saved with, where that was Imagery's: `readEdit` reads it. */
  edit?: unknown
}

export interface EditCanvasProps extends ViewProps {
  /** The photo's local identifier (no `ph://`). */
  assetId: string
  /** The edit to draw. Left out until `onReady`, so the photo opens with the edit it was saved with. */
  edit?: PhotoEdit
  /** The crop is the canvas's own once the photo is open, and `edit.crop` only what it last said;
   *  raised when the screen sets the crop itself. */
  cropToken: number
  /** Crop draws the whole photo under the crop's box, which is dragged there. */
  mode: 'adjust' | 'crop'
  /** Width over height the crop is held to; 0 for any. */
  aspect: number
  /** The room the screen's controls take, as top, left, bottom, right: the photo is fitted inside. */
  insets: number[]
  onReady?: (event: NativeSyntheticEvent<EditCanvasReady>) => void
  /** The crop, as the person moves it or as a turn, a tilt or a shape changes it. */
  onCrop?: (event: NativeSyntheticEvent<CropFrame>) => void
  onFail?: (event: NativeSyntheticEvent<{ message: string }>) => void
}

/** The photo in the editor, drawn with its edit by Core Image, and the crop's box over it. Null
 *  where it isn't in the build. */
export const EditCanvasView: ComponentType<EditCanvasProps> | null = ImageryEditor ? requireNativeView<EditCanvasProps>('ImageryEditor') : null
