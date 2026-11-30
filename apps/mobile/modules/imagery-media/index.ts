import { requireOptionalNativeModule } from 'expo'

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
