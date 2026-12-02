import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configure, resetOptions } from '../../src/options.js'
import { resetRuntime } from '../../src/runtime.js'

/**
 * A throwaway repository root. Every test that touches the filesystem gets its own, so
 * nothing here can read or delete anything outside the OS temporary directory.
 */
export interface Fixture {
  root: string
  cleanup: () => void
}

const created: string[] = []

export function fixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'vitest-result-cache-test-'))
  created.push(root)
  return {
    root,
    cleanup: () => {
      rmSync(root, { recursive: true, force: true })
      const index = created.indexOf(root)
      if (index !== -1) created.splice(index, 1)
    },
  }
}

export function resetAll(): void {
  resetOptions()
  resetRuntime()
}

export function useOptions(options: Parameters<typeof configure>[0]): void {
  resetAll()
  configure(options)
}

export function cleanAll(): void {
  for (const root of created.splice(0)) rmSync(root, { recursive: true, force: true })
}