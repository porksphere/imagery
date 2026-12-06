import type { Ability, About } from '@imagery/contracts'
import { getValue, setValue } from './db'
import type { ServerClient } from './server'

const KEY = 'server.about'

/** What the server last said of itself; null for one built before servers said, or not asked yet. */
export function serverAbout(): About | null {
  const saved = getValue(KEY)
  return saved ? (JSON.parse(saved) as About) : null
}

export function saveAbout(about: About | null): void {
  setValue(KEY, about ? JSON.stringify(about) : null)
}

/** Asks again: the server may have been updated since. */
export async function refreshAbout(server: ServerClient, signal?: AbortSignal): Promise<About | null> {
  const about = await server.about(signal)
  saveAbout(about)
  return about
}

/** Whether the server has an ability (docs/RELEASES.md → Abilities). One that lists none has none. */
export function can(ability: Ability): boolean {
  return serverAbout()?.abilities.includes(ability) ?? false
}
