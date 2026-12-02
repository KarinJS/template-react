import { EventEmitter } from 'node:events'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ViteDevServer } from 'vite'

const { buildTemplates } = vi.hoisted(() => ({
  buildTemplates: vi.fn(async () => ({}))
}))

vi.mock('../../src/build', () => ({ buildTemplates }))

import { registerDevCssWatch } from '../../src/dev/css-watch'
import type { ResolvedKtrConfig } from '../../src/types'

const root = path.resolve('/tmp/ktr-css-watch-test')
const templateDir = path.join(root, 'ktr/template')
const cssEntry = path.join(templateDir, 'style.css')
const componentPath = path.join(templateDir, 'demo/card/components/Card.tsx')
const config = {
  root,
  templateDir,
  cssEntry,
  extraStylePaths: [path.join(root, 'styles/extra.css')]
} as ResolvedKtrConfig
const cleanups: Array<() => Promise<void>> = []

const makeServer = (): { server: ViteDevServer; watcher: EventEmitter & { add: ReturnType<typeof vi.fn> } } => {
  const watcher = Object.assign(new EventEmitter(), { add: vi.fn() })
  return { server: { watcher } as unknown as ViteDevServer, watcher }
}

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
  vi.useRealTimers()
  buildTemplates.mockClear()
})

describe('registerDevCssWatch', () => {
  it('watches template sources and rebuilds the SSR CSS cache after a TSX change', async () => {
    vi.useFakeTimers()
    const { server, watcher } = makeServer()
    const cleanup = registerDevCssWatch(server, config)
    cleanups.push(cleanup)

    expect(watcher.add).toHaveBeenCalledWith([templateDir, cssEntry, ...config.extraStylePaths])

    watcher.emit('change', componentPath)
    await vi.advanceTimersByTimeAsync(99)
    expect(buildTemplates).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    expect(buildTemplates).toHaveBeenCalledTimes(1)
    expect(buildTemplates).toHaveBeenCalledWith(
      expect.objectContaining({
        root,
        templateDir,
        outDir: path.join(root, 'node_modules/.cache/ktr')
      })
    )
  })

  it('debounces rapid source changes and ignores non-style data files', async () => {
    vi.useFakeTimers()
    const { server, watcher } = makeServer()
    const cleanup = registerDevCssWatch(server, config)
    cleanups.push(cleanup)

    watcher.emit('change', componentPath)
    watcher.emit('change', cssEntry)
    watcher.emit('change', path.join(templateDir, 'demo/card/data/mock.json'))

    await vi.advanceTimersByTimeAsync(100)

    expect(buildTemplates).toHaveBeenCalledTimes(1)
  })

  it('cancels pending rebuilds and removes watcher listeners on cleanup', async () => {
    vi.useFakeTimers()
    const { server, watcher } = makeServer()
    const cleanup = registerDevCssWatch(server, config)
    cleanups.push(cleanup)

    watcher.emit('change', componentPath)
    await cleanup()
    await vi.advanceTimersByTimeAsync(150)

    expect(buildTemplates).not.toHaveBeenCalled()
    expect(watcher.listenerCount('add')).toBe(0)
    expect(watcher.listenerCount('change')).toBe(0)
    expect(watcher.listenerCount('unlink')).toBe(0)
  })

  it('serializes rebuilds and waits for an active rebuild before cleanup resolves', async () => {
    vi.useFakeTimers()
    let finishFirstBuild: (() => void) | undefined
    buildTemplates.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFirstBuild = () => resolve({})
        })
    )

    const { server, watcher } = makeServer()
    const cleanup = registerDevCssWatch(server, config)
    cleanups.push(cleanup)

    watcher.emit('change', componentPath)
    await vi.advanceTimersByTimeAsync(100)
    expect(buildTemplates).toHaveBeenCalledTimes(1)

    watcher.emit('change', cssEntry)
    await vi.advanceTimersByTimeAsync(100)
    expect(buildTemplates).toHaveBeenCalledTimes(1)

    let cleanupFinished = false
    const closing = cleanup().then(() => {
      cleanupFinished = true
    })
    await Promise.resolve()
    expect(cleanupFinished).toBe(false)

    finishFirstBuild?.()
    await closing

    expect(buildTemplates).toHaveBeenCalledTimes(1)
    expect(cleanupFinished).toBe(true)
  })
})
