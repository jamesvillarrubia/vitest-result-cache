import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { repositoryPath } from './paths.js'
import { FORMAT, type CacheEntry, type Inputs, type WorkerRecord } from './types.js'

export const hash = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex')

const fileMarker = (abs: string): string => {
  try {
    return hash(readFileSync(abs))
  } catch {
    return 'missing'
  }
}

const dirMarker = (abs: string): string => {
  try {
    return hash(readdirSync(abs).sort().join('\n'))
  } catch {
    return 'missing'
  }
}

/** The marker an input id has right now. Unknown kinds read as an existence check. */
export function currentMarker(root: string, id: string): string {
  const colon = id.indexOf(':')
  const kind = colon === -1 ? '' : id.slice(0, colon)
  const rest = colon === -1 ? id : id.slice(colon + 1)
  if (kind === 'env') {
    const value = process.env[rest]
    return value === undefined ? 'missing' : hash(value)
  }
  const abs = rest.startsWith('/') ? rest : join(root, rest)
  if (kind === 'file') return fileMarker(abs)
  if (kind === 'dir') return dirMarker(abs)
  return existsSync(abs) ? '1' : '0'
}

/** Inputs for one worker record plus extra files (the test and its import closure), repo files only. */
export function snapshotInputs(root: string, record: Pick<WorkerRecord, 'files' | 'dirs' | 'exists'>, extraFiles: string[], cacheDir?: string): Inputs {
  const inputs: Inputs = {}
  const add = (kind: string, abs: string): void => {
    const rel = repositoryPath(root, abs, cacheDir)
    if (rel === null) return
    inputs[`${kind}:${rel}`] = currentMarker(root, `${kind}:${rel}`)
  }
  for (const abs of [...extraFiles, ...record.files]) add('file', abs)
  for (const abs of record.dirs) add('dir', abs)
  for (const abs of record.exists) add('exists', abs)
  return inputs
}

/** File name of an entry under its result key: the hash of its sorted inputs. */
export function entryName(inputs: Inputs): string {
  const sorted = Object.entries(inputs).sort(([a], [b]) => (a < b ? -1 : 1))
  return hash(JSON.stringify(sorted)).slice(0, 32)
}

/** An entry that does not record its own test file could never be invalidated by an edit to that file. */
export function hasOwnFile(entry: CacheEntry): boolean {
  return `file:${entry.test}` in entry.inputs
}

/** True when every recorded input still has the marker it had when the entry was written. */
export function matches(entry: CacheEntry, root: string, cacheDir?: string): boolean {
  if (!hasOwnFile(entry)) return false
  return Object.entries(entry.inputs).every(([id, marker]) => {
    // An environment input names a variable, not a path; the file guard does not apply to it.
    if (id.startsWith('env:')) return currentMarker(root, id) === marker
    const rel = id.slice(id.indexOf(':') + 1)
    const abs = join(root, rel)
    if (repositoryPath(root, abs, cacheDir) === null) return false
    return currentMarker(root, id) === marker
  })
}

/** True when the shape is one this format wrote. Anything else is a miss, never a throw. */
export function validate(value: unknown): value is CacheEntry {
  const entry = value as Partial<CacheEntry> | null
  if (typeof entry !== 'object' || entry === null) return false
  if (entry.schema !== FORMAT) return false
  if (typeof entry.test !== 'string' || entry.test === '') return false
  if (typeof entry.project !== 'string') return false
  if (typeof entry.inputs !== 'object' || entry.inputs === null) return false
  return Object.values(entry.inputs).every((marker) => typeof marker === 'string')
}

/** True when a recorded file changed after the run started, so the run may not have seen its final content. */
export function editedSince(root: string, inputs: Inputs, startMs: number): boolean {
  for (const id of Object.keys(inputs)) {
    if (!id.startsWith('file:')) continue
    try {
      if (statSync(join(root, id.slice('file:'.length))).mtimeMs > startMs) return true
    } catch {
      // A vanished file already hashes as missing.
    }
  }
  return false
}