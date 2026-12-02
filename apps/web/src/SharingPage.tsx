import type { ShareLink } from '@imagery/contracts'
import { ExternalLink, FolderPlus, Images, Lock, SlidersHorizontal } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { refreshAlbums } from './albums.ts'
import { linkUrl, links as fetchLinks, revokeLink, thumbnailUrl, updateLink } from './api.ts'
import { ConfirmDialog, PromptDialog } from './Dialog.tsx'
import { linkTo } from './router.ts'
import { CopyLink, formValues, HomeOnlyNote, homeOnly, LinkForm, linkSummary, saveLink } from './ShareDialog.tsx'
import { toast } from './toast.tsx'

/**
 * Every link the account has made, as Google Photos' Sharing lists them: to its albums and to a few
 * photos at a time, each to copy again, change, or turn off.
 */
export function SharingPage() {
  const [list, setList] = useState<ShareLink[] | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [naming, setNaming] = useState<ShareLink | null>(null)
  const [ending, setEnding] = useState<ShareLink | null>(null)

  const load = useCallback(() => fetchLinks().then(({ links }) => setList(links)), [])
  useEffect(() => {
    void load()
  }, [load])

  const replace = (link: ShareLink) => setList((current) => current?.map((l) => (l.id === link.id ? link : l)) ?? null)

  return (
    <div className="sharing-page">
      <div className="page-head">
        <h1>Sharing</h1>
      </div>
      {list && list.length === 0 && (
        <div className="empty">
          <h2>No links yet</h2>
          <p>Share an album from its page, or select photos and share them, to make a link anyone can open, with or without an account.</p>
        </div>
      )}
      {list && list.some(homeOnly) && <HomeOnlyNote many={list.length > 1} />}
      <ul className="links">
        {list?.map((link) => (
          <li key={link.id} className="link-card">
            <div className="link-head">
              <a className="link-cover" {...(link.selection ? { href: linkUrl(link), target: '_blank', rel: 'noreferrer' } : linkTo(`/albums/${link.albumId}`))}>
                {link.coverId ? <img src={thumbnailUrl(link.coverId, link.id)} alt="" loading="lazy" /> : <Images size={28} />}
              </a>
              <div className="link-text">
                <strong>
                  {link.name}
                  {link.hasPassword && <Lock size={14} aria-label="Has a password" />}
                </strong>
                <span>{linkSummary(link)}</span>
              </div>
              <div className="link-actions">
                <CopyLink link={link} />
                <a className="quiet icon" href={linkUrl(link)} target="_blank" rel="noreferrer" aria-label="Open the link's page" title="Open the link's page">
                  <ExternalLink size={18} />
                </a>
                <button
                  className="quiet icon"
                  onClick={() => setEditing(editing === link.id ? null : link.id)}
                  aria-label="Change what the link allows"
                  title="Change what the link allows"
                  aria-expanded={editing === link.id}
                >
                  <SlidersHorizontal size={18} />
                </button>
                {link.selection && (
                  <button className="quiet icon" onClick={() => setNaming(link)} aria-label="Make an album of these photos" title="Make an album of these photos">
                    <FolderPlus size={18} />
                  </button>
                )}
                <button className="quiet small" onClick={() => setEnding(link)}>
                  Turn off
                </button>
              </div>
            </div>
            {editing === link.id && (
              <LinkForm
                initial={formValues(link)}
                hasPassword={link.hasPassword}
                submit="Save"
                onCancel={() => setEditing(null)}
                onSubmit={async (values) => {
                  replace(await saveLink(link, values))
                  setEditing(null)
                  toast('Link changed')
                }}
              />
            )}
          </li>
        ))}
      </ul>
      {naming && (
        <PromptDialog
          title="Make an album"
          placeholder="Album name"
          confirm="Make Album"
          onClose={() => setNaming(null)}
          onSubmit={async (name) => {
            replace(await updateLink(naming.id, { albumName: name }))
            await refreshAlbums()
            toast(`The photos are now the album ${name}, and the link still works`)
          }}
        />
      )}
      {ending && (
        <ConfirmDialog
          title="Turn off this link?"
          message={
            ending.selection
              ? 'Anyone with it can no longer open it. The photos stay in your library, and so does anything people added.'
              : `Anyone with it can no longer open ${ending.name}. The album stays as it is.`
          }
          confirm="Turn Off"
          onClose={() => setEnding(null)}
          onConfirm={async () => {
            await revokeLink(ending.id)
            setList((current) => current?.filter((l) => l.id !== ending.id) ?? null)
            toast('Link turned off')
          }}
        />
      )}
    </div>
  )
}
