import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type ViteDevServer } from 'vite'

import { ensureDevCss, registerDevCssWatch } from '../../src/dev/css-watch'
import type { ResolvedKtrConfig } from '../../src/types'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const packageRoot = path.resolve(testDir, '../..')
const servers: ViteDevServer[] = []
const cssWatchCleanups: Array<() => Promise<void>> = []
const temporaryRoots: string[] = []

afterEach(async () => {
  await Promise.all(cssWatchCleanups.splice(0).map((cleanup) => cleanup()))
  await Promise.all(servers.splice(0).map((server) => server.close()))
  for (const root of temporaryRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

describe('dev CSS cache integration', () => {
  it('regenerates Tailwind CSS when a template TSX class changes on disk', async () => {
    const root = fs.mkdtempSync(path.join(packageRoot, 'ktr-css-watch-'))
    temporaryRoots.push(root)

    const templateDir = path.join(root, 'ktr/template')
    const templateFile = path.join(templateDir, 'hello/card/index.tsx')
    const cssEntry = path.join(templateDir, 'style.css')
    fs.mkdirSync(path.dirname(templateFile), { recursive: true })
    fs.writeFileSync(cssEntry, "@import 'tailwindcss';\n@source './**/*.{ts,tsx}';\n", 'utf-8')
    fs.writeFileSync(templateFile, 'export default () => <div className="w-[137px]" />\n', 'utf-8')

    const config = {
      root,
      templateDir,
      cacheDir: path.join(root, '.ktr'),
      mockDataDir: templateDir,
      assetsDir: path.join(root, 'ktr/public'),
      copyAssets: false,
      outDir: path.join(root, 'dist/template'),
      cssEntry,
      extraStylePaths: [],
      dev: { port: 0, host: '127.0.0.1', open: false },
      html: { headExtra: '', assetsInlineLimit: 4096 },
      standalone: {
        outDir: path.join(root, 'dist/ktr'),
        target: 'node18',
        format: 'esm',
        minify: false,
        sourcemap: false,
        assets: 'copy',
        external: [],
        singleChunk: true
      }
    } satisfies ResolvedKtrConfig

    const cssPath = await ensureDevCss(config)
    const initialCss = fs.readFileSync(cssPath, 'utf-8')
    expect(initialCss).toContain('137px')
    expect(initialCss).not.toContain('319px')

    const server = await createServer({
      root,
      configFile: false,
      appType: 'custom',
      server: { host: '127.0.0.1', port: 0 }
    })
    servers.push(server)
    cssWatchCleanups.push(registerDevCssWatch(server, config))
    const watcherEvents: Array<{ event: string; file: string }> = []
    const captureWatcherEvent = (event: string, file: string): void => {
      watcherEvents.push({ event, file })
    }
    server.watcher.on('all', captureWatcherEvent)
    const watcherReady = new Promise<void>((resolve) => server.watcher.once('ready', resolve))
    await server.listen()
    await watcherReady

    fs.writeFileSync(templateFile, 'export default () => <div className="h-[319px]" />\n', 'utf-8')

    try {
      await vi.waitFor(
        () => {
          const updatedCss = fs.readFileSync(cssPath, 'utf-8')
          expect(updatedCss).toContain('319px')
          expect(updatedCss).not.toContain('137px')
        },
        { timeout: 30_000, interval: 100 }
      )
    } catch (error) {
      throw new Error(`CSS cache did not rebuild; watcher events: ${JSON.stringify(watcherEvents)}`, { cause: error })
    } finally {
      server.watcher.off('all', captureWatcherEvent)
    }
  }, 40_000)
})
