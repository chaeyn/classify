import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'

const pdfjsDir = dirname(createRequire(__filename).resolve('pdfjs-dist/package.json'))

const PDF_DATA_MODULE = 'virtual:pdfjs-data'
const PDF_DATA = [
  { kind: 'cMapUrl', dir: 'cmaps', match: /\.bcmap$/ },
  { kind: 'standardFontDataUrl', dir: 'standard_fonts', match: /\.(?:pfb|ttf)$/ },
  { kind: 'wasmUrl', dir: 'wasm', match: /^(?:openjpeg|jbig2)\.wasm$/ },
]

function pdfjsData(): Plugin {
  const root = `\0${PDF_DATA_MODULE}`
  const files = new Map<string, string>()
  for (const { kind, dir, match } of PDF_DATA) {
    for (const name of readdirSync(resolve(pdfjsDir, dir))) {
      if (match.test(name)) files.set(`${root}/${kind}/${name}.js`, resolve(pdfjsDir, dir, name))
    }
  }
  return {
    name: 'classify-pdfjs-data',
    enforce: 'pre',
    resolveId(id) {
      if (id === PDF_DATA_MODULE) return root
      return files.has(`\0${id}`) ? `\0${id}` : null
    },
    load(id) {
      const file = files.get(id)
      if (file) return `export default ${JSON.stringify(readFileSync(file).toString('base64'))}`
      if (id !== root) return null
      const tables = PDF_DATA.map(({ kind }) => {
        const rows = [...files.keys()]
          .filter((key) => key.startsWith(`${root}/${kind}/`))
          .map((key) => {
            const name = key.slice(`${root}/${kind}/`.length, -'.js'.length)
            const spec = JSON.stringify(key.slice(1))
            return `${JSON.stringify(name)}: () => import(${spec}).then((m) => m.default)`
          })
        return `${JSON.stringify(kind)}: {${rows.join(',\n')}}`
      })
      return `export default {${tables.join(',\n')}}`
    },
  }
}

export function pdfjsViewerCss(): Plugin {
  return {
    name: 'classify-pdfjs-viewer-css',
    enforce: 'pre',
    transform(code, id) {
      if (!id.endsWith('/pdfjs-dist/web/pdf_viewer.css')) return null
      return { code: code.replace(/^\.sidebar(?=\s*\{)/gm, '.pdfjs-sidebar'), map: null }
    },
  }
}

function buildCommit(): string {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: __dirname, encoding: 'utf8' }).trim()
  try {
    const commit = process.env['GITHUB_SHA']?.slice(0, 12) ?? git('rev-parse', '--short=12', 'HEAD')
    return git('status', '--porcelain', '--untracked-files=no') === '' ? commit : `${commit}-dirty`
  } catch {
    return 'unknown'
  }
}

export default defineConfig({
  main: {
    define: { __CLASSIFY_BUILD__: JSON.stringify(buildCommit()) },
    build: {
      rolldownOptions: {
        input: {
          index: resolve(__dirname, 'src/main/entry.ts'),
          app: resolve(__dirname, 'src/main/index.ts'),
          docTextWorker: resolve(__dirname, 'src/main/docTextWorker.ts'),
        },
      },
    },
    resolve: {
      alias: [
        {
          find: /^@chaeyn\/classify-jobs$/,
          replacement: resolve(__dirname, '../../packages/classify-jobs/src/index.ts'),
        },
        {
          find: /^@chaeyn\/classify-protocol\/terminal-state$/,
          replacement: resolve(__dirname, '../../packages/protocol/src/terminal-state/index.ts'),
        },
        {
          find: /^@chaeyn\/classify-protocol\/connect$/,
          replacement: resolve(__dirname, '../../packages/protocol/src/connect/index.ts'),
        },
        {
          find: /^@chaeyn\/classify-protocol$/,
          replacement: resolve(__dirname, '../../packages/protocol/src/index.ts'),
        },
        {
          find: /^@chaeyn\/classify-sign-in$/,
          replacement: resolve(__dirname, '../../packages/sign-in/src/index.ts'),
        },
        {
          find: /^@chaeyn\/classify-runner\/model$/,
          replacement: resolve(__dirname, '../../packages/runner/src/model.ts'),
        },
        {
          find: /^@chaeyn\/classify-runner$/,
          replacement: resolve(__dirname, '../../packages/runner/src/index.ts'),
        },
      ],
    },
  },
  preload: {
    build: {
      rolldownOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          artifactPrompt: resolve(__dirname, 'src/preload/artifactPrompt.ts'),
        },
      },
    },
    resolve: {
      alias: [
        {
          find: /^@chaeyn\/classify-runner\/model$/,
          replacement: resolve(__dirname, '../../packages/runner/src/model.ts'),
        },
      ],
    },
  },
  renderer: {
    build: { minify: true },
    plugins: [react(), pdfjsData(), pdfjsViewerCss()],
    resolve: {
      alias: [
        {
          find: /^@chaeyn\/classify-protocol$/,
          replacement: resolve(__dirname, '../../packages/protocol/src/index.ts'),
        },
        {
          find: /^@chaeyn\/classify-jobs$/,
          replacement: resolve(__dirname, '../../packages/classify-jobs/src/index.ts'),
        },
        {
          find: /^@chaeyn\/classify-visualize$/,
          replacement: resolve(__dirname, '../../packages/visualize/src/index.ts'),
        },
        {
          find: /^@chaeyn\/classify-runner\/model$/,
          replacement: resolve(__dirname, '../../packages/runner/src/model.ts'),
        },
      ],
    },
  },
})
