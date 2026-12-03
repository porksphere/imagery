import { FolderPlus, ListPlus, Plus, Users } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { addToAlbum, createAlbum, refreshAlbums, useAlbums, useSharedAlbums } from './albums.ts'
import { PromptDialog } from './Dialog.tsx'
import { toast } from './toast.tsx'

const plural = (n: number) => (n === 1 ? '1 photo' : `${n.toLocaleString()} photos`)

/**
 * "Add to album", as Google Photos' web offers it: a menu of a new album and then the account's
 * albums, the most recently changed first, with a filter once there are many.
 */
export function AddToAlbum({
  assetIds,
  exclude,
  dark,
  onDone,
}: {
  assetIds: string[]
  /** The album being looked at, which isn't offered. */
  exclude?: string
  /** Drawn over a photo, in the viewer. */
  dark?: boolean
  onDone?: () => void
}) {
  const own = useAlbums()
  const shared = useSharedAlbums()
  // Albums others share are offered where this account may add to them.
  const albums = own && [...own, ...(shared ?? []).filter((a) => a.access === 'add')]
  const [open, setOpen] = useState(false)
  const [naming, setNaming] = useState(false)
  const [filter, setFilter] = useState('')
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    void refreshAlbums()
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', close)
    window.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', escape, true)
    }
  }, [open])

  const shown = (albums ?? []).filter((a) => a.id !== exclude && a.name.toLowerCase().includes(filter.trim().toLowerCase()))

  const add = async (id: string, name: string) => {
    setOpen(false)
    try {
      await addToAlbum(id, assetIds)
      toast(`Added ${plural(assetIds.length)} to ${name}`)
      onDone?.()
    } catch (err) {
      toast(`Couldn't add to ${name}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return (
    <div className="picker" ref={ref}>
      <button
        className={`quiet icon labelled${dark ? ' on-dark' : ''}`}
        disabled={assetIds.length === 0}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <ListPlus size={20} />
        <span>Add to album</span>
      </button>
      {open && (
        <div className="menu" role="menu">
          <button
            role="menuitem"
            className="menu-item"
            onClick={() => {
              setOpen(false)
              setNaming(true)
            }}
          >
            <Plus size={18} />
            New album
          </button>
          {(albums?.length ?? 0) > 8 && (
            <input className="menu-filter" autoFocus placeholder="Find an album" value={filter} onChange={(e) => setFilter(e.target.value)} />
          )}
          <div className="menu-scroll">
            {shown.map((a) => (
              <button key={a.id} role="menuitem" className="menu-item" onClick={() => void add(a.id, a.name)} title={a.owner && `Shared by ${a.owner}`}>
                {a.owner ? <Users size={18} /> : <FolderPlus size={18} />}
                <span className="menu-name">{a.name}</span>
                <span className="menu-count">{a.count.toLocaleString()}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {naming && (
        <PromptDialog
          title="New album"
          placeholder="Album name"
          confirm="Create"
          onClose={() => setNaming(false)}
          onSubmit={async (name) => {
            await createAlbum(name, assetIds)
            toast(assetIds.length ? `Added ${plural(assetIds.length)} to ${name}` : `Made ${name}`)
            onDone?.()
          }}
        />
      )}
    </div>
  )
}
