import type { Page } from 'puppeteer-core'
import type { AutoScrollOptions, Rect, RenderHtmlOptions, Shot, ShotOptions } from './types.js'

// Safety cap even when maxHeight is 0 (unlimited) to prevent infinite-scroll pages from exhausting RAM.
export const MAX_SHOT_HEIGHT = 20_000

// When byte budget is exceeded: step down scale first (preserving full content and CSS dimensions),
// then iteratively trim height with a fade mask.
const SCALE_STEPS = [1.5, 1]
const MAX_TRIM_ROUNDS = 3
const MIN_TRIM_HEIGHT = 400

export function heightLimit(maxHeight: number): number {
  return maxHeight > 0 ? Math.min(maxHeight, MAX_SHOT_HEIGHT) : MAX_SHOT_HEIGHT
}

export async function gotoPage(page: Page, url: string, timeout = 30_000): Promise<void> {
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout })
  } catch {
    // Many sites keep long-lived trackers open; readiness is verified by waitAny().
  }
}

export async function waitAnySelector(page: Page, selectors: string[], timeout = 15_000): Promise<string | null> {
  if (!selectors.length) return null
  try {
    return await Promise.any(selectors.map(selector => page.waitForSelector(selector, { timeout }).then(() => selector)))
  } catch {
    return null
  }
}

export async function autoScrollPage(page: Page, options: AutoScrollOptions = {}): Promise<void> {
  const step = Math.max(100, options.step ?? 600)
  const delay = Math.max(0, options.delay ?? 120)
  const maxSteps = Math.max(1, options.maxSteps ?? 40)
  await page.evaluate(async (scrollStep: number, waitMs: number, limit: number) => {
    const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
    for (let i = 0, y = 0; i < limit && y < document.body.scrollHeight; i++, y += scrollStep) {
      window.scrollTo(0, y)
      await sleep(waitMs)
    }
    window.scrollTo(0, 0)
    await sleep(waitMs)
  }, step, delay, maxSteps).catch(() => {})
}

export async function setPageCookies(page: Page, raw: string, domain: string): Promise<void> {
  const cookies = raw.split(';').map(pair => {
    const at = pair.indexOf('=')
    if (at < 1) return null
    const name = pair.slice(0, at).trim()
    const value = pair.slice(at + 1).trim()
    return name ? { name, value, domain, path: '/' } : null
  }).filter((item): item is { name: string; value: string; domain: string; path: string } => item !== null)
  if (cookies.length) await page.setCookie(...cookies).catch(() => {})
}

export async function removePageElements(page: Page, selectors: string[]): Promise<void> {
  if (!selectors.length) return
  await page.evaluate((list: string[]) => {
    for (const selector of list) {
      document.querySelectorAll(selector).forEach(el => el.remove())
    }
  }, selectors).catch(() => {})
}

export async function stylePageElements(page: Page, rules: Record<string, string>): Promise<void> {
  if (!Object.keys(rules).length) return
  await page.evaluate((styleRules: Record<string, string>) => {
    for (const [selector, css] of Object.entries(styleRules)) {
      document.querySelectorAll<HTMLElement>(selector).forEach(el => {
        el.style.cssText += ';' + css
      })
    }
  }, rules).catch(() => {})
}

export async function getElementRect(
  page: Page,
  selectors: string[],
  mode: 'first' | 'union' = 'first',
): Promise<Rect | null> {
  return page.evaluate((list: string[], matchMode: string) => {
    let box: { top: number; left: number; right: number; bottom: number } | null = null
    for (const selector of list) {
      if (box && matchMode === 'first') break
      const el = document.querySelector(selector)
      if (!el) continue
      const r = el.getBoundingClientRect()
      if (r.width < 1 || r.height < 1) continue
      const top = r.top + window.scrollY
      const left = r.left + window.scrollX
      box = box
        ? {
            top: Math.min(box.top, top),
            left: Math.min(box.left, left),
            right: Math.max(box.right, left + r.width),
            bottom: Math.max(box.bottom, top + r.height),
          }
        : { top, left, right: left + r.width, bottom: top + r.height }
    }
    if (!box) return null
    return { x: box.left, y: box.top, width: box.right - box.left, height: box.bottom - box.top }
  }, selectors, mode)
}

async function fitViewport(page: Page, width: number, maxHeight: number, scale: number): Promise<void> {
  const docHeight = await page.evaluate(() => Math.max(
    document.body?.scrollHeight ?? 0,
    document.documentElement?.scrollHeight ?? 0,
    document.body?.offsetHeight ?? 0,
  ))
  await page.setViewport({
    width,
    height: Math.min(Math.max(docHeight, 600), heightLimit(maxHeight)),
    deviceScaleFactor: scale,
  })
}

