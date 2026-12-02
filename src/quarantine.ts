import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Tests whose recorded pass was disproved by a re-run.
 *
 * A quarantined test keeps running until a real pass clears it. The file lives inside the
 * cache directory and holds repo-relative paths only; a damaged file reads as empty.
 */
const FILE = 'quarantine.json'

export function readQuarantine(dir: string): Set<string> {
  try {
    const value: unknown = JSON.parse(readFileSync(join(dir, FILE), 'utf8'))
    if (!Array.isArray(value)) return new Set()
    return new Set(value.filter((item): item is string => typeof item === 'string'))
  } catch {
    return new Set()
  }
}

export function writeQuarantine(dir: string, tests: Set<string>): void {
  const target = join(dir, FILE)
  const tmp = `${target}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify([...tests].sort(), null, 2))
    renameSync(tmp, target)
  } catch {
    // Housekeeping only; a run never fails because the quarantine list could not be saved.
  }
}