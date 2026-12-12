import { describe, expect, it } from 'vitest'
import { resolveBrowserProxy } from '../src/proxy.js'

describe('resolveBrowserProxy', () => {
  it('returns direct mode when configured as direct', () => {
    const resolved = resolveBrowserProxy(
      { proxyMode: 'direct', proxyServer: 'http://127.0.0.1:7890' },
      { proxy: () => 'http://127.0.0.1:9999' },
    )
    expect(resolved).toEqual({ mode: 'direct', server: '', signature: 'direct' })
  })

  it('follows ctx.http.proxy in auto mode and strips credentials from server arg', () => {
    const resolved = resolveBrowserProxy(
      { proxyMode: 'auto', proxyServer: '' },
      { proxy: () => 'http://alice:s3cr3t@127.0.0.1:7890' },
    )
    expect(resolved.mode).toBe('proxy')
    expect(resolved.server).toBe('http://127.0.0.1:7890')
    expect(resolved.credentials).toEqual({ username: 'alice', password: 's3cr3t' })
  })

  it('normalizes socks: to socks5: in custom mode', () => {
    const resolved = resolveBrowserProxy({
      proxyMode: 'custom',
      proxyServer: 'socks://127.0.0.1:1080',
    })
    expect(resolved.mode).toBe('proxy')
    expect(resolved.server).toBe('socks5://127.0.0.1:1080')
    expect(resolved.credentials).toBeUndefined()
  })

  it('rejects authenticated socks5 proxies', () => {
    expect(() => resolveBrowserProxy({
      proxyMode: 'custom',
      proxyServer: 'socks5://user:pass@127.0.0.1:1080',
    })).toThrow('SOCKS5')
  })

  it('rejects malformed proxy addresses', () => {
    expect(() => resolveBrowserProxy({
      proxyMode: 'custom',
      proxyServer: 'ftp://127.0.0.1:21',
    })).toThrow('不支持')
  })
})