async function addFadeMask(page: Page, rect: Rect, fadeHeight = 96): Promise<void> {
  await page.evaluate((area: Rect, fade: number) => {
    const id = '__llbot_preview_fade_mask__'
    let mask = document.getElementById(id)
    if (!mask) {
      mask = document.createElement('div')
      mask.id = id
      document.body.appendChild(mask)
    }
    mask.style.cssText = [
      'position:absolute',
      `left:${area.x}px`,
      `top:${area.y + area.height - fade}px`,
      `width:${area.width}px`,
      `height:${fade}px`,
      'background:linear-gradient(to bottom, rgba(255,255,255,0), rgba(255,255,255,0.96) 80%, #fff)',
      'pointer-events:none',
      'z-index:2147483647',
    ].join(';')
  }, rect, fadeHeight).catch(() => {})
}

export async function captureRect(page: Page, rect: Rect, options: ShotOptions = {}): Promise<Shot> {
  const viewport = page.viewport()
  const widthOpt = options.width ?? viewport?.width ?? 1280
  const maxHeight = options.maxHeight ?? 6000
  const initialScale = options.scale ?? viewport?.deviceScaleFactor ?? 2
  const budget = options.maxBytes ?? 0
  const padding = options.padding ?? 0

  options.signal?.throwIfAborted()

  if (options.background) {
    await page.evaluate((color: string) => {
      document.documentElement.style.background = color
      document.body.style.background = color
    }, options.background).catch(() => {})
  }

  await fitViewport(page, widthOpt, maxHeight, initialScale)
  options.signal?.throwIfAborted()

  const pageWidth = await page.evaluate(() => Math.max(
    document.documentElement?.scrollWidth ?? 0,
    document.body?.scrollWidth ?? 0,
  ))
  const x = Math.max(0, Math.floor(rect.x - padding))
  const y = Math.max(0, Math.floor(rect.y - padding))
  const availableWidth = pageWidth > x ? pageWidth - x : Math.ceil(rect.width + padding * 2)
  const width = Math.max(1, Math.min(Math.ceil(rect.width + padding * 2), availableWidth))
  const fullHeight = Math.ceil(rect.height + padding * 2)
  let height = Math.max(1, Math.min(fullHeight, heightLimit(maxHeight)))

  if (height < fullHeight) await addFadeMask(page, { x, y, width, height })

  const take = async (scale: number, targetHeight: number): Promise<Buffer> => {
    options.signal?.throwIfAborted()
    await fitViewport(page, widthOpt, maxHeight, scale)
    options.signal?.throwIfAborted()
    const raw = await page.screenshot({
      type: 'png',
      clip: { x, y, width, height: targetHeight },
      captureBeyondViewport: true,
    })
    return Buffer.from(raw)
  }

  let scale = initialScale
  let buffer = await take(scale, height)
  if (budget <= 0 || buffer.length <= budget) return { buffer, width, height }

  for (const step of SCALE_STEPS) {
    if (step >= scale) continue
    scale = step
    buffer = await take(scale, height)
    if (buffer.length <= budget) return { buffer, width, height }
  }

  for (let round = 0; round < MAX_TRIM_ROUNDS && buffer.length > budget; round++) {
    const next = Math.max(MIN_TRIM_HEIGHT, Math.floor(height * (budget / buffer.length) * 0.95))
    if (next >= height) break
    height = next
    await addFadeMask(page, { x, y, width, height })
    buffer = await take(scale, height)
  }
  return { buffer, width, height }
}

export async function capturePageSelectors(
  page: Page,
  selectors: string[],
  mode: 'first' | 'union' = 'first',
  options: ShotOptions = {},
): Promise<Shot | null> {
  const viewport = page.viewport()
  const width = options.width ?? viewport?.width ?? 1280
  const maxHeight = options.maxHeight ?? 6000
  const scale = options.scale ?? viewport?.deviceScaleFactor ?? 2
  await fitViewport(page, width, maxHeight, scale)
  const rect = await getElementRect(page, selectors, mode)
  if (!rect) return null
  return captureRect(page, rect, options)
}

export async function renderHtmlOnPage(
  page: Page,
  html: string,
  options: RenderHtmlOptions = {},
): Promise<Shot | null> {
  const timeout = options.timeout ?? 30_000
  const selector = options.selector ?? '.card'
  const pruneBrokenImages = options.pruneBrokenImages ?? true
  const pruneEmptySelector = options.pruneEmptySelector ?? '.md'

  options.signal?.throwIfAborted()
  try {
    await page.setContent(html, { waitUntil: 'load', timeout: Math.min(timeout, 15_000) })
  } catch {
    // External slow images (e.g. dynamic SVG badges) should not block rendering.
  }
  options.signal?.throwIfAborted()

  if (pruneBrokenImages) {
    await page.evaluate((emptySelector: string) => {
      document.querySelectorAll('img').forEach(img => {
        if (!img.complete || img.naturalWidth === 0) img.style.display = 'none'
      })
      if (emptySelector) {
        document.querySelectorAll<HTMLElement>(emptySelector).forEach(block => {
          const hasText = (block.innerText ?? '').trim().length > 0
          const hasImage = [...block.querySelectorAll<HTMLImageElement>('img')].some(
            img => img.style.display !== 'none',
          )
          if (!hasText && !hasImage) block.remove()
        })
      }
    }, pruneEmptySelector).catch(() => {})
  }

  return capturePageSelectors(page, [selector], 'first', {
    ...options,
    background: options.background ?? '#ffffff',
  })
}
