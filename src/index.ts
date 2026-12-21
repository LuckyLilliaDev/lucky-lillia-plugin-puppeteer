import type { Context } from '@luckylillia-dev/plugin-sdk'
import { Config } from './config.js'
import { PuppeteerService, type PuppeteerState } from './service.js'
import { registerPuppeteerTools } from './tools.js'

export { Config }
export type * from './types.js'
export { resolveExecutablePath } from './executable.js'
export { resolveBrowserProxy } from './proxy.js'

export const name = 'puppeteer'
export const inject = ['std:http']

export function apply(ctx: Context, config: Config): void {
  const state: PuppeteerState = { current: config }
  ctx.on('internal/update', (next: Config) => {
    if (state.onUpdate) void state.onUpdate(next)
    else state.current = next
  })
  ctx.plugin(PuppeteerService, state)
  registerPuppeteerTools(ctx)
}
