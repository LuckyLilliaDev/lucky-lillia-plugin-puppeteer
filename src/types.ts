import type {} from '@luckylillia-dev/plugin-sdk'
import type { Browser, Page } from 'puppeteer-core'

export type { Browser, Page }

/**
 * Captured PNG screenshot. `width` and `height` are CSS pixels (used by QQ Markdown `#Wpx #Hpx`),
 * rather than scaled bitmap pixel dimensions.
 */
export interface Shot {
  buffer: Buffer
  width: number
  height: number
}

/** Bounding rectangle in document coordinates (CSS pixels). */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface PageOptions {
  /** Initial viewport width (CSS px), default 1280 */
  width?: number
  /** Initial viewport height (CSS px), default 900 */
  height?: number
  /** Device scale factor, default 2 */
  scale?: number
  /** Custom User-Agent; defaults to a desktop Chrome UA */
  userAgent?: string
  /** Hide `navigator.webdriver`; default true */
  stealth?: boolean
  /** Optional target URL used for proxy resolution in auto mode */
  proxyTarget?: string
  /** Abort signal to cancel waiting in the concurrency queue or page launch */
  signal?: AbortSignal
}

export interface ShotOptions {
  /** Viewport width (CSS px), default 1280 */
  width?: number
  /** Maximum screenshot height (CSS px), 0 = unlimited (capped at 20000px safety ceiling) */
  maxHeight?: number
  /** Byte budget for PNG output; shrinks scale first, then trims height with a fade mask; 0 = unlimited */
  maxBytes?: number
  /** Initial device scale factor, default 2 */
  scale?: number
  /** Timeout (ms) for page loading/rendering */
  timeout?: number
  /** Extra padding around the captured element (CSS px), default 0 */
  padding?: number
  /** Page background color applied before capture (avoids dark transparency artifacts) */
  background?: string
  /** Abort signal */
  signal?: AbortSignal
}

export interface RenderHtmlOptions extends ShotOptions {
  /** CSS selector of the card container to capture, default `.card` */
  selector?: string
  /** Hide broken/unloaded `<img>` tags before capture, default true */
  pruneBrokenImages?: boolean
  /** Remove matched blocks that become visually empty after hiding broken images, default `.md` */
  pruneEmptySelector?: string
}

export interface AutoScrollOptions {
  /** Pixels per scroll step, default 600 */
  step?: number
  /** Delay between scroll steps (ms), default 120 */
  delay?: number
  /** Safety limit on scroll iterations to avoid infinite-scroll traps, default 40 */
  maxSteps?: number
}

export interface PuppeteerStatus {
  running: boolean
  executablePath: string | null
  activePages: number
  queuedPages: number
}

export interface PuppeteerApi {
  /** Returns the shared lazily-launched browser instance. */
  browser(proxyTarget?: string, signal?: AbortSignal): Promise<Browser>
  /** Opens a configured page; caller is responsible for closing it. Prefer `withPage()`. */
  page(options?: PageOptions): Promise<Page>
  /** Opens a page, executes `fn`, and always closes the page while enforcing concurrency limits. */
  withPage<T>(fn: (page: Page) => Promise<T>, options?: PageOptions): Promise<T>
  /** Renders standalone HTML into a PNG card screenshot with height cap and byte budget control. */
  renderHtml(html: string, options?: RenderHtmlOptions): Promise<Shot | null>
  /** Captures the bounding rectangle of matched selectors (`first` or `union`) from an open page. */
  capturePage(page: Page, selectors: string[], mode?: 'first' | 'union', options?: ShotOptions): Promise<Shot | null>
  /** Navigates to `url` waiting for `domcontentloaded`; swallows timeout errors for sites with hanging trackers. */
  goto(page: Page, url: string, timeout?: number): Promise<void>
  /** Waits until any selector in `selectors` appears; returns the first matched selector or `null`. */
  waitAny(page: Page, selectors: string[], timeout?: number): Promise<string | null>
  /** Scrolls down the page to trigger lazy-loaded media, then scrolls back to top. */
  autoScroll(page: Page, options?: AutoScrollOptions): Promise<void>
  /** Applies a `k=v; k2=v2` cookie header string to the given domain. */
  setCookies(page: Page, raw: string, domain: string): Promise<void>
  /** Removes all elements matching the provided selectors. */
  removeElements(page: Page, selectors: string[]): Promise<void>
  /** Appends inline CSS declarations to elements matching each selector. */
  styleElements(page: Page, rules: Record<string, string>): Promise<void>
  /** Computes the document-coordinate bounding box of matched selectors. */
  rectOf(page: Page, selectors: string[], mode?: 'first' | 'union'): Promise<Rect | null>
  /** Current service diagnostics. */
  status(): PuppeteerStatus
  /** Closes the underlying browser process if running. */
  close(): Promise<void>
}

declare module 'cordis' {
  interface Context {
    puppeteer: PuppeteerApi
  }
}
