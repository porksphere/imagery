import { api } from '@imagery/contracts'

/** Where a grid and a viewer find a photo's pictures: the account's own routes, or a link's. */
export interface Media {
  thumbnail(id: string, version: string): string
  preview(id: string, version: string): string
  original(id: string, download?: boolean): string
  /** A Live Photo's video. */
  motion(id: string): string
}

export const accountMedia: Media = {
  thumbnail: (id, version) => `${api.thumbnail(id)}?v=${version}`,
  preview: (id, version) => `${api.preview(id)}?v=${version}`,
  original: (id) => api.original(id),
  motion: (id) => `${api.asset(id)}/paired-video`,
}

export const shareMedia = (token: string): Media => {
  const base = (id: string) => `${api.share(token)}/assets/${id}`
  return {
    thumbnail: (id, version) => `${base(id)}/thumbnail?v=${version}`,
    preview: (id, version) => `${base(id)}/preview?v=${version}`,
    original: (id, download) => `${base(id)}/original${download ? '?download' : ''}`,
    motion: (id) => `${base(id)}/paired-video`,
  }
}
