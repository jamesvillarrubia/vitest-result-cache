import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import type { Reporter, TestModule, Vitest } from 'vitest/node'
import { currentMarker, editedSince, snapshotInputs, validate } from './entry.js'
import { keyForModule } from './keys.js'
import { options } from './options.js'
import { cacheDirectory, inside, repositoryPath } from './paths.js'
import { readQuarantine, writeQuarantine } from './quarantine.js'
import { closeStore, runStartedAt, sampled, storeFor } from './runtime.js'
import { FORMAT, type CacheEntry, type Inputs, type WorkerRecord } from './types.js'

const RUN_DIR = 'VITEST_RESULT_CACHE_RUN_DIR'
const RUN_OWNER = 'VITEST_RESULT_CACHE_OWNER'

/** Same name the setup file uses for its worker record. */
const recordName = (test: string): string => `${createHash('sha256').update(test).digest('hex').slice(0, 24)}.json`

/**
 * `import.meta.glob` is resolved when Vite transforms the module, so the files it matches
 * are never read by the test at run time and the recorder cannot see them. A file whose
 * closure mentions one runs every time until pattern-aware recording lands.
 */
const COMPILE_TIME_GLOB = /\bimport\.meta\.glob\b/
const SCANNABLE = /\.(?:[cm]?[jt]sx?)$/
const SCAN_LIMIT_BYTES = 1024 * 1024

function readsCompileTimeGlob(files: string[]): boolean {
  for (const file of files) {
    if (!SCANNABLE.test(file)) continue
    try {
      if (statSync(file).size > SCAN_LIMIT_BYTES) return true
      if (COMPILE_TIME_GLOB.test(readFileSync(file, 'utf8'))) return true
    } catch {
      return true
    }
  }
  return false
}

/** Adds a candidate path as a content input when it exists, and as an absence input when it does not. */
function addCandidate(root: string, cacheDir: string, abs: string, inputs: Inputs): void {
  const rel = repositoryPath(root, abs, cacheDir)
  if (rel === null) return
  if (existsSync(abs)) {
    inputs[`file:${rel}`] = currentMarker(root, `file:${rel}`)
  } else {
    inputs[`exists:${rel}`] = '0'
  }
}

/**
 * Inputs no file read can reveal:
 *
 * - the snapshot file Vitest compares against, which the main process reads;
 * - each `__mocks__` directory a `vi.mock` call could resolve into, recorded by listing so
 *   creating a mock file there invalidates the record.
 */
function structuralInputs(root: string, cacheDir: string, testAbs: string, closure: string[], inputs: Inputs): void {
  addCandidate(root, cacheDir, join(dirname(testAbs), '__snapshots__', `${basename(testAbs)}.snap`), inputs)
  const directories = new Set([root, ...closure.map((file) => dirname(file))])
  for (const directory of directories) {
    const rel = repositoryPath(root, join(directory, '__mocks__'), cacheDir)
    if (rel === null) continue
    inputs[`dir:${rel}`] = currentMarker(root, `dir:${rel}`)
  }
}

interface GraphNode {
  file?: string | null
  id?: string | null
  importedModules?: Iterable<GraphNode>
}
interface Environment {
  moduleGraph: { getModuleById(id: string): GraphNode | undefined }
}

/** Every file a module reaches, across every Vite environment of its project. */
function closureOf(project: TestModule['project'], entries: string[]): string[] {
  const environments = Object.values((project.vite as unknown as { environments: Record<string, Environment> }).environments)
  const seen = new Set<string>()
  const walk = (node: GraphNode | undefined): void => {
    if (node === undefined) return
    const file = node.file ?? node.id
    if (file === null || file === undefined || seen.has(file)) return
    seen.add(file)
    for (const next of node.importedModules ?? []) walk(next)
  }
  for (const environment of environments) for (const entry of entries) walk(environment.moduleGraph.getModuleById(entry))
  return [...seen].map((file) => file.split('?')[0] as string)
}

/** Only directories this package made: `<cache>/runs/<pid>-<timestamp>`. */
const RUN_NAME = /^\d+-[0-9a-z]+$/

