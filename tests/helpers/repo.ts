import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const packageRoot = fileURLToPath(new URL('../../', import.meta.url))
export const distIndex = join(packageRoot, 'dist', 'index.js')
const vitestBin = join(packageRoot, 'node_modules', 'vitest', 'vitest.mjs')

/**
 * A throwaway repository that resolves `vitest` from this package and wires the cache in,
 * exactly as a consumer's config would.
 */
export function createRepo(files: Record<string, string>, config?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'vitest-result-cache-gap-'))
  symlinkSync(join(packageRoot, 'node_modules'), join(dir, 'node_modules'))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fixture', private: true, type: 'module' }, null, 2))
  writeFileSync(
    join(dir, 'vitest.config.ts'),
    config ??
      `import { defineConfig } from 'vitest/config'\nimport { withResultCache } from '${pathToFileURL(distIndex).href}'\n\nexport default withResultCache(defineConfig({ test: { environment: 'node' } }))\n`,
  )
  for (const [path, contents] of Object.entries(files)) {
    const target = join(dir, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, contents)
  }
  return dir
}

export interface Run {
  stdout: string
  status: number
}

/** Runs Vitest in `dir` and returns the combined output; a failing run is a result, not an exception. */
export function runVitest(dir: string, extraEnv: Record<string, string> = {}): Run {
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env.GAP_FLAG
  delete env.VITEST_RESULT_CACHE
  delete env.VITEST_RESULT_CACHE_DIR
  Object.assign(env, { VITEST_RESULT_CACHE_REVALIDATE: '0' }, extraEnv)
  const result = spawnSync(process.execPath, [vitestBin, 'run'], { cwd: dir, encoding: 'utf8', env })
  return { stdout: `${result.stdout ?? ''}${result.stderr ?? ''}`, status: result.status ?? 1 }
}

/** The `vitest-result-cache: N of M ...` line a run printed. */
export function cacheLine(run: Run): string {
  return run.stdout.split('\n').find((line) => line.startsWith('vitest-result-cache:')) ?? ''
}