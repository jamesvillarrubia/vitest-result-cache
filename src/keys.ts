import { resolve } from 'node:path'
import { currentMarker, hash } from './entry.js'
import { options } from './options.js'
import { repositoryPath } from './paths.js'
import { FORMAT } from './types.js'

/** The module shape both the sequencer and the reporter see. */
export interface KeyableModule {
  moduleId: string
  project?:
    | {
        name?: string | undefined
        config?: { setupFiles?: unknown } | undefined
      }
    | undefined
}

/**
 * The environment half of a key: everything that makes two runs incomparable before any
 * file content is read. A Node upgrade, a Vitest upgrade, a different project, or a listed
 * environment variable changing invalidates every record made under the old value.
 */
export function environmentKey(parts: { vitestVersion: string; project: string }, env: NodeJS.ProcessEnv = process.env): string {
  return [FORMAT, process.version, process.platform, process.arch, parts.vitestVersion, parts.project, ...options().env.map((name) => `${name}=${env[name] ?? ''}`)].join('|')
}

/** The result key for one test file in one project at one environment and set of global inputs. */
export function resultKey(test: string, environment: string, global: string): string {
  return hash(`${test}\0${environment}\0${global}`).slice(0, 32)
}

/** Setup files arrive as strings, or as objects with a path, depending on the Vitest version. */
export function normalize(file: unknown): string {
  if (typeof file === 'string') return file
  const named = file as { filepath?: unknown; path?: unknown } | null
  if (named && typeof named.filepath === 'string') return named.filepath
  if (named && typeof named.path === 'string') return named.path
  return String(file)
}

/** The configured global files plus one project's setup files, repo-relative where possible, sorted. */
export function globalInputNames(root: string, setupFiles: unknown, cacheDir?: string): string[] {
  const files = (Array.isArray(setupFiles) ? setupFiles : setupFiles === undefined || setupFiles === null ? [] : [setupFiles]).map(normalize).map((file) => repositoryPath(root, resolve(root, file), cacheDir) ?? file)
  return [...new Set([...options().globalFiles, ...files])].sort()
}

/** Hash of every global input's current content. A missing file hashes as `missing`. */
export function globalInputsHash(root: string, setupFiles: unknown, cacheDir?: string): string {
  const rows = globalInputNames(root, setupFiles, cacheDir).map((name) => `${name}\0${currentMarker(root, `file:${name}`)}`)
  return hash(rows.join('\n'))
}

/**
 * The key a module's result lives under.
 *
 * The test path, its project, the environment and the global inputs all take part, so the
 * sequencer and the reporter agree without sharing any other state, and a record written
 * for one project is never read for another.
 */
export function keyForModule(module: KeyableModule, vitestVersion: string, root: string, cacheDir?: string): string {
  const test = repositoryPath(root, module.moduleId, cacheDir) ?? module.moduleId
  const project = module.project?.name ?? ''
  const environment = environmentKey({ vitestVersion, project })
  const global = globalInputsHash(root, module.project?.config?.setupFiles, cacheDir)
  return resultKey(test, environment, global)
}