export function managedRunDirectory(runDir: string, cacheDir: string): boolean {
  const runs = join(cacheDir, 'runs')
  return inside(runs, runDir) && RUN_NAME.test(runDir.slice(runs.length + 1)) && !runDir.slice(runs.length + 1).includes('/')
}

/**
 * Writes one entry per file that passed, and drops the entry of a file whose recorded pass
 * a re-run just disproved.
 *
 * Only the process that made the run directory reports, so a nested Vitest run cannot
 * overwrite its parent's records. The directory is removed either way.
 */
export default class ResultCacheReporter implements Reporter {
  private ctx!: Vitest

  onInit(ctx: Vitest): void {
    this.ctx = ctx
  }

  async onTestRunEnd(modules: ReadonlyArray<TestModule>, unhandledErrors: ReadonlyArray<unknown>): Promise<void> {
    const runDir = process.env[RUN_DIR]
    if (runDir === undefined || runDir === '' || process.env[RUN_OWNER] !== String(process.pid)) return
    const root = this.ctx.config.root
    const cacheDir = cacheDirectory(root)
    // Never delete a directory this run did not create: the variable can be set by anyone.
    if (!managedRunDirectory(runDir, cacheDir)) return
    try {
      // A run with an unhandled error has no trustworthy result for any file in it.
      if (unhandledErrors.length > 0) return
      const store = storeFor(root)
      const quarantine = readQuarantine(cacheDir)
      const writes: Array<Promise<void>> = []
      for (const module of modules) {
        const test = repositoryPath(root, module.moduleId, cacheDir) ?? module.moduleId
        if (module.state() === 'passed') {
          quarantine.delete(test)
          writes.push(this.write(module, root, cacheDir, runDir))
          continue
        }
        // A file kept only to re-check a recorded pass has now failed, so that pass was wrong.
        if (sampled.has(module.moduleId)) {
          await store.deleteKey(keyForModule(module, this.ctx.version, root, cacheDir))
          quarantine.add(test)
          if (options().verbose) console.warn(`vitest-result-cache: re-run failed, dropped the record for ${test}`)
        }
      }
      await Promise.all(writes)
      writeQuarantine(cacheDir, quarantine)
    } catch (error) {
      console.warn(`vitest-result-cache: could not write records: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      rmSync(runDir, { recursive: true, force: true })
      await closeStore()
    }
  }

  private async write(module: TestModule, root: string, cacheDir: string, runDir: string): Promise<void> {
    const file = join(runDir, recordName(module.moduleId))
    if (!existsSync(file)) return
    const record = JSON.parse(readFileSync(file, 'utf8')) as WorkerRecord
    if (record.uncacheable) {
      if (options().verbose) console.warn(`vitest-result-cache: ${record.test} spawned a process, opened a socket, or globbed a tree; not cached`)
      return
    }
    const setup = (module.project.config.setupFiles ?? []).map((entry) => resolve(root, entry))
    const reached = closureOf(module.project, [module.moduleId, ...setup]).filter((path) => repositoryPath(root, path, cacheDir) !== null)
    if (readsCompileTimeGlob([module.moduleId, ...reached])) {
      if (options().verbose) console.warn(`vitest-result-cache: ${record.test} uses import.meta.glob; not cached`)
      return
    }
    const inputs = snapshotInputs(root, record, [module.moduleId, ...reached], cacheDir)
    structuralInputs(root, cacheDir, module.moduleId, reached, inputs)
    for (const [name, marker] of Object.entries(record.env ?? {})) inputs[`env:${name}`] = marker
    // A snapshot file is written by the run itself on its first pass, so its mtime says nothing
    // about whether the test was changed underneath the run.
    const mtimeInputs = Object.fromEntries(Object.entries(inputs).filter(([id]) => !id.includes('/__snapshots__/')))
    // A file that changed while the run was reading it may not have been seen in its final form.
    if (editedSince(root, mtimeInputs, runStartedAt())) return
    const test = repositoryPath(root, module.moduleId, cacheDir)
    if (test === null) return
    const entry: CacheEntry = {
      schema: FORMAT,
      test,
      project: module.project.name ?? '',
      inputs,
      writtenAt: new Date().toISOString(),
    }
    if (!validate(entry)) return
    await storeFor(root).put(keyForModule(module, this.ctx.version, root, cacheDir), entry)
  }
}