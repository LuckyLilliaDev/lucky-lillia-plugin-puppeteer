import puppeteer, { type Browser, type LaunchOptions, type Page } from 'puppeteer-core'
import { Context, Service } from '@luckylillia-dev/plugin-sdk'
import {
  autoScrollPage,
  capturePageSelectors,
  getElementRect,
  gotoPage,
  removePageElements,
  renderHtmlOnPage,
  setPageCookies,
  stylePageElements,
  waitAnySelector,
} from './capture.js'
import type { Config } from './config.js'
import { resolveExecutablePath } from './executable.js'
import { resolveBrowserProxy, type ProxyCredentials, type ResolvedProxy } from './proxy.js'
import type {
  AutoScrollOptions,
  PageOptions,
  PuppeteerApi,
  PuppeteerStatus,
  Rect,
  RenderHtmlOptions,
  Shot,
  ShotOptions,
} from './types.js'

const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export interface PuppeteerState {
  current: Config
  onUpdate?: (next: Config) => Promise<void>
}

export interface PuppeteerLauncher {
  launch(options: LaunchOptions): Promise<Browser>
  resolveExecutable(configuredPath?: string): string
}

const DEFAULT_LAUNCHER: PuppeteerLauncher = {
  launch: options => puppeteer.launch(options),
  resolveExecutable: configuredPath => resolveExecutablePath(configuredPath),
}

interface Waiter {
  resolve: () => void
  reject: (reason: unknown) => void
  cleanup: () => void
}

interface Runtime {
  resolveProxy: (url: string) => string | undefined
  logger: ReturnType<Context['logger']>
  browser: Browser | null
  launching: Promise<Browser> | null
  executablePath: string | null
  proxySignature: string | null
  proxyCredentials: ProxyCredentials | undefined
  activePages: number
  queue: Waiter[]
  idleTimer: ReturnType<typeof setTimeout> | null
  disposed: boolean
  configDirty: boolean
  abort: AbortController
}

function launchSignature(config: Config, proxy: ResolvedProxy): string {
  return JSON.stringify([
    config.executablePath,
    config.headless,
    config.noSandbox,
    config.args,
    proxy.signature,
  ])
}

function shouldDisableSandbox(config: Config): boolean {
  if (config.noSandbox) return true
  if (process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0) return true
  return false
}

/**
 * Shared `ctx.puppeteer` service.
 * All mutable runtime state lives inside `this.runtime` so calls through Cordis shadows mutate the shared instance.
 */
export class PuppeteerService extends Service implements PuppeteerApi {
  static inject = ['std:http']

  private readonly runtime: Runtime

  constructor(
    ctx: Context,
    private readonly state: PuppeteerState,
    private readonly launcher: PuppeteerLauncher = DEFAULT_LAUNCHER,
  ) {
    super(ctx, 'puppeteer')
    this.runtime = {
      resolveProxy: url => {
        const out = { url: '' }
        const ret = ctx.bail('http/proxy' as never, new URL(url), out) as string | undefined
        return ret ?? (out.url || undefined)
      },
      logger: ctx.logger('puppeteer'),
      browser: null,
      launching: null,
      executablePath: null,
      proxySignature: null,
      proxyCredentials: undefined,
      activePages: 0,
      queue: [],
      idleTimer: null,
      disposed: false,
      configDirty: false,
      abort: new AbortController(),
    }
    state.onUpdate = next => this.applyConfig(next)
    ctx.effect(() => async () => {
      if (state.onUpdate) state.onUpdate = undefined
      await this.dispose()
    })
  }

  /** Called when plugin config updates in place; closes an idle browser immediately or marks active one for restart. */
  async applyConfig(next: Config): Promise<void> {
    const prev = this.state.current
    this.state.current = next
    const launchChanged =
      prev.executablePath !== next.executablePath
      || prev.headless !== next.headless
      || prev.proxyMode !== next.proxyMode
      || prev.proxyServer !== next.proxyServer
      || prev.noSandbox !== next.noSandbox
      || JSON.stringify(prev.args) !== JSON.stringify(next.args)

    if (launchChanged) {
      this.runtime.configDirty = true
      if (this.runtime.activePages === 0 && this.runtime.queue.length === 0) {
        await this.close()
      }
    } else if (this.runtime.activePages === 0 && this.runtime.browser) {
      this.scheduleIdleClose()
    }
  }

  status(): PuppeteerStatus {
    return {
      running: Boolean(this.runtime.browser?.connected),
      executablePath: this.runtime.executablePath,
      activePages: this.runtime.activePages,
      queuedPages: this.runtime.queue.length,
    }
  }

