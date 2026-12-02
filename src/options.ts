import type { ResultStore } from './store.js'

/**
 * Everything the cache needs to know, with defaults that assume nothing about the repository.
 *
 * A consumer gets the defaults plus `withResultCache(config, options)`. Environment variables
 * override at runtime, which is what a CI job or a one-off run needs.
 */
export interface ResultCacheOptions {
  /** Off means the config loads unchanged. Also `VITEST_RESULT_CACHE=0`. Default true. */
  enabled?: boolean
  /**
   * Cache directory. Absolute, or relative to the repository root.
   * Default `<root>/.vitest-result-cache`. Must resolve inside the repository root.
   */
  dir?: string
  /** Use the directory shared by every worktree of the clone (`git rev-parse --git-common-dir`'s parent). Default false. */
  shared?: boolean
  /** Names of environment variables whose values invalidate every record. Default `[]`. */
  env?: string[]
  /** Repo-relative files, hashed into every key. Missing files hash as `missing`. */
  globalFiles?: string[]
  /** Repo-relative path prefixes that never become inputs. `node_modules` and `.git` are always ignored. */
  ignore?: string[]
  /** Entries kept per result key, newest by mtime. Bounds the read a lookup does. Default 8. */
  maxEntriesPerKey?: number
  /** Bytes kept under `<dir>`, evicting the oldest entries first. Default 1 GiB. `0` turns the sweep off. */
  maxBytes?: number
  /** Fraction of cache hits re-run to catch flaky or under-recorded tests. `0` disables. Default 0.02. */
  revalidateRate?: number
  /** Replaces the local store. The directory option is ignored when set. */
  store?: ResultStore
  /** Logs one line per hit, miss and refusal. Also `VITEST_RESULT_CACHE_VERBOSE=1`. Default false. */
  verbose?: boolean
}

export const DEFAULT_GLOBAL_FILES = [
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'yarn.lock',
  '.nvmrc',
  '.node-version',
  'vitest.config.ts',
  'vitest.config.js',
  'vitest.config.mts',
  'vite.config.ts',
  'vite.config.js',
  'tsconfig.json',
]

const DEFAULTS: Required<Omit<ResultCacheOptions, 'store'>> = {
  enabled: true,
  dir: '.vitest-result-cache',
  shared: false,
  env: [],
  globalFiles: DEFAULT_GLOBAL_FILES,
  ignore: [],
  maxEntriesPerKey: 8,
  maxBytes: 1024 * 1024 * 1024,
  revalidateRate: 0.02,
  verbose: false,
}

let configured: Required<Omit<ResultCacheOptions, 'store'>> = { ...DEFAULTS }
let store: ResultStore | undefined

/** Replaces the module-level options. `withResultCache` calls this once per config load. */
export function configure(options: ResultCacheOptions = {}): void {
  configured = { ...DEFAULTS, ...options }
  store = options.store
  configured.dir = process.env.VITEST_RESULT_CACHE_DIR ?? configured.dir
  if (process.env.VITEST_RESULT_CACHE_VERBOSE === '1') configured.verbose = true
  if (process.env.VITEST_RESULT_CACHE === '0' || process.env.VITEST_RESULT_CACHE === 'false') configured.enabled = false
  const rate = Number(process.env.VITEST_RESULT_CACHE_REVALIDATE)
  if (Number.isFinite(rate) && rate >= 0 && rate <= 1) configured.revalidateRate = rate
}

export function options(): typeof configured {
  return configured
}

export function customStore(): ResultStore | undefined {
  return store
}

/** Resets to the defaults. Tests call this between cases. */
export function resetOptions(): void {
  configured = { ...DEFAULTS }
  store = undefined
}

/**
 * True when this run may read or write records.
 *
 * A run that narrows, updates, shards, or collects coverage cannot describe a file's inputs,
 * so it neither reads nor writes.
 */
export function enabledFor(config: {
  update?: unknown
  testNamePattern?: unknown
  shard?: unknown
  coverage?: { enabled?: boolean } | undefined
}): boolean {
  if (!configured.enabled) return false
  // `update: "none"` is an explicit no-op, every other value rewrites snapshots.
  if (config.update !== undefined && config.update !== false && config.update !== 'none') return false
  if (config.testNamePattern) return false
  if (config.shard) return false
  if (config.coverage?.enabled) return false
  return true
}