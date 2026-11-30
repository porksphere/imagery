import { requireNativeView, requireOptionalNativeModule } from 'expo'
import type { ComponentType, Ref } from 'react'
import type { NativeSyntheticEvent, ViewProps } from 'react-native'

export interface ExportedFile {
  role: 'original' | 'paired_video' | 'rendition' | 'adjustments'
  name: string
  path: string
  size: number
  checksum: string
}

export interface ExportedAsset {
  files: ExportedFile[]
  /** The capture time PhotoKit has, milliseconds UTC. */
  takenAt?: number
}

interface ImageryMediaModule {
  /** Every file of a photo library asset, exported to temporary files and hashed with SHA-256. */
  exportAsset(localIdentifier: string): Promise<ExportedAsset>
  /** One part of an upload, read from the file at its offset; resolves with the HTTP status. */
  uploadPart(url: string, token: string, path: string, offset: number, length: number): Promise<number>
  remove(path: string): void
}

/** The media kit's library access and transfers. Null where it isn't in the build. */
export const ImageryMedia = requireOptionalNativeModule<ImageryMediaModule>('ImageryMedia')

export interface TileRect {
  x: number
  y: number
  width: number
  height: number
}

export type GridMenuAction = 'copy' | 'duplicate' | 'share' | 'favorite' | 'unfavorite' | 'album' | 'delete'

export interface PhotoGridHandle {
  /** The tile's rect in the window, scrolled into view first if it is out of sight. */
  tileRect(id: string): Promise<TileRect | null>
}

export interface PhotoGridProps extends ViewProps {
  ref?: Ref<PhotoGridHandle>
  /** The assets in order, as `ph://` ids, with their badges alongside. */
  ids: string[]
  favorites: boolean[]
  /** A video's duration as shown on its tile, empty for a photo. */
  durations: string[]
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
  onOpen?: (event: NativeSyntheticEvent<{ id: string } & Partial<TileRect>>) => void
  onToggle?: (event: NativeSyntheticEvent<{ id: string }>) => void
  onMenu?: (event: NativeSyntheticEvent<{ id: string; action: GridMenuAction; album?: string }>) => void
  onLevel?: (event: NativeSyntheticEvent<{ level: number }>) => void
}

/** The media kit's grid: PhotoKit's thumbnails in a collection view, pinched between densities. */
export const PhotoGridView: ComponentType<PhotoGridProps> | null = ImageryMedia
  ? requireNativeView<PhotoGridProps>('ImageryMedia')
  : null
