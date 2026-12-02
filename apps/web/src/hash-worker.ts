import { createSHA256 } from 'hash-wasm'

const CHUNK = 8 * 1024 * 1024
const scope = self as unknown as { postMessage(message: unknown): void; onmessage: ((e: MessageEvent<{ id: number; file: File }>) => void) | null }

/**
 * SHA-256 of a file, a slice at a time, in WebAssembly and off the page's thread: a browser has
 * crypto.subtle only in a secure context, and Imagery is as often opened over plain http at home.
 */
scope.onmessage = async ({ data: { id, file } }) => {
  try {
    const hasher = await createSHA256()
    hasher.init()
    for (let at = 0; at < file.size; at += CHUNK) hasher.update(new Uint8Array(await file.slice(at, at + CHUNK).arrayBuffer()))
    scope.postMessage({ id, checksum: hasher.digest('hex') })
  } catch (err) {
    scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) })
  }
}
