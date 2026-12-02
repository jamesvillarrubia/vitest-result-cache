import { fileURLToPath } from 'node:url'
import { configure, options, type ResultCacheOptions } from './options.js'
import ResultCacheReporter from './reporter.js'
import { CachingSequencer } from './sequencer.js'

/**
 * The setup file that records what each test file read. Resolved from this module, so it
 * works from `dist/` in a published package and from a linked checkout alike.
 */
const setupFile = fileURLToPath(new URL('./setup.js', import.meta.url))

type SetupFiles = string | string[] | undefined

interface TestConfigLike {
  setupFiles?: SetupFiles
  reporters?: unknown
  sequence?: Record<string, unknown>
  [key: string]: unknown
}

interface ProjectLike {
  test?: TestConfigLike
  [key: string]: unknown
}

export interface ConfigLike {
  test?: TestConfigLike
  [key: string]: unknown
}

const toList = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value])

const withSetup = (existing: SetupFiles): string[] => [...toList(existing).map(String).filter((file) => file !== setupFile), setupFile]

/**
 * Wires the result cache into a Vitest config and returns that same config.
 *
 * A plugin cannot reach the projects a config declares, and the setup file has to be in
 * every project, so this is a function over the config object rather than a Vite plugin.
 *
 * ```ts
 * export default withResultCache(defineConfig({ test: { ... } }))
 * ```
 *
 * With `test.projects`, every project object gets the setup file. A project named by a
 * string path cannot be patched; add `setupFiles: [resultCacheSetup()]` to it yourself.
 */
export function withResultCache<T extends ConfigLike>(config: T, cacheOptions: ResultCacheOptions = {}): T {
  configure(cacheOptions)
  if (!options().enabled) return config
  const test = (config.test ??= {})
  test.sequence = { ...test.sequence, sequencer: CachingSequencer }
  // A run whose every file was replayed runs no tests at all; that is a pass, not an error.
  test.passWithNoTests = true
  // A config that names its reporters replaces Vitest's default set; keep it when the user did not.
  test.reporters = [...(test.reporters === undefined ? ['default'] : toList(test.reporters)), new ResultCacheReporter()]
  const projects = Array.isArray(test.projects) ? test.projects : []
  if (projects.length === 0) {
    test.setupFiles = withSetup(test.setupFiles)
    return config
  }
  for (const project of projects) {
    if (typeof project === 'string') {
      console.warn(`vitest-result-cache: the project "${project}" is a path, so the setup file was not added. Add setupFiles: [resultCacheSetup()] to that project.`)
      continue
    }
    const target = ((project as ProjectLike).test as TestConfigLike | undefined) ?? (project as TestConfigLike)
    target.setupFiles = withSetup(target.setupFiles)
  }
  return config
}

/** The setup file path, for a project this function cannot patch (one named by a string). */
export function resultCacheSetup(): string {
  return setupFile
}

export { CachingSequencer } from './sequencer.js'
export { LocalStore, type LocalStoreOptions, type ResultStore } from './store.js'
export { DEFAULT_GLOBAL_GLOBS, matchesGlob, parseNameStatusZ, selectTests } from './select.js'
export { configure, type ResultCacheOptions } from './options.js'
export type { CacheEntry, Changes, Inputs, WorkerRecord } from './types.js'
export { FORMAT } from './types.js'