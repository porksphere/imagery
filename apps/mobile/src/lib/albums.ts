import { Album, AlbumType } from 'expo-media-library'
import { useEffect, useState } from 'react'

export interface AlbumInfo {
  id: string
  title: string
}

let cache: AlbumInfo[] | null = null

/** The person's own albums. Favorites, Videos and the other smart albums are scopes of their own. */
export function useAlbums(): AlbumInfo[] {
  const [albums, setAlbums] = useState<AlbumInfo[]>(cache ?? [])
  useEffect(() => {
    let live = true
    Album.getAlbumsMetadata()
      .then((all) => {
        cache = all.filter((a) => a.type === AlbumType.ALBUM).map((a) => ({ id: a.id, title: a.title }))
        if (live) setAlbums(cache)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])
  return albums
}
