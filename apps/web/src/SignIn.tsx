import type { User } from '@imagery/contracts'
import { type FormEvent, useState } from 'react'
import { login, setup } from './api.ts'
import { Mark } from './Wordmark.tsx'

export function SignIn({ setupNeeded, onSignedIn }: { setupNeeded: boolean; onSignedIn: (user: User) => void }) {
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const session = await (setupNeeded ? setup(name, password) : login(name, password))
      onSignedIn(session.user)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="signin">
      <form onSubmit={submit}>
        <Mark size={56} />
        <h1>{setupNeeded ? 'Set up Imagery' : 'Sign in to Imagery'}</h1>
        {setupNeeded && <p className="hint">This first account is the server's admin. Its photos live in a folder named after it.</p>}
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="username" autoFocus required />
        </label>
        <label>
          Password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={setupNeeded ? 'new-password' : 'current-password'}
            minLength={8}
            required
          />
        </label>
        {error && <p className="error">{error}</p>}
        <button type="submit" disabled={busy}>
          {setupNeeded ? 'Create account' : 'Sign in'}
        </button>
      </form>
    </main>
  )
}
