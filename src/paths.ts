import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { customStore, options } from './options.js'

/** `realpath` that falls back to the input, for paths that may not exist yet. */
export function realpathSafe(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

const git = (cwd: string, args: string[]): string | null => {
  const out = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 5000, shell: false })
  if (out.error || out.status !== 0) return null
  const value = out.stdout.trim()
  return value === '' ? null : value
}

/** The checkout root: `git rev-parse --show-toplevel`, else `cwd`. */
export function repositoryRoot(cwd: string): string {
  return realpathSafe(git(cwd, ['rev-parse', '--show-toplevel']) ?? cwd)
}

/** True when `target` is `root` or lies under it. Both paths are resolved first. */
export function inside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * The directory holding this clone's records.
 *
 * A relative `dir` option stays inside the repository, and an option that escapes it is a
 * configuration error rather than a write somewhere else. An absolute `dir` is taken as
 * given, because a cache on another disk is a legitimate choice; every delete this package
 * performs stays inside the directory returned here.
 */
export function cacheDirectory(root: string): string {
  if (customStore()) return join(root, options().dir)
  const { dir, shared } = options()
  if (isAbsolute(dir)) return resolve(dir)
  const base = shared ? sharedRoot(root) : root
  const target = resolve(base, dir)
  if (!inside(base, target)) {
    throw new Error(`vitest-result-cache: dir "${dir}" resolves outside ${base}. Use an absolute path to place the cache elsewhere.`)
  }
  return target
}

/** The main checkout of the clone, which every worktree shares. */
function sharedRoot(root: string): string {
  const common = git(root, ['rev-parse', '--git-common-dir'])
  if (common === null) return root
  const absolute = isAbsolute(common) ? common : resolve(root, common)
  return realpathSafe(resolve(absolute, '..'))
}

const ALWAYS_IGNORED = new Set(['node_modules', '.git'])

/**
 * The repo-relative path of `abs`, or null when it lies outside `root`, under
 * `node_modules`, `.git`, the cache directory, or a configured ignore prefix.
 */
export function repositoryPath(root: string, abs: string, cacheDir?: string): string | null {
  if (!isAbsolute(abs)) return null
  const rel = relative(root, resolve(abs))
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null
  const parts = rel.split(sep)
  if (parts.some((part) => ALWAYS_IGNORED.has(part))) return null
  const posix = parts.join('/')
  if (cacheDir !== undefined && cacheDir !== '' && inside(cacheDir, abs)) return null
  for (const prefix of options().ignore) {
    if (posix === prefix || posix.startsWith(`${prefix}/`)) return null
  }
  return posix
}

/** Absolute path of a repo-relative path. */
export function absolutePath(root: string, rel: string): string {
  return join(root, rel)
}