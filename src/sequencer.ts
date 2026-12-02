import { appendFileSync, lstatSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { BaseSequencer, type TestSpecification } from 'vitest/node'
import { matches } from './entry.js'
import { keyForModule } from './keys.js'
import { enabledFor, options } from './options.js'
import { cacheDirectory, repositoryPath } from './paths.js'
import { readQuarantine } from './quarantine.js'
import { markRunStart, sampled, storeFor } from './runtime.js'
import type { ResultStore } from './store.js'

const RUN_DIR = 'VITEST_RESULT_CACHE_RUN_DIR'
const RUN_OWNER = 'VITEST_RESULT_CACHE_OWNER'
const SELECTED = 'VITEST_RESULT_CACHE_SELECTED'

/** Only directories this sequencer made: a pid and a timestamp. Nothing else is ever removed. */
const RUN_NAME = /^\d+-[0-9a-z]+$/
const RUN_MAX_AGE_MS = 24 * 60 * 60 * 1000

/** One run directory per cache directory per process, so every project reports into the same one. */
const runDirs = new Map<string, string>()

/** Resets the per-process run directory map. Tests call this between cases. */
export function resetRunDirs(): void {
  runDirs.clear()
}

/**
 * Drops every test file whose recorded inputs still hash as they did when it passed.
 *
 * A hit is re-run on a sample of the time (`revalidateRate`), which is how a flaky test or
 * an input the recorder missed gets caught. A quarantined test always runs.
 */
export class CachingSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const sorted = await super.sort(files)
    try {
      return await this.dropHits(sorted)
    } catch (error) {
      console.warn(`vitest-result-cache: reading records failed, running every file: ${error instanceof Error ? error.message : String(error)}`)
      return sorted
    }
  }

  private async dropHits(sorted: TestSpecification[]): Promise<TestSpecification[]> {
    const root = this.ctx.config.root
    if (!enabledFor(this.ctx.config)) return sorted
    const cacheDir = cacheDirectory(root)
    const store = storeFor(root)
    const quarantine = readQuarantine(cacheDir)
    const runDir = prepareRunDir(cacheDir)
    process.env[RUN_DIR] = runDir
    process.env[RUN_OWNER] = String(process.pid)
    markRunStart(Date.now())

    const rate = options().revalidateRate
    const run: TestSpecification[] = []
    let hits = 0
    for (const spec of sorted) {
      const test = repositoryPath(root, spec.moduleId, cacheDir) ?? spec.moduleId
      if (quarantine.has(test) || !(await this.isHit(store, spec, root, cacheDir))) {
        run.push(spec)
        continue
      }
      // A hit kept in the run is a re-check, not a miss: the reporter treats a failure as a wrong record.
      if (rate > 0 && Math.random() < rate) {
        sampled.add(spec.moduleId)
        run.push(spec)
        continue
      }
      hits += 1
    }
    console.log(`vitest-result-cache: ${hits} of ${sorted.length} files passed before at these inputs; running ${run.length}.`)
    appendSelected(run, root, cacheDir)
    return run
  }

  private async isHit(store: ResultStore, spec: TestSpecification, root: string, cacheDir: string): Promise<boolean> {
    const key = keyForModule(spec, this.ctx.version, root, cacheDir)
    for await (const entry of store.entries(key)) {
      if (matches(entry, root, cacheDir)) return true
    }
    return false
  }
}

/**
 * Creates this run's directory for worker records, after removing directories older than a
 * day. A run killed before its reporter ran leaves one behind.
 */
function prepareRunDir(cacheDir: string): string {
  const existing = runDirs.get(cacheDir)
  if (existing !== undefined) {
    mkdirSync(existing, { recursive: true })
    return existing
  }
  const runs = join(cacheDir, 'runs')
  mkdirSync(runs, { recursive: true })
  const now = Date.now()
  for (const name of readdirSync(runs)) {
    if (!RUN_NAME.test(name)) continue
    const path = join(runs, name)
    try {
      const stat = lstatSync(path)
      // A symlink is never ours to follow or delete.
      if (!stat.isDirectory() || stat.isSymbolicLink()) continue
      if (now - stat.mtimeMs > RUN_MAX_AGE_MS) rmSync(path, { recursive: true, force: true })
    } catch {
      // Another run removed it first.
    }
  }
  const dir = join(runs, `${process.pid}-${now.toString(36)}`)
  mkdirSync(dir, { recursive: true })
  runDirs.set(cacheDir, dir)
  return dir
}

/** Appends the repo-relative paths this run kept, for a CI step that has to know. */
function appendSelected(run: TestSpecification[], root: string, cacheDir: string): void {
  const list = process.env[SELECTED]
  if (list === undefined || list === '') return
  try {
    const lines = run.map((spec) => repositoryPath(root, spec.moduleId, cacheDir) ?? spec.moduleId).join('\n')
    appendFileSync(list, `${lines}\n`)
  } catch {
    // The list is a convenience for CI; a failure never changes the run.
  }
}