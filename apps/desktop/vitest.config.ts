import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const jobsSrc = resolve(__dirname, '../../packages/maru-jobs/src')
const protocolSrc = resolve(__dirname, '../../packages/protocol/src')
const signInSrc = resolve(__dirname, '../../packages/sign-in/src')
const runnerSrc = resolve(__dirname, '../../packages/runner/src')

export default defineConfig({
  resolve: {
    alias: [
      {
        find: '@chaeyn/maru-jobs',
        replacement: resolve(jobsSrc, 'index.ts'),
      },
      {
        find: '@chaeyn/maru-protocol/terminal-state',
        replacement: resolve(protocolSrc, 'terminal-state/index.ts'),
      },
      {
        find: '@chaeyn/maru-protocol/connect',
        replacement: resolve(protocolSrc, 'connect/index.ts'),
      },
      {
        find: '@chaeyn/maru-protocol',
        replacement: resolve(protocolSrc, 'index.ts'),
      },
      {
        find: '@chaeyn/maru-sign-in',
        replacement: resolve(signInSrc, 'index.ts'),
      },
      {
        find: '@chaeyn/maru-runner/model',
        replacement: resolve(runnerSrc, 'model.ts'),
      },
      {
        find: '@chaeyn/maru-runner/test-support',
        replacement: resolve(runnerSrc, 'test-support.ts'),
      },
      {
        find: '@chaeyn/maru-runner',
        replacement: resolve(runnerSrc, 'index.ts'),
      },
    ],
  },
  test: {
    name: 'desktop',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    globalSetup: ['./src/test/electron.global.ts'],
  },
})
