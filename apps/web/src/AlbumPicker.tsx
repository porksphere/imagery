import { FolderPlus, ListPlus, Plus, Users } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { addToAlbum, createAlbum, refreshAlbums, useAlbums, useSharedAlbums } from './albums.ts'
import { grouped, type MenuEntry } from './ContextMenu.tsx'
import { PromptDialog } from './Dialog.tsx'
import { toast } from './toast.tsx'

const plural = (n: number) => (n === 1 ? '1 photo' : `${n.toLocaleString()} photos`)

async function add(id: string, name: string, assetIds: string[]): Promise<boolean> {
  try {
    await addToAlbum(id, assetIds)
    toast(`Added ${plural(assetIds.length)} to ${name}`)
    return true
  } catch (err) {
    toast(`Couldn't add to ${name}: ${err instanceof Error ? err.message : String(err)}`)
    return false
  }
}

function NewAlbum({ assetIds, onClose, onDone }: { assetIds: string[]; onClose: () => void; onDone?: () => void }) {
  return (
    <PromptDialog
      title="New album"
      placeholder="Album name"
      confirm="Create"
      onClose={onClose}
      onSubmit={async (name) => {
        await createAlbum(name, assetIds)
        toast(assetIds.length ? `Added ${plural(assetIds.length)} to ${name}` : `Made ${name}`)
        onDone?.()
      }}
    />
  )
}

/** The albums photos can be added to: the account's own, and those others share where it may add. */
function useAddable(exclude?: string) {
  const own = useAlbums()
  const shared = useSharedAlbums()
  return own && [...own, ...(shared ?? []).filter((a) => a.access === 'add')].filter((a) => a.id !== exclude)
}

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
  const albums = useAddable(exclude)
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

  const shown = (albums ?? []).filter((a) => a.name.toLowerCase().includes(filter.trim().toLowerCase()))

  const choose = async (id: string, name: string) => {
    setOpen(false)
    if (await add(id, name, assetIds)) onDone?.()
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
              <button key={a.id} role="menuitem" className="menu-item" onClick={() => void choose(a.id, a.name)} title={a.owner && `Shared by ${a.owner}`}>
                {a.owner ? <Users size={18} /> : <FolderPlus size={18} />}
                <span className="menu-name">{a.name}</span>
                <span className="menu-count">{a.count.toLocaleString()}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {naming && <NewAlbum assetIds={assetIds} onClose={() => setNaming(false)} onDone={onDone} />}
    </div>
  )
}

/**
 * Add to album as a row of a photo's right-click menu: a new album and then the albums, as the
 * button lists them. `dialog` is where the new one is named, drawn by the page since the menu has
 * gone by then.
 */
export function useAddToAlbumEntry(exclude?: string): { entry: (assetIds: string[]) => MenuEntry; dialog: ReactNode } {
  const albums = useAddable(exclude)
  const [naming, setNaming] = useState<string[] | null>(null)
  return {
    entry: (assetIds) => ({
      label: 'Add to album',
      icon: ListPlus,
      more: grouped(
        [{ label: 'New album', icon: Plus, run: () => setNaming(assetIds) }],
        (albums ?? []).map((a) => ({ label: a.name, icon: a.owner ? Users : FolderPlus, run: () => void add(a.id, a.name, assetIds) })),
      ),
    }),
    dialog: naming && <NewAlbum assetIds={naming} onClose={() => setNaming(null)} />,
  }
}