  async browser(proxyTarget?: string, signal?: AbortSignal): Promise<Browser> {
    if (this.runtime.disposed) throw new Error('Puppeteer 浏览器服务已停止')
    signal?.throwIfAborted()
    this.clearIdleTimer()

    const config = this.state.current
    const proxy = resolveBrowserProxy(config, this.runtime.resolveProxy, proxyTarget)
    const signature = launchSignature(config, proxy)

    if (
      this.runtime.browser
      && this.runtime.browser.connected
      && !this.runtime.configDirty
      && this.runtime.proxySignature === signature
    ) {
      return this.runtime.browser
    }

    // Only restart for a proxy/config change when no pages are active, avoiding ripping tabs out from under callers.
    if (
      this.runtime.browser
      && this.runtime.browser.connected
      && this.runtime.activePages > 0
      && !this.runtime.launching
    ) {
      return this.runtime.browser
    }

    if (this.runtime.browser && this.runtime.activePages === 0) {
      await this.close()
    }

    if (!this.runtime.launching) {
      this.runtime.launching = this.launchBrowser(config, proxy, signature).finally(() => {
        this.runtime.launching = null
      })
    }

    const launched = await this.raceAbort(this.runtime.launching, signal)
    return launched
  }

  async page(options: PageOptions = {}): Promise<Page> {
    const browser = await this.browser(options.proxyTarget, options.signal)
    options.signal?.throwIfAborted()
    const page = await browser.newPage()
    try {
      await this.configurePage(page, options)
      return page
    } catch (error) {
      await page.close().catch(() => {})
      throw error
    }
  }

  async withPage<T>(fn: (page: Page) => Promise<T>, options: PageOptions = {}): Promise<T> {
    await this.acquireSlot(options.signal)
    let page: Page | undefined
    try {
      page = await this.page(options)
      return await fn(page)
    } finally {
      if (page) await page.close().catch(() => {})
      this.releaseSlot()
    }
  }

  async renderHtml(html: string, options: RenderHtmlOptions = {}): Promise<Shot | null> {
    const width = options.width ?? 760
    const scale = options.scale ?? 2
    const timeout = options.timeout ?? this.state.current.timeout
    return this.withPage(
      page => renderHtmlOnPage(page, html, { ...options, width, scale, timeout }),
      { width, height: 900, scale, signal: options.signal },
    )
  }

  async capturePage(
    page: Page,
    selectors: string[],
    mode: 'first' | 'union' = 'first',
    options: ShotOptions = {},
  ): Promise<Shot | null> {
    return capturePageSelectors(page, selectors, mode, {
      ...options,
      timeout: options.timeout ?? this.state.current.timeout,
    })
  }

  async goto(page: Page, url: string, timeout?: number): Promise<void> {
    return gotoPage(page, url, timeout ?? this.state.current.timeout)
  }

  async waitAny(page: Page, selectors: string[], timeout?: number): Promise<string | null> {
    return waitAnySelector(page, selectors, timeout ?? Math.min(this.state.current.timeout, 15_000))
  }

  async autoScroll(page: Page, options?: AutoScrollOptions): Promise<void> {
    return autoScrollPage(page, options)
  }

  async setCookies(page: Page, raw: string, domain: string): Promise<void> {
    return setPageCookies(page, raw, domain)
  }

  async removeElements(page: Page, selectors: string[]): Promise<void> {
    return removePageElements(page, selectors)
  }

  async styleElements(page: Page, rules: Record<string, string>): Promise<void> {
    return stylePageElements(page, rules)
  }

  async rectOf(page: Page, selectors: string[], mode: 'first' | 'union' = 'first'): Promise<Rect | null> {
    return getElementRect(page, selectors, mode)
  }

  async close(): Promise<void> {
    this.clearIdleTimer()
    const current = this.runtime.browser
    this.runtime.browser = null
    this.runtime.proxySignature = null
    this.runtime.proxyCredentials = undefined
    this.runtime.configDirty = false
    if (current) {
      await current.close().catch(() => {})
    }
  }

  private async dispose(): Promise<void> {
    this.runtime.disposed = true
    this.runtime.abort.abort(new Error('Puppeteer 浏览器服务已停止'))
    const waiters = this.runtime.queue.splice(0)
    for (const waiter of waiters) {
      waiter.cleanup()
      waiter.reject(new Error('Puppeteer 浏览器服务已停止'))
    }
    if (this.runtime.launching) {
      const pending = await this.runtime.launching.catch(() => null)
      if (pending && pending !== this.runtime.browser) {
        await pending.close().catch(() => {})
      }
    }
    await this.close()
  }

