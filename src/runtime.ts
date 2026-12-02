import { customStore, options } from './options.js'
import { cacheDirectory } from './paths.js'
import { LocalStore, type ResultStore } from './store.js'

/**
 * Per-process state shared by the sequencer, the reporter and the setup file.
 *
 * All three run in the Vitest main process, so a module-level value is enough and no
 * file, environment variable or socket is needed to pass a fact between them.
 */
let store: ResultStore | undefined
let start = 0

/** Absolute module ids kept in the run because a re-run is due, not because they missed. */
export const sampled = new Set<string>()

export function markRunStart(ms: number = Date.now()): void {
  start = ms
}

export function runStartedAt(): number {
  return start
}

/** The store for this repository, created once per process. */
export function storeFor(root: string): ResultStore {
  const custom = customStore()
  if (custom !== undefined) return custom
  store ??= new LocalStore(cacheDirectory(root), {
    maxEntriesPerKey: options().maxEntriesPerKey,
    maxBytes: options().maxBytes,
  })
  return store
}

export async function closeStore(): Promise<void> {
  const current = store
  store = undefined
  await current?.close()
}

/** Resets the module state. Tests call this between cases. */
export function resetRuntime(): void {
  sampled.clear()
  start = 0
  store = undefined
}