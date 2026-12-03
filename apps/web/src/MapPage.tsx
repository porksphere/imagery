import type { MapPoints } from '@imagery/contracts'
import L from 'leaflet'
import { ImageDown } from 'lucide-react'
import 'leaflet.markercluster'
import 'leaflet/dist/leaflet.css'
import 'leaflet.markercluster/dist/MarkerCluster.css'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { applyOps, mapPoints, newId, thumbnailUrl } from './api.ts'
import { GAP, type GridItem, rowHeightFor, TileGrid, useWidth } from './Grid.tsx'
import { justify } from './justify.ts'
import { saveToLibrary, useLibraryVersion } from './library.ts'
import { Viewer, type ViewerItem } from './Viewer.tsx'

/** Beside the map, the photos in view, newest first; past this many the rest wait for a closer look. */
const SHOWN = 300
const NO_SELECTION: ReadonlySet<string> = new Set()

interface PhotoMarkerOptions extends L.MarkerOptions {
  /** The photo's place in the list, newest first, so a cluster can show its newest. */
  order: number
}

function pin(id: string, version: string, count?: number): L.DivIcon {
  const badge = count && count > 1 ? `<span class="pin-count">${count > 999 ? '999+' : count}</span>` : ''
  return L.divIcon({
    className: 'photo-pin',
    html: `<img src="${thumbnailUrl(id, version)}" alt="" loading="lazy" />${badge}`,
    iconSize: [56, 56],
    iconAnchor: [28, 56],
  })
}

/**
 * Where photos were taken, as Google Photos' web shows its places: the photos on a map, gathered
 * into the newest of each cluster as it zooms out, and beside it the photos in the part of the
 * world on screen. A cluster zooms in to its photos; a photo opens in the viewer among the others
 * in view.
 */
