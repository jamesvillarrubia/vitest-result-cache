import { defineConfig } from 'vitest/config'

// The package's own unit tests. The result cache is deliberately not wired into this config:
// a cache that can hide its own failing test is the one thing it must never be able to do.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 60_000,
    maxWorkers: 2,
  },
})