import cp from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { basename, isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { hash } from './entry.js'
import type { WorkerRecord } from './types.js'

/**
 * Records the repository files a test read through `node:fs`, and flags the calls whose
 * reads cannot be listed (a child process, a glob, a directory handle).
 *
 * The wrappers only observe. Each one calls the original, and a failure inside a wrapper is
 * swallowed so a recording bug can never fail or change a test.
 */
interface Active {
  test: string
  root: string
  files: Set<string>
  dirs: Set<string>
  exists: Set<string>
  uncacheable: boolean
}

/**
 * Paths recorded since this worker started. A module evaluated once per worker (a project
 * with `isolate: false`) reads its files only for the first test file, so every later file
 * in that worker counts them too. The record is over-inclusive, which costs a re-run and
 * never hides a change.
 */
const union = { files: new Set<string>(), dirs: new Set<string>(), exists: new Set<string>() }

/** Environment variables whose value a test read, by name, with the value it saw, or null when unset. */
const envUnion = new Map<string, string | null>()

/**
 * Variables that describe the shell or the process that happened to start the run, not the
 * code under test. Recording them would invalidate every record whenever a shell changes.
 */
const IGNORED_ENV = new Set([
  '_',
  'SHLVL',
  'OLDPWD',
  'PWD',
  'TERM',
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
  'TERM_SESSION_ID',
  'COLORTERM',
  'FORCE_COLOR',
  'NO_COLOR',
  'CLICOLOR',
  'CLICOLOR_FORCE',
  'npm_lifecycle_event',
  'npm_lifecycle_script',
  'VITEST_WORKER_ID',
  'VITEST_POOL_ID',
  'VITEST_MAX_THREADS',
  'VITEST_MAX_FORKS',
])

let envInstalled = false

let active: Active | null = null
let restore: (() => void) | null = null

const toPath = (arg: unknown): string | null => {
  if (typeof arg === 'string') return resolve(arg)
  if (arg instanceof URL) return arg.protocol === 'file:' ? fileURLToPath(arg) : null
  if (Buffer.isBuffer(arg)) return resolve(arg.toString())
  return null
}

type Fn = (...args: unknown[]) => unknown

/**
 * Records the name of every environment variable read while a file is being recorded, and
 * the value it took at that moment.
 *
 * The proxy forwards every operation to the real object. A read of an ignored variable, a
 * read outside a recording, and a property that is not a string all pass through without
 * being noted.
 */
function installEnvironmentProxy(): void {
  if (envInstalled) return
  envInstalled = true
  const raw = process.env
  const note = (property: string | symbol, value: unknown): void => {
    if (active === null || typeof property !== 'string') return
    if (IGNORED_ENV.has(property) || property.startsWith('VITEST_RESULT_CACHE')) return
    try {
      envUnion.set(property, value === undefined ? null : String(value))
    } catch {
      // A value that cannot be stringified is not an input worth recording.
    }
  }
  const proxy = new Proxy(raw, {
    get(target, property, receiver) {
      if (typeof property === 'string' && active !== null) note(property, Reflect.get(target, property, target))
      return Reflect.get(target, property, receiver)
    },
    has(target, property) {
      note(property, target[property as string])
      return Reflect.has(target, property)
    },
    set(target, property, value) {
      return Reflect.set(target, property, value)
    },
    deleteProperty(target, property) {
      return Reflect.deleteProperty(target, property)
    },
  })
  try {
    Object.defineProperty(process, 'env', { value: proxy, configurable: true, writable: true, enumerable: true })
  } catch {
    // A locked process.env leaves the cache without environment inputs, which the config's env list covers.
  }
}

const inside = (root: string, path: string): boolean => {
  const rel = relative(root, resolve(path))
  return !rel.startsWith('..') && !isAbsolute(rel)
}

/**
 * A `git` child started without a shell, in a directory outside the repository, with no
 * repository path in its arguments or `GIT_*` environment, reads only that directory. Such
 * a file keeps its record. Every other child can read repository files the recorder never
 * sees, so the file is never cached.
 */
function readsOnlyOutside(root: string, args: unknown[]): boolean {
  if (typeof args[0] !== 'string' || basename(args[0]) !== 'git') return false
  const argv = Array.isArray(args[1]) ? args[1] : []
  const options = [args[1], args[2]].find((arg) => typeof arg === 'object' && arg !== null && !Array.isArray(arg)) as { cwd?: unknown; env?: Record<string, unknown>; shell?: unknown } | undefined
  if (!options || options.shell || (typeof options.cwd !== 'string' && !(options.cwd instanceof URL))) return false
  const cwd = toPath(options.cwd)
  if (cwd === null || inside(root, cwd)) return false
  const named = [...argv, ...Object.entries(options.env ?? {}).filter(([key]) => key.startsWith('GIT_')).map(([, value]) => value)]
  return named.every((value) => typeof value !== 'string' || !value.split(/[=:]/).some((part) => (isAbsolute(part) ? inside(root, part) : false)))
}

/** Starts attributing reads and spawns to `test` (absolute path) in the repository at `root`. */
export function startRecording(test: string, root: string = process.cwd()): void {
  active = { test, root, files: new Set(), dirs: new Set(), exists: new Set(), uncacheable: false }
  installEnvironmentProxy()
  if (restore !== null) return
  const undo: Array<() => void> = []
  const wrap = (target: Record<string, unknown>, name: string, record: (args: unknown[]) => void): void => {
    const original = target[name] as Fn | undefined
    if (typeof original !== 'function') return
    const wrapper = function (this: unknown, ...args: unknown[]): unknown {
      try {
        if (active !== null) record(args)
      } catch {
        // Recording is best effort; the call itself must be untouched.
      }
      return original.apply(this, args)
    }
    // exec and execFile carry a util.promisify.custom variant that calls the original directly; wrap it too.
    const custom = (original as unknown as Record<symbol, Fn | undefined>)[promisify.custom]
    if (custom !== undefined) {
      Object.defineProperty(wrapper, promisify.custom, {
        value: function (this: unknown, ...args: unknown[]): unknown {
          try {
            if (active !== null) record(args)
          } catch {
            // As above.
          }
          return custom.apply(this, args)
        },
      })
    }
    target[name] = wrapper
    undo.push(() => {
      target[name] = original
    })
  }
  const read = (set: 'files' | 'dirs' | 'exists') => (args: unknown[]): void => {
    const path = toPath(args[0])
    if (path !== null && active !== null) active[set].add(path)
  }
  const uncacheable = (): void => {
    if (active !== null) active.uncacheable = true
  }
  const spawned = (args: unknown[]): void => {
    if (active !== null && !readsOnlyOutside(active.root, args)) active.uncacheable = true
  }
  // A copy reads only its source; one from outside the repository reads no repository file.
  const copied = (args: unknown[]): void => {
    const source = toPath(args[0])
    if (active !== null && (source === null || inside(active.root, source))) active.uncacheable = true
  }
  for (const name of ['readFileSync', 'readFile']) wrap(fs as never, name, read('files'))
  wrap(fs.promises as never, 'readFile', read('files'))
  for (const name of ['readdirSync', 'readdir']) wrap(fs as never, name, read('dirs'))
  wrap(fs.promises as never, 'readdir', read('dirs'))
  for (const name of ['existsSync', 'statSync', 'lstatSync', 'accessSync', 'stat', 'lstat', 'access']) wrap(fs as never, name, read('exists'))
  for (const name of ['stat', 'lstat', 'access']) wrap(fs.promises as never, name, read('exists'))
  for (const name of ['openSync', 'open', 'createReadStream', 'copyFileSync', 'copyFile']) wrap(fs as never, name, read('files'))
  for (const name of ['open', 'copyFile']) wrap(fs.promises as never, name, read('files'))
  for (const name of ['cpSync', 'cp']) wrap(fs as never, name, copied)
  wrap(fs.promises as never, 'cp', copied)
  for (const name of ['globSync', 'glob', 'opendirSync', 'opendir']) wrap(fs as never, name, uncacheable)
  for (const name of ['glob', 'opendir']) wrap(fs.promises as never, name, uncacheable)
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) wrap(cp as never, name, spawned)
  for (const name of ['exec', 'execSync', 'fork']) wrap(cp as never, name, uncacheable)
  try {
    syncBuiltinESMExports()
  } catch {
    // A Node build without it sees only the CommonJS names; the record is smaller, never wrong.
  }
  restore = () => {
    for (const step of undo.reverse()) step()
    try {
      syncBuiltinESMExports()
    } catch {
      // As above.
    }
    restore = null
  }
}

/** Ends the current recording and returns every path and variable this worker has seen. */
export function finishRecording(): WorkerRecord | null {
  if (active === null) return null
  const { test, files, dirs, exists, uncacheable } = active
  active = null
  for (const path of files) union.files.add(path)
  for (const path of dirs) union.dirs.add(path)
  for (const path of exists) union.exists.add(path)
  const env: Record<string, string> = {}
  for (const [name, value] of envUnion) {
    env[name] = value === null ? 'missing' : hash(value)
  }
  return { test, files: [...union.files], dirs: [...union.dirs], exists: [...union.exists], env, uncacheable }
}

/** Stops attributing and removes the patches. */
export function stopRecording(): void {
  active = null
  union.files.clear()
  union.dirs.clear()
  union.exists.clear()
  envUnion.clear()
  restore?.()
}