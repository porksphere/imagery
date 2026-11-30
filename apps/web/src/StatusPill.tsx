import type { LibraryStatus } from '@imagery/contracts'
import { useEffect, useState } from 'react'
import { confirmMissing, libraryStatus } from './api.ts'

/** Says so when the library needs attention, and nothing when it doesn't. */
export function StatusPill({ isAdmin }: { isAdmin: boolean }) {
  const [status, setStatus] = useState<LibraryStatus | null>(null)

  useEffect(() => {
    let live = true
    const poll = () =>
      libraryStatus()
        .then((s) => live && setStatus(s))
        .catch(() => {})
    void poll()
    const timer = setInterval(poll, 5000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [])

  if (!status) return null
  if (status.state === 'offline') return <span className="pill warn">The library folder can't be found. Nothing is changed while it's away.</span>
  if (status.state === 'needs_confirmation') {
    return (
      <span className="pill warn">
        {status.waitingToTrash} photos are missing from the folder.
        {isAdmin && (
          <button className="link" onClick={() => confirmMissing().then(() => libraryStatus().then(setStatus))}>
            Move them to the trash
          </button>
        )}
      </span>
    )
  }
  if (status.pendingJobs > 0) return <span className="pill">Processing {status.pendingJobs}…</span>
  return null
}