export function MapPage() {
  const mapRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const width = useWidth(panelRef)
  const version = useLibraryVersion()
  const [points, setPoints] = useState<MapPoints | null>(null)
  const [bounds, setBounds] = useState<L.LatLngBounds | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const map = useRef<L.Map | null>(null)
  const cluster = useRef<L.MarkerClusterGroup | null>(null)
  const framed = useRef(false)

  const load = useCallback(() => {
    mapPoints()
      .then(setPoints)
      .catch(() => {})
  }, [])
  useEffect(load, [load, version])

  useEffect(() => {
    const el = mapRef.current
    if (!el) return
    const m = L.map(el, { zoomControl: true, worldCopyJump: true }).setView([20, 0], 2)
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(m)
    const group = L.markerClusterGroup({
      showCoverageOnHover: false,
      maxClusterRadius: 60,
      iconCreateFunction: (c) => {
        const markers = c.getAllChildMarkers()
        const newest = markers.reduce((best, mk) =>
          (mk.options as PhotoMarkerOptions).order < (best.options as PhotoMarkerOptions).order ? mk : best,
        )
        const { id, version: v } = (newest.options as PhotoMarkerOptions & { photo: { id: string; version: string } }).photo
        return pin(id, v, markers.length)
      },
    })
    group.addTo(m)
    const report = () => setBounds(m.getBounds())
    m.on('moveend', report)
    map.current = m
    cluster.current = group
    report()
    // The map's box changes with the window and the sidebar; Leaflet only measures when told.
    const observer = new ResizeObserver(() => m.invalidateSize())
    observer.observe(el)
    return () => {
      observer.disconnect()
      m.remove()
      map.current = null
      cluster.current = null
    }
  }, [])

  useEffect(() => {
    const m = map.current
    const group = cluster.current
    if (!m || !group || !points) return
    group.clearLayers()
    const markers = points.ids.map((id, i) => {
      const options: PhotoMarkerOptions & { photo: { id: string; version: string } } = {
        icon: pin(id, points.versions[i]!),
        order: i,
        photo: { id, version: points.versions[i]! },
      }
      const marker = L.marker([points.latitudes[i]!, points.longitudes[i]!], options)
      marker.on('click', () => setOpen(id))
      return marker
    })
    group.addLayers(markers)
    // Opens on the newest photos' part of the world, the way the phone's map does.
    if (!framed.current && markers.length > 0) {
      framed.current = true
      const recent = L.latLngBounds(markers.slice(0, 200).map((mk) => mk.getLatLng()))
      m.fitBounds(recent.pad(0.2), { maxZoom: 13 })
    }
    setBounds(m.getBounds())
  }, [points])

  // The photos in view, newest first.
  const inView = useMemo(() => {
    if (!points || !bounds) return []
    const out: number[] = []
    for (let i = 0; i < points.ids.length; i++) {
      if (bounds.contains([points.latitudes[i]!, points.longitudes[i]!])) out.push(i)
    }
    return out
  }, [points, bounds])

  const grid = useMemo<GridItem[]>(
    () =>
      points
        ? inView.slice(0, SHOWN).map((i) => ({
            id: points.ids[i]!,
            version: points.versions[i]!,
            ratio: points.ratios[i] ?? 1,
            thumbhash: points.thumbhashes[i] ?? null,
            kind: points.kinds[i]!,
            durationMs: points.durations[i] ?? null,
            favorite: points.favorites[i]!,
          }))
        : [],
    [points, inView],
  )
  const viewerItems = useMemo<ViewerItem[]>(
    () =>
      points
        ? inView.map((i) => ({
            id: points.ids[i]!,
            version: points.versions[i]!,
            kind: points.kinds[i]!,
            takenLocal: points.takenLocal[i]!,
            favorite: points.favorites[i]!,
          }))
        : [],
    [points, inView],
  )
  const rowHeight = Math.min(160, rowHeightFor(width))
  const layout = useMemo(() => (width > 0 ? justify(grid.map((g) => g.ratio), width, rowHeight, GAP) : null), [grid, width, rowHeight])

  const setFavorite = useCallback(
    (assetId: string, value: boolean) => {
      setPoints((p) => {
        if (!p) return p
        const i = p.ids.indexOf(assetId)
        if (i === -1) return p
        const favorites = [...p.favorites]
        favorites[i] = value
        return { ...p, favorites }
      })
      applyOps([{ type: 'SetFavorite', opId: newId(), assetId, value }]).catch(load)
    },
    [load],
  )

  const theirs = open && points?.sharedBy ? points.sharedBy[points.ids.indexOf(open)] : null

  return (
    <main className="map-page">
      <div className="map" ref={mapRef} />
      <aside className="map-panel">
        <div className="map-panel-head">
          <h1>Map</h1>
          <span className="hint">
            {points === null
              ? ''
              : points.ids.length === 0
                ? 'No photos say where they were taken yet'
                : inView.length === 0
                  ? 'No photos in this part of the map'
                  : inView.length === 1
                    ? '1 photo here'
                    : `${inView.length.toLocaleString()} photos here`}
          </span>
        </div>
        <div className="map-photos" ref={panelRef}>
          {layout && (
            <TileGrid
              items={grid}
              layout={layout}
              height={layout.height}
              selecting={false}
              selected={NO_SELECTION}
              onOpen={setOpen}
              onToggle={() => {}}
            />
          )}
          {inView.length > SHOWN && <p className="hint centered">Zoom in to see the other {(inView.length - SHOWN).toLocaleString()}.</p>}
        </div>
      </aside>
      {open && (
        <Viewer
          items={viewerItems.some((v) => v.id === open) ? viewerItems : viewerItems.concat(points ? pointItem(points, open) : [])}
          current={open}
          onNavigate={setOpen}
          onClose={() => setOpen(null)}
          onFavorite={theirs ? undefined : setFavorite}
          subtitle={theirs ? `Shared by ${theirs}` : undefined}
          actions={
            theirs ? (
              <button className="quiet icon labelled on-dark" onClick={() => void saveToLibrary([open])}>
                <ImageDown size={20} />
                <span>Save to library</span>
              </button>
            ) : undefined
          }
        />
      )}
    </main>
  )
}

function pointItem(points: MapPoints, id: string): ViewerItem[] {
  const i = points.ids.indexOf(id)
  if (i === -1) return []
  return [{ id, version: points.versions[i]!, kind: points.kinds[i]!, takenLocal: points.takenLocal[i]!, favorite: points.favorites[i]! }]
}
