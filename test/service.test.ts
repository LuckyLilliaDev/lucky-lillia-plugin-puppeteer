import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestApp, type TestApp } from '@luckylillia-dev/plugin-sdk/testing'
import type { Browser, LaunchOptions, Page } from 'puppeteer-core'
import { Config } from '../src/config.js'
import * as plugin from '../src/index.js'
import { PuppeteerService, type PuppeteerLauncher, type PuppeteerState } from '../src/service.js'
import type { PuppeteerApi } from '../src/types.js'

interface FakePageOptions {
  screenshotSize?: (scale: number, height: number) => number
  rect?: { x: number; y: number; width: number; height: number } | null
}

function createFakePage(options: FakePageOptions = {}) {
  let viewport = { width: 1280, height: 900, deviceScaleFactor: 2 }
  const calls: string[] = []
  const page = {
    authenticate: vi.fn(async () => { calls.push('authenticate') }),
    evaluateOnNewDocument: vi.fn(async () => { calls.push('stealth') }),
    setUserAgent: vi.fn(async () => { calls.push('ua') }),
    setViewport: vi.fn(async (vp: typeof viewport) => { viewport = vp }),
    viewport: () => viewport,
    setContent: vi.fn(async () => {}),
    goto: vi.fn(async () => {}),
    waitForSelector: vi.fn(async (s: string) => s),
    setCookie: vi.fn(async () => {}),
    evaluate: vi.fn(async (fn: (...args: any[]) => any) => {
      const src = fn.toString()
      if (src.includes('getBoundingClientRect')) {
        return options.rect !== undefined ? options.rect : { x: 0, y: 0, width: 760, height: 1200 }
      }
      if (src.includes('scrollHeight') && !src.includes('scrollTo')) return 1200
      if (src.includes('scrollWidth')) return 760
      return undefined
    }),
    screenshot: vi.fn(async (opts: { clip: { height: number } }) => {
      const size = options.screenshotSize
        ? options.screenshotSize(viewport.deviceScaleFactor, opts.clip.height)
        : 1024
      return Buffer.alloc(size, 0x42)
    }),
    close: vi.fn(async () => { calls.push('close') }),
  }
  return { page: page as unknown as Page, spies: page, calls }
}

function createFakeBrowser(pageFactory: () => Page) {
  const emitter = new EventEmitter()
  let connected = true
  const browser = Object.assign(emitter, {
    get connected() { return connected },
    newPage: vi.fn(async () => pageFactory()),
    close: vi.fn(async () => {
      connected = false
      emitter.emit('disconnected')
    }),
  })
  return browser as unknown as Browser & { newPage: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }
}

async function mountFake(app: TestApp, state: PuppeteerState, launcher: PuppeteerLauncher): Promise<PuppeteerApi> {
  await app.ctx.plugin({
    name: 'fake-puppeteer',
    inject: ['std:http'],
    apply(ctx) {
      new PuppeteerService(ctx, state, launcher)
    },
  })
  await vi.waitFor(() => expect(app.ctx.get('puppeteer')).toBeTruthy())
  return app.ctx.get('puppeteer') as PuppeteerApi
}

let app: TestApp | undefined

afterEach(async () => {
  await app?.dispose()
  app = undefined
})

