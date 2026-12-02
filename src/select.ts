import type { Changes } from './types.js'

/**
 * Files whose change can alter any test. A diff that touches one of these runs the whole
 * suite; the cache itself would notice most of them, but a lockfile or a config can change
 * behaviour in ways no recorded input mentions.
 */
export const DEFAULT_GLOBAL_GLOBS = [
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'yarn.lock',
  'bun.lockb',
  'bun.lock',
  '.nvmrc',
  '.node-version',
  '.tool-versions',
  'vitest.config.*',
  'vitest.workspace.*',
  'vite.config.*',
  'tsconfig*.json',
  'jsconfig.json',
  'babel.config.*',
  '.babelrc*',
  'postcss.config.*',
  'tailwind.config.*',
  '.github/workflows/**',
  '.github/actions/**',
]

/** `*` matches within one path segment, `**` crosses segments, `**` + `/` matches zero or more whole segments. */
export function matchesGlob(path: string, glob: string): boolean {
  let source = ''
  for (let index = 0; index < glob.length; index++) {
    const character = glob[index] as string
    if (character === '*' && glob[index + 1] === '*') {
      index++
      if (glob[index + 1] === '/') {
        source += '(?:.*/)?'
        index++
      } else {
        source += '.*'
      }
    } else if (character === '*') {
      source += '[^/]*'
    } else if (character === '?') {
      source += '[^/]'
    } else {
      source += character.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`^${source}$`).test(path)
}

/**
 * Parses `git diff --name-status --no-renames -z`: NUL-separated status and path pairs.
 * With `--no-renames` a rename is a delete of the old path plus an add of the new one.
 */
export function parseNameStatusZ(output: string): Changes {
  const fields = output.split('\0')
  const changes: Changes = { changed: [], deleted: [] }
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const path = fields[index + 1] as string
    if (path === '') continue
    if (fields[index] === 'D') changes.deleted.push(path)
    else changes.changed.push(path)
  }
  return changes
}

/**
 * `all` when the diff reaches a global file, `recorded` otherwise.
 *
 * A deleted or changed source file needs no rule here: every test that read it records it,
 * so its record stops matching on its own.
 */
export function selectTests(changes: Changes, globalGlobs: string[] = DEFAULT_GLOBAL_GLOBS): 'all' | 'recorded' {
  const touched = [...changes.changed, ...changes.deleted]
  return touched.some((path) => globalGlobs.some((glob) => matchesGlob(path, glob))) ? 'all' : 'recorded'
}