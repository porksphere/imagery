import { api, type AssetV1 } from '@imagery/contracts'
import { placeLine } from '@imagery/places'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { Calendar, Camera, Film, Folder, Image as ImageIcon, MapPin, X } from 'lucide-react'
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { change, newId } from './api.ts'
import { duration, formatBytes, megapixels, takenDay, takenTime } from './format.ts'
import { toast } from './toast.tsx'

interface ViewerInfoProps {
  asset: AssetV1
  /** The photo as it is after a change made here. */
  onChanged: (asset: AssetV1) => void
  onClose: () => void
}

const FORMATS: Record<string, string> = { JPG: 'JPEG', TIF: 'TIFF', HEIF: 'HEIC' }

function format(asset: AssetV1): string {
  const name = asset.path.slice(asset.path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toUpperCase() : (asset.mime.split('/')[1] ?? '').toUpperCase()
  return FORMATS[ext] ?? ext
}

/** What the photo says of itself, beside it: its caption, when and where it was taken, its file. */
export function ViewerInfo({ asset, onChanged, onClose }: ViewerInfoProps) {
  const slash = asset.path.lastIndexOf('/')
  const name = asset.path.slice(slash + 1)
  const folder = slash > 0 ? asset.path.slice(0, slash) : ''

  // Its size is the file's, which only the file's own route says.
  const [bytes, setBytes] = useState<{ id: string; version: string | undefined; size: number } | null>(null)
  useEffect(() => {
    let wanted = true
    fetch(api.original(asset.id), { method: 'HEAD', credentials: 'same-origin' }).then(
      (res) => {
        const size = Number(res.headers.get('content-length'))
        if (wanted && res.ok && size > 0) setBytes({ id: asset.id, version: asset.version, size })
      },
      () => {},
    )
    return () => {
      wanted = false
    }
  }, [asset.id, asset.version])
  const size = bytes?.id === asset.id && bytes.version === asset.version ? bytes.size : null

  const about = [
    asset.width && asset.height ? megapixels(asset.width, asset.height) : null,
    asset.width && asset.height ? `${asset.width.toLocaleString()} × ${asset.height.toLocaleString()}` : null,
    asset.durationMs !== null ? duration(asset.durationMs) : null,
    format(asset),
    size !== null ? formatBytes(size) : null,
  ].filter(Boolean)

  const located = typeof asset.latitude === 'number' && typeof asset.longitude === 'number'
  const place = asset.place ? placeLine({ ...asset.place, area: asset.place.area ?? null }) : null
  const mine = !asset.shared && !asset.partner && asset.deletedAt === null

  return (
    <aside className="viewer-info" aria-label="Info">
      <header>
        <button className="quiet icon" onClick={onClose} aria-label="Close info">
          <X size={20} />
        </button>
        <h2>Info</h2>
      </header>
      {mine ? <Caption key={asset.id} asset={asset} onChanged={onChanged} /> : asset.description && <p className="info-caption">{asset.description}</p>}
      <Row icon={<Calendar size={20} />} title={takenDay(asset.takenLocal, asset.takenPrecision)}>
        {asset.takenPrecision === 'exact' && takenTime(asset.takenLocal, asset.takenOffset)}
      </Row>
      <Row icon={asset.kind === 'video' ? <Film size={20} /> : <ImageIcon size={20} />} title={name}>
        {about.join(' · ')}
      </Row>
      {folder && (
        <Row icon={<Folder size={20} />} title={folder}>
          In the library folder
        </Row>
      )}
      {asset.camera && <Row icon={<Camera size={20} />} title={asset.camera} />}
      {located && (
        <>
          <Row icon={<MapPin size={20} />} title={place ?? 'Where it was taken'}>
            <a href={`https://www.openstreetmap.org/?mlat=${asset.latitude}&mlon=${asset.longitude}#map=15/${asset.latitude}/${asset.longitude}`} target="_blank" rel="noreferrer">
              Open in OpenStreetMap
            </a>
          </Row>
          <PlaceMap latitude={asset.latitude!} longitude={asset.longitude!} />
        </>
      )}
    </aside>
  )
}

function Row({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="info-row">
      {icon}
      <div>
        <div className="info-title">{title}</div>
        {children && <small>{children}</small>}
      </div>
    </div>
  )
}

/** The photo's caption, kept as it is left: on leaving the field, or with Ctrl or ⌘ and Enter. */
function Caption({ asset, onChanged }: { asset: AssetV1; onChanged: (asset: AssetV1) => void }) {
  const kept = asset.description ?? ''
  const [text, setText] = useState(kept)
  const field = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    const el = field.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [text])

  const keep = async () => {
    const value = text.trim()
    setText(value)
    if (value === kept) return
    try {
      await change([{ type: 'SetDescription', opId: newId(), assetId: asset.id, value: value === '' ? null : value }])
      onChanged({ ...asset, description: value === '' ? null : value })
    } catch (err) {
      setText(kept)
      toast(`Couldn't keep the caption: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return (
    <textarea
      ref={field}
      className="info-caption"
      rows={1}
      maxLength={4000}
      placeholder="Add a caption"
      aria-label="Caption"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => void keep()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.blur()
        else if (e.key === 'Escape') {
          setText(kept)
          const el = e.currentTarget
          // After the text is back, so leaving the field keeps nothing.
          setTimeout(() => el.blur())
        }
      }}
    />
  )
}

/** A still map of where the photo was taken. */
function PlaceMap({ latitude, longitude }: { latitude: number; longitude: number }) {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<{ map: L.Map; mark: L.CircleMarker } | null>(null)

  useEffect(() => {
    if (!el.current) return
    const m = L.map(el.current, {
      zoomControl: false,
      dragging: false,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false,
      touchZoom: false,
    })
    m.attributionControl.setPrefix(false)
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(m)
    const mark = L.circleMarker([0, 0], { radius: 8, color: '#fff', weight: 3, fillColor: '#2f62f0', fillOpacity: 1, interactive: false }).addTo(m)
    map.current = { map: m, mark }
    return () => {
      m.remove()
      map.current = null
    }
  }, [])

  useEffect(() => {
    map.current?.map.setView([latitude, longitude], 12, { animate: false })
    map.current?.mark.setLatLng([latitude, longitude])
  }, [latitude, longitude])

  return <div className="info-map" ref={el} />
}