describe('PuppeteerService', () => {
  it('registers ctx.puppeteer via plugin entry and exposes it to injecting consumer plugins', async () => {
    app = await createTestApp()
    await app.ctx.plugin(plugin, { idleTimeout: 0 })
    await vi.waitFor(() => expect(app.ctx.get('puppeteer')).toBeTruthy())

    let seenStatus: ReturnType<PuppeteerApi['status']> | undefined
    await app.ctx.plugin({
      name: 'consumer',
      inject: ['puppeteer'],
      apply(ctx) {
        seenStatus = ctx.puppeteer.status()
      },
    })
    await vi.waitFor(() => expect(seenStatus).toBeDefined())
    expect(seenStatus).toEqual({ running: false, executablePath: null, activePages: 0, queuedPages: 0 })
  })

  it('lazily launches browser, applies proxy auth, and closes on dispose', async () => {
    app = await createTestApp()
    const launchedOptions: LaunchOptions[] = []
    const { page, spies } = createFakePage()
    const browser = createFakeBrowser(() => page)
    const launcher: PuppeteerLauncher = {
      resolveExecutable: () => '/mock/chrome',
      launch: vi.fn(async opts => {
        launchedOptions.push(opts)
        return browser
      }),
    }

    const state: PuppeteerState = {
      current: Config({
        proxyMode: 'custom',
        proxyServer: 'http://user:s3cr3t_pw@127.0.0.1:7890',
        idleTimeout: 0,
      }),
    }
    const pup = await mountFake(app, state, launcher)

    expect(pup.status().running).toBe(false)

    const shot = await pup.renderHtml('<div class="card">hi</div>', {
      width: 760,
      maxHeight: 6000,
      maxBytes: 1024 * 1024,
      scale: 2,
    })

    expect(shot).not.toBeNull()
    expect(shot!.width).toBe(760)
    expect(shot!.height).toBe(1200)
    expect(launchedOptions).toHaveLength(1)
    expect(launchedOptions[0].args).toContain('--proxy-server=http://127.0.0.1:7890')
    expect(launchedOptions[0].args?.join(' ')).not.toContain('s3cr3t_pw')
    expect(spies.authenticate).toHaveBeenCalledWith({ username: 'user', password: 's3cr3t_pw' })
    expect(spies.close).toHaveBeenCalledTimes(1)
    expect(pup.status().running).toBe(true)

    await app.dispose()
    app = undefined
    expect(browser.close).toHaveBeenCalledTimes(1)
  })

  it('shrinks scale then trims height when PNG exceeds maxBytes budget', async () => {
    app = await createTestApp()
    const seen: Array<{ scale: number; height: number }> = []
    const { page } = createFakePage({
      rect: { x: 0, y: 0, width: 760, height: 4000 },
      screenshotSize: (scale, height) => {
        seen.push({ scale, height })
        return Math.round(scale * height * 2)
      },
    })
    const browser = createFakeBrowser(() => page)
    const launcher: PuppeteerLauncher = {
      resolveExecutable: () => '/mock/chrome',
      launch: vi.fn(async () => browser),
    }

    const state: PuppeteerState = { current: Config({ idleTimeout: 0 }) }
    const pup = await mountFake(app, state, launcher)

    const shot = await pup.renderHtml('<div class="card">tall</div>', {
      width: 760,
      maxHeight: 6000,
      maxBytes: 3000,
      scale: 2,
    })

    expect(shot).not.toBeNull()
    expect(seen.map(s => s.scale)).toEqual([2, 1.5, 1, 1])
    expect(shot!.buffer.length).toBeLessThanOrEqual(3000)
    expect(shot!.height).toBeLessThan(4000)
  })

  it('enforces maxConcurrency queue and supports aborting queued requests', async () => {
    app = await createTestApp()
    const browser = createFakeBrowser(() => createFakePage().page)
    const launcher: PuppeteerLauncher = {
      resolveExecutable: () => '/mock/chrome',
      launch: vi.fn(async () => browser),
    }

    const state: PuppeteerState = { current: Config({ maxConcurrency: 1, idleTimeout: 0 }) }
    const pup = await mountFake(app, state, launcher)

    let releaseFirst: (() => void) | undefined
    const first = pup.withPage(async () => {
      await new Promise<void>(resolve => { releaseFirst = resolve })
      return 'first'
    })

    await vi.waitFor(() => expect(releaseFirst).toBeTypeOf('function'))
    expect(pup.status().activePages).toBe(1)

    const abort = new AbortController()
    const aborted = pup.withPage(async () => 'aborted', { signal: abort.signal })
    const second = pup.withPage(async () => 'second')
    expect(pup.status().queuedPages).toBe(2)

    abort.abort(new Error('cancelled'))
    await expect(aborted).rejects.toThrow('cancelled')
    expect(pup.status().queuedPages).toBe(1)

    releaseFirst!()
    expect(await first).toBe('first')
    expect(await second).toBe('second')
    expect(pup.status().activePages).toBe(0)
  })

  it('allows consumer plugins injecting only puppeteer (without http) to call renderHtml', async () => {
    app = await createTestApp()
    const { page } = createFakePage()
    const browser = createFakeBrowser(() => page)
    const launcher: PuppeteerLauncher = {
      resolveExecutable: () => '/mock/chrome',
      launch: vi.fn(async () => browser),
    }

    const state: PuppeteerState = { current: Config({ idleTimeout: 0 }) }
    await mountFake(app, state, launcher)

    let renderedWidth = 0
    await app.ctx.plugin({
      name: 'consumer-without-http',
      inject: ['puppeteer'],
      apply(ctx) {
        void ctx.puppeteer.renderHtml('<div class="card">ok</div>').then(shot => {
          renderedWidth = shot?.width ?? -1
        })
      },
    })
    await vi.waitFor(() => expect(renderedWidth).toBe(760))
  })
})
