import { describe, expect, it } from 'vitest'
import { resolveExecutablePath } from '../src/executable.js'

describe('resolveExecutablePath', () => {
  it('uses explicit configured path when present', () => {
    const path = resolveExecutablePath('/custom/chrome', {
      exists: p => p === '/custom/chrome',
    })
    expect(path).toBe('/custom/chrome')
  })

  it('throws when configured path does not exist', () => {
    expect(() => resolveExecutablePath('/missing/chrome', { exists: () => false }))
      .toThrow('配置的浏览器可执行文件不存在')
  })

  it('prefers PUPPETEER_EXECUTABLE_PATH / CHROME_PATH environment variables', () => {
    const path = resolveExecutablePath('', {
      platform: 'linux',
      env: { CHROME_PATH: '/env/chromium' },
      exists: p => p === '/env/chromium',
    })
    expect(path).toBe('/env/chromium')
  })

  it('discovers Windows Chrome or Edge automatically', () => {
    const path = resolveExecutablePath('', {
      platform: 'win32',
      env: {
        PROGRAMFILES: 'C:\\Program Files',
        'PROGRAMFILES(X86)': 'C:\\Program Files (x86)',
      },
      exists: p => p.toLowerCase().endsWith('msedge.exe') && p.includes('(x86)'),
    })
    expect(path.toLowerCase()).toContain('msedge.exe')
  })

  it('throws actionable Chinese error when no browser is found', () => {
    expect(() => resolveExecutablePath('', {
      platform: 'linux',
      env: {},
      exists: () => false,
    })).toThrow('未找到可用的 Chrome / Edge / Chromium 浏览器')
  })
})
