import fs from 'node:fs'
import path from 'node:path'

import type { ViteDevServer } from 'vite'

import { buildTemplates } from '../build'
import type { ResolvedKtrConfig } from '../types'

const CSS_SOURCE_EXTENSIONS = new Set(['.css', '.js', '.jsx', '.ts', '.tsx'])
const CSS_REBUILD_DEBOUNCE_MS = 100

/**
 * 开发环境 CSS 缓存文件路径，固定放在 node_modules/.cache 下。
 * @param root 项目根目录。
 * @returns 缓存 CSS 的绝对路径。
 */
export const templateCssCachePath = (root: string): string => path.join(root, 'node_modules', '.cache', 'ktr', 'style.css')

/**
 * 开发环境把 CSS 构建到 node_modules/.cache，避免污染用户模板目录。
 * @param config 已解析的 ktr 配置。
 * @returns 实际可用的 CSS 文件路径。
 */
export const ensureDevCss = async (config: ResolvedKtrConfig): Promise<string> => {
  const cachePath = templateCssCachePath(config.root)
  await buildTemplates({
    ...config,
    outDir: path.dirname(cachePath)
  })

  if (!fs.existsSync(cachePath)) {
    // 构建产物命名有差异时，回退到同目录下实际生成的 style.css。
    const builtPath = path.join(path.dirname(cachePath), 'style.css')
    if (fs.existsSync(builtPath)) {
      return builtPath
    }
  }

  return cachePath
}

/**
 * 监听模板源码和 CSS 入口，在内容变更后更新 SSR 使用的 Tailwind CSS 缓存。
 * @param server KTR 开发服务器。
 * @param config 已解析的 ktr 配置。
 * @returns 停止监听并等待正在进行的 CSS 构建结束。
 */
export const registerDevCssWatch = (server: ViteDevServer, config: ResolvedKtrConfig): (() => Promise<void>) => {
  const styleInputPaths = new Set(
    [config.cssEntry, ...config.extraStylePaths].filter((file): file is string => Boolean(file)).map((file) => path.resolve(file))
  )
  const watchedPaths = [config.templateDir, ...styleInputPaths]
  server.watcher.add(watchedPaths)

  let active = true
  let debounceTimer: NodeJS.Timeout | undefined
  let rebuildQueue: Promise<void> = Promise.resolve()

  const rebuild = (): void => {
    debounceTimer = undefined
    if (!active) return

    // 单独构建使用与 dev server 相同的缓存目录；串行化避免并发构建互相覆盖输出文件。
    rebuildQueue = rebuildQueue.then(async () => {
      if (!active) return
      try {
        await ensureDevCss(config)
      } catch (error) {
        // 保留上一次成功构建的缓存，让开发面板继续可用；后续源码变更仍会重试。
        console.warn('[ktr] 自动更新开发 CSS 缓存失败，保留现有样式。', error)
      }
    })
  }

  const onChange = (file: string): void => {
    const absolutePath = path.resolve(file)
    const relativeToTemplates = path.relative(config.templateDir, absolutePath)
    const isTemplateSource =
      relativeToTemplates !== '..' &&
      !relativeToTemplates.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relativeToTemplates) &&
      CSS_SOURCE_EXTENSIONS.has(path.extname(absolutePath).toLowerCase())

    if (!isTemplateSource && !styleInputPaths.has(absolutePath)) return

    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(rebuild, CSS_REBUILD_DEBOUNCE_MS)
  }

  server.watcher.on('add', onChange)
  server.watcher.on('change', onChange)
  server.watcher.on('unlink', onChange)

  return async () => {
    if (active) {
      active = false
      if (debounceTimer) {
        clearTimeout(debounceTimer)
        debounceTimer = undefined
      }
      server.watcher.off('add', onChange)
      server.watcher.off('change', onChange)
      server.watcher.off('unlink', onChange)
    }

    // 若有构建已经开始，等它完成后再由调用方关闭服务，避免缓存目录写入与关服并发。
    await rebuildQueue
  }
}