  private async launchBrowser(config: Config, proxy: ResolvedProxy, signature: string): Promise<Browser> {
    const executablePath = this.launcher.resolveExecutable(config.executablePath)
    const args: string[] = [
      '--disable-blink-features=AutomationControlled',
      '--disable-background-networking',
      '--disable-component-update',
      '--no-first-run',
      '--no-default-browser-check',
    ]
    if (shouldDisableSandbox(config)) {
      args.push('--no-sandbox', '--disable-setuid-sandbox')
    }
    if (proxy.mode === 'direct') {
      args.push('--no-proxy-server')
    } else {
      args.push(`--proxy-server=${proxy.server}`, '--proxy-bypass-list=<-loopback>')
    }
    for (const extra of config.args) {
      const trimmed = extra.trim()
      if (trimmed) args.push(trimmed)
    }

    const browser = await this.launcher.launch({
      executablePath,
      headless: config.headless,
      args,
      protocolTimeout: Math.max(config.timeout * 2, 60_000),
    })

    if (this.runtime.disposed) {
      await browser.close().catch(() => {})
      throw new Error('Puppeteer 浏览器服务已停止')
    }

    this.runtime.browser = browser
    this.runtime.executablePath = executablePath
    this.runtime.proxySignature = signature
    this.runtime.proxyCredentials = proxy.credentials
    this.runtime.configDirty = false

    browser.once('disconnected', () => {
      if (this.runtime.browser === browser) {
        this.runtime.browser = null
        this.runtime.proxySignature = null
        this.runtime.proxyCredentials = undefined
      }
    })

    this.runtime.logger.info('已启动浏览器：%s', executablePath)
    return browser
  }

  private async configurePage(page: Page, options: PageOptions): Promise<void> {
    if (this.runtime.proxyCredentials) {
      await page.authenticate(this.runtime.proxyCredentials)
    }
    if (options.stealth !== false) {
      await page.evaluateOnNewDocument(() => {
        Object.defineProperty(navigator, 'webdriver', { get: () => undefined })
      }).catch(() => {})
    }
    await page.setUserAgent(options.userAgent ?? DESKTOP_UA).catch(() => {})
    await page.setViewport({
      width: options.width ?? 1280,
      height: options.height ?? 900,
      deviceScaleFactor: options.scale ?? 2,
    })
  }

  private async acquireSlot(signal?: AbortSignal): Promise<void> {
    if (this.runtime.disposed) throw new Error('Puppeteer 浏览器服务已停止')
    signal?.throwIfAborted()
    this.clearIdleTimer()

    const max = Math.max(1, this.state.current.maxConcurrency)
    if (this.runtime.activePages < max) {
      this.runtime.activePages++
      return
    }

    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const idx = this.runtime.queue.indexOf(waiter)
        if (idx >= 0) this.runtime.queue.splice(idx, 1)
        cleanup()
        reject(signal?.reason ?? new Error('已取消等待浏览器页面'))
      }
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort)
      }
      const waiter: Waiter = { resolve, reject, cleanup }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.runtime.queue.push(waiter)
    })

    if (this.runtime.disposed) throw new Error('Puppeteer 浏览器服务已停止')
    this.runtime.activePages++
  }

  private releaseSlot(): void {
    this.runtime.activePages = Math.max(0, this.runtime.activePages - 1)
    const max = Math.max(1, this.state.current.maxConcurrency)
    if (!this.runtime.disposed && this.runtime.activePages < max && this.runtime.queue.length > 0) {
      const next = this.runtime.queue.shift()!
      next.cleanup()
      next.resolve()
      return
    }
    if (this.runtime.activePages === 0 && this.runtime.queue.length === 0) {
      if (this.runtime.configDirty) {
        void this.close()
      } else {
        this.scheduleIdleClose()
      }
    }
  }

  private clearIdleTimer(): void {
    if (this.runtime.idleTimer) {
      clearTimeout(this.runtime.idleTimer)
      this.runtime.idleTimer = null
    }
  }

  private scheduleIdleClose(): void {
    this.clearIdleTimer()
    const idleMs = this.state.current.idleTimeout
    if (this.runtime.disposed || idleMs <= 0 || !this.runtime.browser) return
    const timer = setTimeout(() => {
      this.runtime.idleTimer = null
      if (this.runtime.activePages === 0 && this.runtime.queue.length === 0) {
        void this.close()
      }
    }, idleMs)
    timer.unref?.()
    this.runtime.idleTimer = timer
  }

  private raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return promise
    if (signal.aborted) return Promise.reject(signal.reason)
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
      promise.then(
        value => {
          signal.removeEventListener('abort', onAbort)
          resolve(value)
        },
        error => {
          signal.removeEventListener('abort', onAbort)
          reject(error)
        },
      )
    })
  }
}
