import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll } from 'vitest'
import { hash } from './entry.js'
import { finishRecording, startRecording, stopRecording } from './recorder.js'

/**
 * The setup file every project gets from `withResultCache`.
 *
 * Vitest loads a setup file before it imports the test file, so recording starts here, at
 * module scope, and sees what the test file's imports read at the top level. The record is
 * written after the file finishes. With no run directory in the environment (the cache is
 * off) this does nothing at all.
 */
const RUN_DIR = 'VITEST_RESULT_CACHE_RUN_DIR'

const worker = (globalThis as { __vitest_worker__?: { filepath?: string } }).__vitest_worker__
const runDir = process.env[RUN_DIR]
const test = worker?.filepath

if (typeof runDir === 'string' && runDir !== '' && typeof test === 'string' && test !== '') {
  const path = join(runDir, `${hash(test).slice(0, 24)}.json`)
  // The patches stay installed for the life of the worker: a module evaluated once is not
  // re-evaluated for the next file, and its reads still count for that file.
  process.once('exit', () => {
    try {
      stopRecording()
    } catch {
      // Nothing left to restore at exit.
    }
  })
  try {
    startRecording(test)
  } catch {
    // A file with no recording simply runs every time.
  }
  afterAll(() => {
    try {
      const record = finishRecording()
      if (record !== null) {
        const tmp = `${path}.${process.pid}.tmp`
        writeFileSync(tmp, JSON.stringify(record))
        renameSync(tmp, path)
      }
    } catch {
      // The record is an optimisation; losing one never fails the test.
    }
  })
}