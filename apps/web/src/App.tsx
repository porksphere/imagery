import type { User } from '@imagery/contracts'
import { useEffect, useState } from 'react'
import { ApiError, authStatus, logout, me } from './api.ts'
import { SignIn } from './SignIn.tsx'
import { StatusPill } from './StatusPill.tsx'
import { Timeline } from './Timeline.tsx'

type Gate = { kind: 'loading' } | { kind: 'signed-out'; setupNeeded: boolean } | { kind: 'signed-in'; user: User }

export function App() {
  const [gate, setGate] = useState<Gate>({ kind: 'loading' })

  useEffect(() => {
    me()
      .then((user) => setGate({ kind: 'signed-in', user }))
      .catch(async (err: unknown) => {
        if (!(err instanceof ApiError) || err.status !== 401) throw err
        const { setupNeeded } = await authStatus()
        setGate({ kind: 'signed-out', setupNeeded })
      })
  }, [])

  if (gate.kind === 'loading') return null
  if (gate.kind === 'signed-out') {
    return <SignIn setupNeeded={gate.setupNeeded} onSignedIn={(user) => setGate({ kind: 'signed-in', user })} />
  }
  return (
    <div className="app">
      <header className="bar">
        <span className="wordmark">Imagery</span>
        <StatusPill isAdmin={gate.user.isAdmin} />
        <span className="spacer" />
        <span className="who">{gate.user.name}</span>
        <button
          className="quiet"
          onClick={async () => {
            await logout()
            setGate({ kind: 'signed-out', setupNeeded: false })
          }}
        >
          Sign out
        </button>
      </header>
      <Timeline />
    </div>
  )
}
