/**
 * Shape of a cached pass and of the worker record that produces one.
 *
 * Everything here is plain JSON. A record holds content hashes and paths only: never test
 * output, never a command line, never anything from the environment beyond the names a
 * caller asked to include.
 */

/** Bumped whenever the key or the entry shape changes. An entry from another format is a miss. */
export const FORMAT = 'vitest-result-cache/2'

/** Recorded input id (`file:<rel>`, `dir:<rel>`, `exists:<rel>`) to its content marker. */
export type Inputs = Record<string, string>

export interface CacheEntry {
  schema: typeof FORMAT
  /** Repo-relative path of the test file. */
  test: string
  /** Vitest project name; a file in three projects has three entries. */
  project: string
  inputs: Inputs
  writtenAt: string
}

/** Paths a worker touched while one test file ran. Absolute. */
export interface WorkerRecord {
  test: string
  files: string[]
  dirs: string[]
  exists: string[]
  /** Environment variable names the file read, to a hash of the value it saw. */
  env?: Record<string, string>
  /** The file spawned a process, opened a socket, or globbed a tree: its inputs cannot be listed. */
  uncacheable: boolean
}

export interface Changes {
  /** Paths a diff touched that exist at the head: added, modified, or a rename's new path. */
  changed: string[]
  /** Paths a diff deleted. */
  deleted: string[]
}