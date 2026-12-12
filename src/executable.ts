import { existsSync } from 'node:fs'
import { join } from 'node:path'

export interface ResolveExecutableOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  exists?: (filePath: string) => boolean
}

function defaultCandidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'win32') {
    const pf = env.PROGRAMFILES || 'C:/Program Files'
    const pf86 = env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)'
    const local = env.LOCALAPPDATA || ''
    return [
      join(pf, 'Google/Chrome/Application/chrome.exe'),
      join(pf86, 'Google/Chrome/Application/chrome.exe'),
      ...(local ? [join(local, 'Google/Chrome/Application/chrome.exe')] : []),
      join(pf86, 'Microsoft/Edge/Application/msedge.exe'),
      join(pf, 'Microsoft/Edge/Application/msedge.exe'),
      ...(local ? [join(local, 'Microsoft/Edge/Application/msedge.exe')] : []),
      ...(local ? [join(local, 'Chromium/Application/chrome.exe')] : []),
      join(pf, 'BraveSoftware/Brave-Browser/Application/brave.exe'),
      join(pf86, 'BraveSoftware/Brave-Browser/Application/brave.exe'),
    ]
  }
  if (platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ]
  }
  return [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
    '/usr/bin/microsoft-edge-stable',
    '/snap/bin/chromium',
    '/opt/google/chrome/chrome',
    '/usr/lib/chromium/chromium',
  ]
}

export function resolveExecutablePath(
  configuredPath = '',
  options: ResolveExecutableOptions = {},
): string {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const exists = options.exists ?? existsSync

  const explicit = configuredPath.trim()
  if (explicit) {
    if (!exists(explicit)) {
      throw new Error(`配置的浏览器可执行文件不存在：${explicit}`)
    }
    return explicit
  }

  for (const key of ['PUPPETEER_EXECUTABLE_PATH', 'CHROME_PATH']) {
    const fromEnv = env[key]?.trim()
    if (fromEnv && exists(fromEnv)) return fromEnv
  }

  for (const candidate of defaultCandidates(platform, env)) {
    if (exists(candidate)) return candidate
  }

  throw new Error(
    '未找到可用的 Chrome / Edge / Chromium 浏览器，请安装浏览器或在 Puppeteer 浏览器服务配置中填写 executablePath',
  )
}
