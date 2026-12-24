import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const jobsSrc = resolve(__dirname, '../../packages/classify-jobs/src')
const visualizeSrc = resolve(__dirname, '../../packages/visualize/src')
const protocolSrc = resolve(__dirname, '../../packages/protocol/src')
const signInSrc = resolve(__dirname, '../../packages/sign-in/src')
const runnerSrc = resolve(__dirname, '../../packages/runner/src')

export default defineConfig({
  resolve: {
    alias: [
      {
        find: '@chaeyn/classify-jobs',
        replacement: resolve(jobsSrc, 'index.ts'),
      },
      {
        find: '@chaeyn/classify-visualize',
        replacement: resolve(visualizeSrc, 'index.ts'),
      },
      {
        find: '@chaeyn/classify-protocol/terminal-state',
        replacement: resolve(protocolSrc, 'terminal-state/index.ts'),
      },
      {
        find: '@chaeyn/classify-protocol/connect',
        replacement: resolve(protocolSrc, 'connect/index.ts'),
      },
      {
        find: '@chaeyn/classify-protocol',
        replacement: resolve(protocolSrc, 'index.ts'),
      },
      {
        find: '@chaeyn/classify-sign-in',
        replacement: resolve(signInSrc, 'index.ts'),
      },
      {
        find: '@chaeyn/classify-runner/model',
        replacement: resolve(runnerSrc, 'model.ts'),
      },
      {
        find: '@chaeyn/classify-runner/test-support',
        replacement: resolve(runnerSrc, 'test-support.ts'),
      },
      {
        find: '@chaeyn/classify-runner',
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
