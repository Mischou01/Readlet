/// <reference types="vitest/config" />
import { cp } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, normalizePath, type Plugin } from 'vite'

const root = fileURLToPath(new URL('.', import.meta.url))
const foliateDir = `${root}vendor/foliate-js`
const host = process.env.TAURI_DEV_HOST

/**
 * foliate-js's PDF adapter builds pdf.js asset URLs with a template literal inside
 * `new URL(…, import.meta.url)`. Vite rewrites that form into an `import.meta.glob` lookup but
 * leaves the glob unresolved, so the bundled adapter threw as soon as it loaded and every PDF was
 * reported as damaged. Concatenating the path keeps Vite's hands off it; copyPdfjsAssets puts the
 * files where the URL points.
 */
function keepPdfjsUrlsAsIs(): Plugin {
  const adapter = normalizePath(`${foliateDir}/pdf.js`)
  const from = 'new URL(`vendor/pdfjs/${path}`, import.meta.url)'
  const to = "new URL('vendor/pdfjs/' + path, import.meta.url)"
  return {
    name: 'readlet:keep-pdfjs-urls-as-is',
    enforce: 'pre',
    transform(code, id) {
      if (normalizePath(id.split('?')[0] ?? '') !== adapter) return
      if (!code.includes(from)) {
        this.error('foliate-js/pdf.js has changed; update readlet:keep-pdfjs-urls-as-is')
      }
      return { code: code.replace(from, to), map: null }
    },
  }
}

/**
 * foliate-js's paginator locks out other page turns while a tap or key turns the page, but not
 * while a finger does, and a tap is also a finger letting go. Two quick taps or swipes at the end of
 * a chapter each went on to the next one, skipping a chapter. This has fingers respect the lock,
 * and hold it while they turn to another chapter.
 */
function lockSwipesIntoChapters(): Plugin {
  const paginator = normalizePath(`${foliateDir}/paginator.js`)
  const direction = 'const dir = page <= 0 ? -1 : page >= pages - 1 ? 1 : null'
  const edits: [from: string, to: string][] = [
    ['    scrollBy(dx, dy) {\n', '    scrollBy(dx, dy) {\n        if (this.#locked) return\n'],
    ['    snap(vx, vy) {\n', '    snap(vx, vy) {\n        if (this.#locked) return\n'],
    [
      `        this.#scrollToPage(page, 'snap').then(() => {\n            ${direction}\n`,
      `        ${direction}\n        if (dir) this.#locked = true\n` +
        `        this.#scrollToPage(page, 'snap').then(() => {\n`,
    ],
    [
      '                anchor: dir < 0 ? () => 1 : () => 0,\n            })\n        })\n',
      '                anchor: dir < 0 ? () => 1 : () => 0,\n            })\n' +
        '        }).finally(() => { if (dir) this.#locked = false })\n',
    ],
  ]
  return {
    name: 'readlet:lock-swipes-into-chapters',
    enforce: 'pre',
    transform(source, id) {
      if (normalizePath(id.split('?')[0] ?? '') !== paginator) return
      let code = source.replaceAll('\r\n', '\n')
      for (const [from, to] of edits) {
        if (code.split(from).length !== 2) {
          this.error(
            'foliate-js/paginator.js has changed; update readlet:lock-swipes-into-chapters',
          )
        }
        code = code.replace(from, () => to)
      }
      return { code, map: null }
    },
  }
}

/**
 * foliate-js's PDF adapter loads pdf.js's CSS, CMaps and standard fonts relative to its own module
 * URL. Bundled chunks live in `dist/assets/`, so copy those files next to them. (The worker is
 * bundled from src/reader/pdfWorker.ts instead.)
 */
function copyPdfjsAssets(): Plugin {
  const files = [
    'text_layer_builder.css',
    'annotation_layer_builder.css',
    'cmaps',
    'standard_fonts',
  ]
  return {
    name: 'readlet:copy-pdfjs-assets',
    apply: 'build',
    async writeBundle(options) {
      const outDir = options.dir ?? `${root}dist`
      await Promise.all(
        files.map((file) =>
          cp(`${foliateDir}/vendor/pdfjs/${file}`, `${outDir}/assets/vendor/pdfjs/${file}`, {
            recursive: true,
          }),
        ),
      )
    },
  }
}

export default defineConfig({
  plugins: [react(), keepPdfjsUrlsAsIs(), lockSwipesIntoChapters(), copyPdfjsAssets()],
  resolve: {
    alias: [{ find: /^foliate-js\/(.*)$/, replacement: `${foliateDir}/$1` }],
  },
  // Tauri expects a fixed port and its own console output.
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: 'ws', host, port: 1421 } : undefined,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  // The pdf.js worker is an ES module.
  worker: { format: 'es' },
  build: {
    // WebKitGTK and WKWebView are Safari-class engines; WebView2 is Chromium.
    target: process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome120' : 'safari16',
    minify: !process.env.TAURI_ENV_DEBUG,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
    chunkSizeWarningLimit: 2048,
  },
  test: {
    // Pure logic by default; a test that needs a DOM opts in with `// @vitest-environment jsdom`.
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
    restoreMocks: true,
  },
})
