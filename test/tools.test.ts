import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Context } from '@luckylillia-dev/plugin-sdk'
import { createTestApp } from '@luckylillia-dev/plugin-sdk/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerPuppeteerTools } from '../src/tools.js'
import type { PuppeteerApi } from '../src/types.js'

const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

async function setup() {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'puppeteer-tools-'))
  tempDirs.push(workspace)
  const app = await createTestApp()
  const ctx = app.ctx
  const toolsKey = ctx[Context.isolate].tools
  if (toolsKey) await ctx.reflect.store[toolsKey]?.ctx?.fiber?.dispose()
  const registered = new Map<string, any>()
  const fakeTools = {
    register(def: any) {
      registered.set(def.name, def)
      return () => {
        if (registered.get(def.name) === def) registered.delete(def.name)
      }
    },
  }

  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
  const fakePage = {
    title: vi.fn(async () => 'Example Docs'),
    url: vi.fn(() => 'https://example.com/docs'),
    viewport: vi.fn(() => ({ width: 1280, height: 900 })),
    screenshot: vi.fn(async () => pngBytes),
    evaluate: vi.fn(async (_fn: unknown, sel?: string) => (sel === '.missing' ? null : 'Hello from rendered SPA')),
  }
  const fakePuppeteer = {
    withPage: vi.fn(async (fn: any) => fn(fakePage)),
    goto: vi.fn(async () => {}),
    waitAny: vi.fn(async () => '.ready'),
    autoScroll: vi.fn(async () => {}),
    capturePage: vi.fn(async () => ({ buffer: pngBytes, width: 800, height: 600 })),
    renderHtml: vi.fn(async (_html: string, opts?: { selector?: string }) =>
      opts?.selector === '.card' ? null : { buffer: pngBytes, width: 760, height: 320 }),
  } as unknown as PuppeteerApi

  ctx.provide('tools' as never)
  ctx.set('tools' as never, fakeTools)
  ctx.provide('puppeteer' as never)
  ctx.set('puppeteer' as never, fakePuppeteer)

  const plugin = ctx.use((child) => {
    registerPuppeteerTools(child)
  })
  await plugin

  const call = {
    session: { workspace },
    signal: new AbortController().signal,
    progress: vi.fn(),
  }

  return { app, ctx, plugin, workspace, registered, fakePuppeteer, fakePage, pngBytes, call }
}

describe('registerPuppeteerTools', () => {
  it('registers web_screenshot, web_read, and html_render and removes them on plugin disposal', async () => {
    const env = await setup()
    expect([...env.registered.keys()].sort()).toEqual(['html_render', 'web_read', 'web_screenshot'])

    await env.plugin.dispose()
    expect(env.registered.size).toBe(0)
    await env.app.dispose()
  })

  it('web_screenshot validates URL protocol, captures PNG, and safely saves inside workspace', async () => {
    const env = await setup()
    const tool = env.registered.get('web_screenshot')

    const badProto = await tool.execute(tool.parameters({ url: 'file:///etc/passwd' }), env.call)
    expect(badProto.isError).toBe(true)
    expect(String(badProto.content)).toContain('http://')

    const escapePath = await tool.execute(tool.parameters({ url: 'https://example.com', savePath: '../escape.png' }), env.call)
    expect(escapePath.isError).toBe(true)
    expect(String(escapePath.content)).toContain('开发区')

    const ok = await tool.execute(tool.parameters({ url: 'https://example.com', savePath: 'shots/home.png' }), env.call)
    expect(ok.isError).toBeFalsy()
    expect(Array.isArray(ok.content)).toBe(true)
    expect(ok.content[0].text).toContain('Example Docs')
    expect(ok.content[0].text).toContain('shots/home.png')
    expect(ok.content[1].type).toBe('image')
    expect(ok.content[1].url).toMatch(/^data:image\/png;base64,/)
    expect(await readFile(path.join(env.workspace, 'shots', 'home.png'))).toEqual(env.pngBytes)

    await env.app.dispose()
  })

  it('web_read extracts rendered text and rejects missing selector', async () => {
    const env = await setup()
    const tool = env.registered.get('web_read')

    const ok = await tool.execute(tool.parameters({ url: 'https://example.com/docs' }), env.call)
    expect(ok.isError).toBeFalsy()
    expect(ok.content).toContain('Example Docs')
    expect(ok.content).toContain('Hello from rendered SPA')

    const missing = await tool.execute(tool.parameters({ url: 'https://example.com/docs', selector: '.missing' }), env.call)
    expect(missing.isError).toBe(true)
    expect(String(missing.content)).toContain('.missing')

    await env.app.dispose()
  })

  it('html_render falls back from .card to body and returns inline PNG', async () => {
    const env = await setup()
    const tool = env.registered.get('html_render')

    const ok = await tool.execute(tool.parameters({ html: '<div>Hi</div>', width: 640 }), env.call)
    expect(ok.isError).toBeFalsy()
    expect(Array.isArray(ok.content)).toBe(true)
    expect(ok.content[0].text).toContain('760x320')
    expect(ok.content[1].type).toBe('image')

    await env.app.dispose()
  })
})
