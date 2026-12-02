import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { entryName, hasOwnFile, validate } from './entry.js'
import type { CacheEntry } from './types.js'

/**
 * Where records live. The local store is the default; a consumer may supply another one
 * (a shared directory, a network store) through the `store` option.
 *
 * A key maps to several entries, because one test file can depend on different sets of
 * files on different branches. A lookup reads all of them and accepts the first that
 * still matches. A store that keeps only one record per key is correct, just less
 * reusable across branches.
 */
export interface ResultStore {
  get(key: string): Promise<CacheEntry | undefined>
  entries(key: string): AsyncIterable<CacheEntry>
  put(key: string, entry: CacheEntry): Promise<void>
  /** Removes every entry under a key. Used when a re-run disproves a recorded pass. */
  deleteKey(key: string): Promise<void>
  close(): Promise<void>
}

/** Result keys are 32 hex characters. Anything else never reaches the filesystem. */
const KEY = /^[a-f0-9]{32}$/

const SWEEP_INTERVAL_MS = 10 * 60 * 1000
const SWEEP_MAX_FILES = 200_000

export interface LocalStoreOptions {
  maxEntriesPerKey?: number
  maxBytes?: number
  /** Told about an unreadable entry that was removed. */
  onCorrupt?: (path: string) => void
}

/**
 * Entries under `<dir>/results/<key>/<entry>.json`.
 *
 * A write goes to a temporary file and is renamed into place, so a concurrent reader never
 * sees half an entry and two processes writing the same entry cannot interleave. Pruning
 * touches only paths this store built from a validated key.
 */
export class LocalStore implements ResultStore {
  readonly results: string
  private readonly maxEntries: number
  private readonly maxBytes: number
  private readonly onCorrupt: (path: string) => void

  constructor(readonly dir: string, options: LocalStoreOptions = {}) {
    this.results = join(dir, 'results')
    this.maxEntries = Math.max(1, options.maxEntriesPerKey ?? 8)
    this.maxBytes = Math.max(0, options.maxBytes ?? 0)
    this.onCorrupt = options.onCorrupt ?? (() => {})
  }

  async get(key: string): Promise<CacheEntry | undefined> {
    for await (const entry of this.entries(key)) return entry
    return undefined
  }

  async *entries(key: string): AsyncIterable<CacheEntry> {
    if (!KEY.test(key)) return
    const dir = this.keyDir(key)
    let names: string[]
    try {
      names = readdirSync(dir).filter((name) => name.endsWith('.json'))
    } catch {
      return
    }
    for (const name of names) {
      const path = join(dir, name)
      try {
        const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
        if (validate(value)) {
          yield value
          continue
        }
        // A shape this format no longer writes: remove it rather than read it forever.
        rmSync(path, { force: true })
        this.onCorrupt(path)
      } catch {
        rmSync(path, { force: true })
        this.onCorrupt(path)
      }
    }
  }

  async put(key: string, entry: CacheEntry): Promise<void> {
    if (!KEY.test(key) || !validate(entry) || !hasOwnFile(entry)) return
    const dir = this.keyDir(key)
    mkdirSync(dir, { recursive: true })
    const name = entryName(entry.inputs)
    const target = join(dir, `${name}.json`)
    if (resolve(target) === resolve(dir)) return
    const tmp = join(dir, `.${name}.${process.pid}.${Date.now().toString(36)}.tmp`)
    writeFileSync(tmp, JSON.stringify(entry))
    renameSync(tmp, target)
    this.pruneKey(key, `${name}.json`)
    this.sweep()
  }

  async deleteKey(key: string): Promise<void> {
    if (!KEY.test(key)) return
    rmSync(this.keyDir(key), { recursive: true, force: true })
  }

  async close(): Promise<void> {
    // Nothing to release. The method exists so a caller can close a store that does hold a connection.
  }

  /** `<dir>/results/<key>`, with the key validated and the result checked to sit under `results`. */
  private keyDir(key: string): string {
    if (!KEY.test(key)) throw new Error(`vitest-result-cache: refusing a key that is not 32 hex characters: ${key}`)
    const dir = resolve(this.results, key)
    if (resolve(dir, '..') !== resolve(this.results)) throw new Error('vitest-result-cache: refusing a path outside the store')
    return dir
  }

  /** Keeps the newest `maxEntries` entries under a key. The entry just written always survives. */
  private pruneKey(key: string, just: string): void {
    const dir = this.keyDir(key)
    const entries: Array<{ name: string; mtimeMs: number }> = []
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json')) continue
      try {
        entries.push({ name, mtimeMs: name === just ? Number.POSITIVE_INFINITY : statSync(join(dir, name)).mtimeMs })
      } catch {
        // Another process pruned it between the listing and the stat.
      }
    }
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? -1 : 1))
    for (const { name } of entries.slice(this.maxEntries)) rmSync(join(dir, name), { force: true })
  }

  /**
   * Evicts the oldest entries once the store passes `maxBytes`.
   *
   * Bounded by `SWEEP_MAX_FILES` so a huge store never stalls a test run; a run that hits
   * the bound logs one line and leaves the rest for the next sweep. `force` skips the
   * once-per-interval guard, which is what a test needs.
   */
  sweep(force = false): void {
    if (this.maxBytes <= 0) return
    const now = Date.now()
    const stamp = join(this.dir, 'gc.stamp')
    try {
      if (!force && now - (statSync(stamp, { throwIfNoEntry: false })?.mtimeMs ?? 0) < SWEEP_INTERVAL_MS) return
    } catch {
      return
    }
    try {
      writeFileSync(stamp, '')
      const files: Array<{ path: string; size: number; mtimeMs: number }> = []
      let total = 0
      let visited = 0
      for (const dirent of readdirSync(this.results, { recursive: true, withFileTypes: true })) {
        if (!dirent.isFile() || !dirent.name.endsWith('.json')) continue
        if (++visited > SWEEP_MAX_FILES) return
        const path = join(dirent.parentPath, dirent.name)
        try {
          const stat = statSync(path)
          files.push({ path, size: stat.size, mtimeMs: stat.mtimeMs })
          total += stat.size
        } catch {
          // Removed by another process mid-sweep.
        }
      }
      if (total <= this.maxBytes) return
      files.sort((a, b) => a.mtimeMs - b.mtimeMs)
      for (const file of files) {
        if (total <= this.maxBytes * 0.9) break
        try {
          rmSync(file.path, { force: true })
          total -= file.size
        } catch {
          // Same race as above.
        }
      }
    } catch {
      // The sweep is housekeeping; it never fails a run.
    }
  }
}