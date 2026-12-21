import type { Config } from './config.js'

export type ProxySource =
  | { proxy?(url: string): string }
  | ((url: string) => string | undefined)

export interface ProxyCredentials {
  username: string
  password: string
}

export interface ResolvedProxy {
  mode: 'direct' | 'proxy'
  /** Sanitized proxy URL without credentials (e.g. `http://127.0.0.1:7890`), or `''` for direct. */
  server: string
  credentials?: ProxyCredentials
  /** Opaque change-detection signature (never logged). */
  signature: string
}

const DEFAULT_TARGET = 'https://github.com'

function parseProxyAddress(raw: string): ResolvedProxy {
  const trimmed = raw.trim()
  if (!trimmed) return { mode: 'direct', server: '', signature: 'direct' }

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error('Puppeteer 代理地址格式无效，请使用 http://、https:// 或 socks5:// 开头')
  }

  if (url.protocol === 'socks:') url.protocol = 'socks5:'
  if (
    !['http:', 'https:', 'socks5:'].includes(url.protocol)
    || !url.hostname
    || (url.pathname !== '' && url.pathname !== '/')
    || url.search
    || url.hash
  ) {
    throw new Error('Puppeteer 代理地址不支持，请使用 http://、https:// 或 socks5:// 主机端口形式')
  }

  const credentials: ProxyCredentials | undefined = url.username || url.password
    ? { username: decodeURIComponent(url.username), password: decodeURIComponent(url.password) }
    : undefined

  if (url.protocol === 'socks5:' && credentials) {
    throw new Error('Chromium 不支持带账号密码认证的 SOCKS5 代理，请改用 HTTP 代理或无认证 SOCKS5')
  }

  url.username = ''
  url.password = ''
  const server = url.origin === 'null' ? `socks5://${url.host}` : url.origin
  const signature = credentials ? `${server}#auth:${credentials.username}:${credentials.password}` : server
  return { mode: 'proxy', server, credentials, signature }
}

export function resolveBrowserProxy(
  config: Pick<Config, 'proxyMode' | 'proxyServer'>,
  proxySource?: ProxySource,
  targetUrl = DEFAULT_TARGET,
): ResolvedProxy {
  if (config.proxyMode === 'direct') {
    return { mode: 'direct', server: '', signature: 'direct' }
  }
  if (config.proxyMode === 'custom') {
    return parseProxyAddress(config.proxyServer)
  }
  let address: string | undefined
  if (typeof proxySource === 'function') {
    address = proxySource(targetUrl)
  } else if (typeof proxySource?.proxy === 'function') {
    address = proxySource.proxy(targetUrl)
  }
  if (!address) {
    return { mode: 'direct', server: '', signature: 'direct' }
  }
  return parseProxyAddress(address)
}
